// One process per workspace, owned here. A workspace process holds its own file key (the media key in vault/storage.ts is process-wide),
// its own memory and its own scratch folder, so tenants share nothing but this parent. The parent hands it NO data key: a workspace
// starts locked and only its customer's passphrase opens it. (The one exception is a workspace whose owner chose "keeps working while locked": the
// key they gave the service for that goes in with the hello, and such a workspace is not stopped for being idle.) It gets a proof secret on standard input and the parent then only dials the loopback port that process itself reported.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { makeProof, type Mode, PROOF_HEADER, WORKSPACE_HEADER } from '../proof.ts';
import type { CpConfig } from './config.ts';

export interface Running {
  id: number;
  port: number;
  secret: Buffer;
  child: ChildProcess;
  lastUsed: number;
  inflight: number;
  failures: number;
  /** The process says it is still working on something after its last request was answered. */
  busy?: boolean;
  /** The owner has used this process, so it may hold an open workspace: a visitor's request never puts it out. */
  owned?: boolean;
}

export interface PoolHooks {
  /** The workspace's own public address, if it has one: it becomes the address its public pages and links use. */
  publicOrigin(id: number): string | null;
  /** Whether the operator has explicitly allowed texting for this workspace. Off unless set. */
  texting(id: number): boolean;
  /** The key its owner gave the service so it keeps working while locked (base64), or null, which is the rule. */
  serviceKey?(id: number): string | null;
  /** Whether it belongs to an operator, who may use a mail server on the service's own network. */
  ownNetwork?(id: number): boolean;
  /** Whether its owner's access tokens may hand in campaigns while it is locked (sendline.ts): it then leaves its accounts for the send worker. */
  tokenLine?(id: number): boolean;
  /** What the workspace said about its next scheduled work, so the control plane can wake it later. */
  due(id: number, dueAt: number | null): void;
  /** The public client IDs of the shared developer apps this service offers (never a secret). Empty where there are none. */
  sharedApps?(id: number): Record<string, string>;
}

export class PoolFull extends Error {}

export class WorkerPool {
  readonly #running = new Map<number, Running>();
  readonly #starting = new Map<number, Promise<Running>>();
  readonly #config: CpConfig;
  readonly #hooks: PoolHooks;
  readonly #max: number;
  readonly #clock: () => number;
  #timer: NodeJS.Timeout | null = null;

  constructor(config: CpConfig, hooks: PoolHooks, { max = 40, clock = () => Date.now() }: { max?: number; clock?: () => number } = {}) {
    this.#config = config;
    this.#hooks = hooks;
    this.#max = max;
    this.#clock = clock;
  }

  dirOf(id: number): string {
    return join(this.#config.root, 'workspaces', String(id));
  }
  isRunning(id: number): boolean {
    return this.#running.has(id);
  }
  /** For the control plane's own tests and the operator's health view: the running process of a workspace, if any. */
  peek(id: number): Running | undefined {
    return this.#running.get(id);
  }
  /** Whether this workspace is meant to run all the time. */
  #kept(id: number): boolean {
    return (this.#hooks.serviceKey?.(id) ?? null) !== null;
  }
  runningIds(): number[] {
    return [...this.#running.keys()];
  }

  /** The workspace's process, started if need be. Many callers at once share one start. */
  async ensure(id: number, name: string, { visitor = false } = {}): Promise<Running> {
    const held = this.#running.get(id);
    if (held) return held;
    let starting = this.#starting.get(id);
    if (!starting) {
      starting = this.#spawn(id, name, visitor).finally(() => this.#starting.delete(id));
      this.#starting.set(id, starting);
    }
    // An owner who joined a visitor's start that found no room asks again, with an owner's standing.
    return visitor ? starting : starting.catch((error) => { if (error instanceof PoolFull) return this.#spawn(id, name, false); throw error; });
  }

  async #spawn(id: number, name: string, visitor: boolean): Promise<Running> {
    if (this.#running.size + this.#starting.size > this.#max) {
      // Processes only visitors have used go first. A stopped process comes back locked, so a visitor may only ever put out one of those.
      const idle = [...this.#running.values()].filter((w) => w.inflight === 0 && !this.#kept(w.id) && !(visitor && w.owned))
        .sort((a, b) => Number(a.owned ?? false) - Number(b.owned ?? false) || a.lastUsed - b.lastUsed)[0];
      if (!idle) throw new PoolFull('Every workspace slot is busy.');
      await this.stop(idle.id);
    }
    const dir = this.dirOf(id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const secret = randomBytes(32);
    const scratch = join(this.#config.scratchBase ?? join(this.#config.root, 'run'), String(id));
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const publicOrigin = this.#hooks.publicOrigin(id);
    // Only what a workspace needs. Notably not the master key, the control plane's database, or anything an operator configured.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: dir, TMPDIR: scratch, NODE_ENV: process.env.NODE_ENV,
      SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: this.#config.origin, SHOUTFETTI_PORT: '8787', SHOUTFETTI_SCRATCH: scratch, SHOUTFETTI_WORKSPACE_ID: String(id),
      ...(publicOrigin ? { SHOUTFETTI_PUBLIC_ORIGIN: publicOrigin } : {}),
      // The public half of the send key and this workspace's own folder in the queue: it can put sealed posts there and can open none of them.
      ...(this.#config.sendKey ? { SHOUTFETTI_SEND_PUBLIC_KEY: this.#config.sendKey.toString('base64'), SHOUTFETTI_SEND_QUEUE: join(this.#config.root, 'sendqueue', String(id)), ...(this.#hooks.tokenLine?.(id) ? { SHOUTFETTI_SEND_STANDING: '1' } : {}) } : {}),
      ...(Object.keys(this.#hooks.sharedApps?.(id) ?? {}).length ? { SHOUTFETTI_SHARED_APPS: JSON.stringify(this.#hooks.sharedApps!(id)), SHOUTFETTI_BROKER: `http://127.0.0.1:${this.#config.port}` } : {}),
    };
    const [command, ...args] = this.#config.workerCommand;
    const child = spawn(command!, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
    const hello = JSON.stringify({
      id, name, secret: secret.toString('base64'), texting: this.#hooks.texting(id),
      serviceKey: this.#hooks.serviceKey?.(id) ?? null, screenMinutes: Math.round(this.#config.idleMs / 60_000),
      ownNetwork: this.#hooks.ownNetwork?.(id) === true,
    });
    child.stdin!.on('error', () => undefined);
    child.stdin!.write(`${hello}\n`);

    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('The workspace did not start in time.')); }, 60_000);
      const lines = createInterface({ input: child.stdout! });
      lines.on('line', (line) => {
        const m = /^READY (\d+)$/.exec(line);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`The workspace stopped while starting (code ${code}).`)); });
    });
    const running: Running = { id, port, secret, child, lastUsed: this.#clock(), inflight: 0, failures: 0 };
    this.#running.set(id, running);
    child.once('exit', () => { if (this.#running.get(id) === running) this.#running.delete(id); });
    return running;
  }

  /** Calls one workspace process. The only place that dials a port, and it dials the port of the id it was given. */
  async call(w: Running, mode: Mode, method: string, pathAndQuery: string, init: { headers?: Headers; body?: BodyInit | null; signal?: AbortSignal; touch?: boolean } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set(PROOF_HEADER, makeProof(w.secret, w.id, mode, method, pathAndQuery));
    const request: RequestInit & { duplex?: 'half' } = { method, headers, redirect: 'manual', signal: init.signal };
    if (init.body) { request.body = init.body; request.duplex = 'half'; }
    w.inflight++;
    if (mode === 's') w.owned = true;
    if (init.touch !== false) w.lastUsed = this.#clock();
    try {
      const answer = await fetch(`http://127.0.0.1:${w.port}${pathAndQuery}`, request);
      // A process that is not this workspace's must never be believed, whatever it says.
      if (answer.headers.get(WORKSPACE_HEADER) !== String(w.id)) {
        await answer.body?.cancel().catch(() => undefined);
        void this.stop(w.id);
        throw new Error(`The workspace process answered as another workspace (status ${answer.status}).`);
      }
      return answer;
    } finally {
      w.inflight--;
    }
  }

  /** The proof secret of a running workspace, to check a call it makes to the service. Null when it is not running. */
  secretOf(id: number): Buffer | null { return this.#running.get(id)?.secret ?? null; }

  async stop(id: number): Promise<void> {
    const w = this.#running.get(id);
    const starting = this.#starting.get(id);
    if (!w && starting) await starting.then((s) => this.stop(s.id), () => undefined);
    if (!w) return;
    this.#running.delete(id);
    await this.#record(w).catch(() => undefined);
    await new Promise<void>((resolve) => {
      if (w.child.exitCode !== null || w.child.signalCode) return resolve();
      const timer = setTimeout(() => w.child.kill('SIGKILL'), 10_000);
      w.child.once('exit', () => { clearTimeout(timer); resolve(); });
      w.child.kill('SIGTERM');
    });
  }

  async stopAll(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await Promise.all([...this.#running.keys()].map((id) => this.stop(id)));
  }

  async #record(w: Running): Promise<void> {
    const answer = await this.call(w, 'a', 'GET', '/_sf/status', { signal: AbortSignal.timeout(3000), touch: false });
    const body = (await answer.json()) as { dueAt: number | null; busy?: boolean };
    w.busy = body.busy === true;
    this.#hooks.due(w.id, body.dueAt);
  }

  /** Health check and idle shutdown. Called on a timer, and directly by tests. */
  async sweep(): Promise<void> {
    const now = this.#clock();
    for (const w of [...this.#running.values()]) {
      try {
        await this.#record(w);
        w.failures = 0;
      } catch {
        // Two misses in a row and the process is replaced on the next request. Not while it is in the middle of a request, though:
        // putting a big move file in keeps it busy for minutes, and killing it then would cut that half way.
        w.failures++;
        if (w.inflight === 0 ? w.failures >= 2 : w.failures >= 80) { await this.stop(w.id); continue; }
      }
      if (w.inflight === 0 && !w.busy && !this.#kept(w.id) && now - w.lastUsed > this.#config.idleMs) await this.stop(w.id);
    }
  }

  startTimer(everyMs = 15_000): void {
    this.#timer = setInterval(() => void this.sweep().catch(() => undefined), everyMs);
    this.#timer.unref();
  }
}
