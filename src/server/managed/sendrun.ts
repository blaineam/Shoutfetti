// The send worker's side of one post: unpacks the envelope into a small database of its own and runs the same publishers a workspace runs.
//
// One envelope is worked on at a time, so the few things that are process-wide here (the shared-app client and the relayed fetch) always
// belong to the envelope in hand. What the worker keeps between looks at a post (how far each account has got, which is what stops a post
// going out twice after a restart) is a database encrypted with a key worked out from the send key, so only the worker can read it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { createWorkspace, type DB, MIGRATIONS_COUNT, openDb } from '../db.ts';
import { onOwnNetwork } from '../outbound.ts';
import { SecretBox } from '../secrets.ts';
import { mediaDir } from '../social/media.ts';
import { Publisher } from '../social/publisher.ts';
import { provideApps } from '../social/settings.ts';
import { decryptFileTo } from '../vault/files.ts';
import { scratchDir, wipeFile } from '../vault/storage.ts';
import { accountList, answerFrom, buildFrom, checkPayload, fingerprint, nextAt, type PostPayload, rebox } from './sendpost.ts';
import { type Deliver, derivedKey, type Envelope, openEnvelope, publicOf, seal, type SendQueue } from './sendqueue.ts';
import { setSharedClient, SharedClient, type SharedNetwork } from './shared-client.ts';
import { MANAGED_POLICY } from './store.ts';

export interface RunnerOptions {
  privateKey: Buffer;
  env?: NodeJS.ProcessEnv;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Where the control plane answers, and the key that says this is the send worker: for posts through the service's own developer apps. */
  broker?: { url: string; key: Buffer } | null;
}

/** How many steps of one post are done in a row before the others get a turn. */
const STEPS = 40;
const CACHE_ID = '0'.repeat(24);
const CACHE_KEPT_MS = 120 * 24 * 3600_000;

// ---- Requests that need the service's own app secret go through the control plane, for the envelope in hand only ----
const real = globalThis.fetch.bind(globalThis);
let relayed: typeof fetch | null = null;
let installed = false;
function install(): void {
  if (installed) return;
  installed = true;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => (relayed ?? real)(input as RequestInfo, init)) as typeof fetch;
}

// ---- Sign-ins the worker has renewed -------------------------------------------------------------------------------
// X and others give a new sign-in each time one is renewed and end the old one. A locked workspace cannot be told, and its other
// envelopes still hold the old one. So the worker remembers the newest sign-in for an account, with the fingerprints of every older one
// it replaces, sealed so only the worker can read it, and uses it wherever an envelope arrives with an older one.
interface Remembered { key: string; id: number; entry: unknown; replaces: string[]; at: number }
export class Renewed {
  readonly #file: string;
  readonly #privateKey: Buffer;
  readonly #ws: number;
  readonly box: SecretBox;
  list: Remembered[] = [];
  constructor(queue: SendQueue, privateKey: Buffer, ws: number) {
    this.#file = join(queue.home, 'renewed.sealed');
    this.#privateKey = privateKey;
    this.#ws = ws;
    this.box = new SecretBox(derivedKey(privateKey, `renewed/${ws}`));
    try {
      this.list = openEnvelope(privateKey, JSON.parse(readFileSync(this.#file, 'utf8')) as Envelope) as Remembered[];
    } catch {
      this.list = [];
    }
  }
  save(now: number): void {
    this.list = this.list.filter((r) => now - r.at < CACHE_KEPT_MS);
    if (!this.list.length) return rmSync(this.#file, { force: true });
    writeFileSync(`${this.#file}.new`, JSON.stringify(seal(publicOf(this.#privateKey), { ws: this.#ws, dueAt: 0, id: CACHE_ID }, this.list)), { mode: 0o600 });
    rmSync(this.#file, { force: true });
    writeFileSync(this.#file, readFileSync(`${this.#file}.new`), { mode: 0o600 });
    rmSync(`${this.#file}.new`, { force: true });
  }
}

const accountRows = (db: DB) => db.prepare('SELECT key, value FROM social').all().filter((r) => accountList(String(r.key)) !== null).map((r) => ({ key: String(r.key), value: JSON.parse(String(r.value)) as unknown }));
const listOf = (value: unknown) => (Array.isArray(value) ? value : [value]) as Array<{ id?: unknown }>;

/** Puts newer sign-ins in place of older ones, and returns each account's fingerprint as the run starts. */
export function useRenewed(db: DB, box: SecretBox, renewed: Renewed): Map<string, string> {
  const prints = new Map<string, string>();
  for (const { key, value } of accountRows(db)) {
    let changed = false;
    const list = listOf(value).map((entry) => {
      const print = fingerprint(entry, box);
      const newer = renewed.list.find((r) => r.key === key && r.id === Number(entry.id) && r.replaces.includes(print));
      const use = newer ? rebox(newer.entry, renewed.box, box) as { id?: unknown } : entry;
      if (newer) changed = true;
      prints.set(`${key}:${Number(entry.id)}`, fingerprint(use, box));
      return use;
    });
    if (changed) db.prepare('UPDATE social SET value = ? WHERE key = ?').run(JSON.stringify(Array.isArray(value) ? list : list[0]), key);
  }
  return prints;
}

function remember(db: DB, box: SecretBox, renewed: Renewed, before: Map<string, string>, now: number): Record<string, string[]> {
  let changed = false;
  const lines: Record<string, string[]> = {};
  for (const { key, value } of accountRows(db)) {
    for (const entry of listOf(value)) {
      const id = Number(entry.id);
      const was = before.get(`${key}:${id}`);
      const print = fingerprint(entry, box);
      const known = renewed.list.find((r) => r.key === key && r.id === id);
      if (known && fingerprint(known.entry, renewed.box) === print) lines[`${key}:${id}`] = known.replaces;
      if (!was || was === print) continue;
      const older = renewed.list.filter((r) => r.key === key && r.id === id);
      const replaces = [...new Set([was, ...older.flatMap((r) => r.replaces)])].filter((p) => p !== print);
      renewed.list = [...renewed.list.filter((r) => !(r.key === key && r.id === id)), { key, id, entry: rebox(entry, box, renewed.box), replaces, at: now }];
      lines[`${key}:${id}`] = replaces;
      changed = true;
    }
  }
  if (changed) renewed.save(now);
  return lines;
}

/** The production deliverer for the send worker. */
export function postRunner(o: RunnerOptions): Deliver {
  const clock = o.clock ?? (() => Date.now());
  const env = o.env ?? process.env;
  install();
  return async (ws, raw, about) => {
    const p: PostPayload = checkPayload(raw);
    const { queue, id } = about;
    const run = join(scratchDir(), `send-${ws}-${id}`);
    mkdirSync(mediaDir(run), { recursive: true, mode: 0o700 });
    const config = loadConfig({
      ...env, SHOUTFETTI_DATA: run, SHOUTFETTI_ORIGIN: p.config.origin, SHOUTFETTI_PUBLIC_ORIGIN: p.config.publicOrigin,
      SHOUTFETTI_WORKSPACE_ID: p.config.workspaceId === undefined ? '' : String(p.config.workspaceId), SHOUTFETTI_EDGE_URL: '',
    });
    const raw0 = openDb(queue.workDir(id), MIGRATIONS_COUNT, derivedKey(o.privateKey, `work/${ws}/${id}`));
    try {
      const db = createWorkspace(raw0, 1, 'send', MANAGED_POLICY);
      if (!db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} LIMIT 1`).get()) buildFrom(db, p);
      const box = new SecretBox(Buffer.from(p.boxKey, 'hex'));
      const renewed = new Renewed(queue, o.privateKey, ws);
      const before = useRenewed(db, box, renewed);
      // The files are only needed while an account has not started; later steps (publishing what is ready, checking) use none.
      const post = db.prepare(`SELECT id, state FROM social_posts WHERE workspace_id = ${db.workspace} LIMIT 1`).get()!;
      const unstarted = post.state === 'queued' || Boolean(db.prepare("SELECT 1 FROM social_direct WHERE post_id = ? AND state = 'pending'").get(post.id as number));
      if (unstarted) {
        for (const m of p.media) {
          if (!m.blob || !/^[a-f0-9]{16,64}\.[a-z0-9]{2,5}$/.test(String(m.row.file))) continue;
          await decryptFileTo(queue.mediaFile(m.blob), join(mediaDir(run), String(m.row.file)), Buffer.from(m.key, 'base64'));
        }
      }
      const shared = p.shared && Object.keys(p.shared).length && o.broker
        ? new SharedClient({ id: ws, secret: o.broker.key, broker: o.broker.url, apps: p.shared as Partial<Record<SharedNetwork, string>>, fetch: real, mode: 'w' }) : null;
      if (shared) {
        shared.provide();
        relayed = shared.wrapFetch(real);
      } else provideApps({});
      setSharedClient(shared);
      onOwnNetwork(p.ownNetwork === true);
      const pictures: string[] = JSON.parse(String(db.prepare("SELECT value FROM social WHERE key = '__public'").get()?.value ?? '[]'));
      const publisher = new Publisher({
        db, config, box, clock, sleep: o.sleep,
        publishPicture: async (name, data, type) => {
          queue.publishPublic(name, data, type);
          if (!pictures.includes(name)) pictures.push(name);
        },
      });
      let next: number | null = null;
      let lines: Record<string, string[]> = {};
      try {
        for (let step = 0; step < STEPS; step++) {
          await publisher.tick();
          next = nextAt(db, clock());
          if (next === null || next > clock()) break;
        }
      } finally {
        relayed = null;
        onOwnNetwork(false);
        setSharedClient(null);
        provideApps({});
        lines = remember(db, box, renewed, before, clock());
      }
      db.prepare("INSERT OR REPLACE INTO social (key, value) VALUES ('__public', ?)").run(JSON.stringify(pictures));
      // What happened, for the workspace's eyes only. Numbered, so answers are taken in order and none twice.
      const seq = Number(JSON.parse(String(db.prepare("SELECT value FROM social WHERE key = '__seq'").get()?.value ?? '0'))) + 1;
      db.prepare("INSERT OR REPLACE INTO social (key, value) VALUES ('__seq', ?)").run(String(seq));
      queue.answer(seal(Buffer.from(p.returnTo, 'base64'), { ws, dueAt: seq, id }, answerFrom(db, p, lines)));
      if (next === null) {
        for (const name of pictures) queue.unpublish(name);
        return null;
      }
      // A step that is due and did not move (a network asked to wait) is looked at again shortly, not in a tight loop.
      return { again: Math.max(next, clock() + 5000) };
    } finally {
      try {
        raw0.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch { /* closing anyway */ }
      raw0.close();
      wipeFile(run);
    }
  };
}
