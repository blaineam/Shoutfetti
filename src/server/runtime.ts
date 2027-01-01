// Everything that runs while there is data to run on, and the doors that open and close it.
//
// The HTTP server is always up. Behind it is either nothing (locked) or the whole app. Unlocking builds the app on a database opened
// with the key; locking stops it, closes the database and forgets the keys. While locked, nothing here can read any data, so the
// scheduled-post publisher, texting and email do not run. That is the price of keeping the key off the disk.
import { randomInt, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type ContentfulStatusCode } from 'hono/utils/http-status';
import { createApp } from './app.ts';
import { newSetupCode } from './auth.ts';
import { backupIfDue } from './backup.ts';
import { type Config, loadConfig } from './config.ts';
import { CloudSender } from './edge/cloud.ts';
import { EdgeSync } from './edge/sync.ts';
import { EmailSender } from './email/sender.ts';
import { makeEmailContext, purgeOldEmail } from './email/status.ts';
import { createWorkspace, type DB, MIGRATIONS_COUNT, openDb } from './db.ts';
import { MANAGED_POLICY } from './managed/store.ts';
import { type QueueOptions, QueueSync } from './managed/sendsync.ts';
import { finishKey, purgeMigrationLeftovers } from './migration.ts';
import { UserError } from './normalize.ts';
import { purgePlans } from './plans.ts';
import { runDue } from './schedules.ts';
import { SecretBox } from './secrets.ts';
import { Publisher } from './social/publisher.ts';
import { purgeOldChat } from './chat/chat.ts';
import { purgeOld } from './texting/inbox.ts';
import { receive } from './texting/inbound.ts';
import { Sender } from './texting/sender.ts';
import { PhoneWaker } from './texting/phone-wake.ts';
import { makeContext } from './texting/status.ts';
import { begin, createFresh, type Progress, run as encryptRun } from './vault/encrypt.ts';
import { type Keys, PENDING_KEYSTORE, type Vault } from './vault/vault.ts';
import { KEYSTORE_FILE, PRF_SALT, type Secret } from './vault/keystore.ts';
import { lockPage, lockScript } from './vault/lockpage.ts';
import { type Notice } from './vault/notice.ts';
import { callerOf, HERE, Tries } from './vault/tries.ts';
import { setFileKey, wipeScratch } from './vault/storage.ts';
import { fromAcceptHeader } from '../shared/i18n/core.ts';
import { msg } from '../shared/i18n/core.ts';

export type State = 'fresh' | 'unprotected' | 'locked' | 'interrupted' | 'migrating' | 'unlocked';

export interface VaultStatus {
  state: State;
  /** True when the data on disk is encrypted, whether or not it is unlocked right now. */
  encrypted: boolean;
  progress: Progress | null;
  error: string | null;
  autolockMinutes: number;
  unlockAtStart: boolean;
  hasKeyfile: boolean;
  /** Passkeys that can open the vault (credential ids, not secret). */
  passkeys: string[];
  /** Hosted: work goes on behind locked screens, because the owner chose that. */
  keepsOpen: boolean;
  /** When something is waiting to be sent, so a locked screen can say so. */
  nextDue: number | null;
}

/** What the signed-in parts of the app are given, so they can change the vault. */
export interface Controls {
  /** True in the hosted (managed) edition. The app only uses it to show or hide sections that exist there. */
  hosted?: boolean;
  status(): VaultStatus;
  protect(passphrase: string): Promise<{ recoveryKey: string }>;
  lock(): Promise<void>;
  changePassphrase(current: string, next: string): Promise<void>;
  newRecovery(passphrase: string): Promise<string>;
  addKeyfile(passphrase: string): Promise<string>;
  removeKeyfile(passphrase: string): Promise<void>;
  setAutolock(minutes: number): void;
  addPasskey(credentialId: string, prf: Buffer): void;
  removePasskey(credentialId: string): void;
}

export interface Options {
  env?: NodeJS.ProcessEnv;
  vault: Vault;
  /** Tests turn the timers off and call `tick` themselves. */
  timers?: boolean;
  clock?: () => number;
  notice?: Notice | null;
  log?: (line: string) => void;
  /**
   * Managed edition only: this process IS one workspace. Its keys come from the control plane (never typed in, never on disk), so it
   * starts unlocked and cannot be locked, protected or re-keyed from inside. Self-hosted installs never set this.
   */
  /** A hosted workspace: the same passphrase vault as a self-hosted install, so the service holds no key that opens it. Only its name and whether the operator allowed texting come from outside. */
  managed?: { name: string; texting?: boolean; serviceKey?: Buffer | null; screenMinutes?: number; sendQueue?: Pick<QueueOptions, 'dir' | 'root' | 'sendKey' | 'workspace' | 'shared' | 'standing'> };
}

interface Services {
  db: DB;
  box: SecretBox;
  config: Config;
  app: Hono<any>;
  sender: Sender;
  publisher: Publisher;
  queue: QueueSync | null;
  tick(): void;
  housekeeping(): void;
  stop(): void;
}

const SIX_HOURS = 6 * 3600_000;
/** After this many wrong tries the first-run code is replaced by a new one. */
const CODE_TRIES = 10;

export class Runtime {
  readonly vault: Vault;
  readonly env: NodeJS.ProcessEnv;
  readonly base: Config;
  readonly clock: () => number;
  state: State = 'locked';
  services: Services | null = null;
  progress: Progress | null = null;
  error: string | null = null;
  /** What a first-time visitor has to type to set the passphrase, printed in the log like the sign-in code is. */
  freshCode: string | null = null;
  #codeTries: Tries;
  #codeWrong = 0;
  #timers: NodeJS.Timeout[] = [];
  #useTimers: boolean;
  #notice: Notice | null;
  #log: (line: string) => void;
  #lastActive: number;
  #lastNoticeAt = 0;
  #lastNoticeDue: number | null = null;
  #announced = false;
  #passkeyChallenges = new Map<string, number>();
  #busy = false;
  /**
   * Hosted, where its owner chose "keeps working while locked": the data is open for the work that runs by itself (posts, release
   * campaigns, sends, access tokens with set permissions), while a person still has to give the passphrase to see or change anything.
   */
  #keepsOpen = false;
  /** With #keepsOpen: a person has given the passphrase, and has not been away too long since. */
  #screens = false;
  readonly outer: Hono;
  readonly #managed: Options['managed'] | null;
  #raw: DB | null = null;

  constructor(options: Options) {
    this.vault = options.vault;
    this.env = options.env ?? process.env;
    this.clock = options.clock ?? (() => Date.now());
    this.#codeTries = new Tries(() => this.clock());
    this.#useTimers = options.timers !== false;
    this.#notice = options.notice === undefined ? null : options.notice;
    this.#log = options.log ?? ((line) => console.log(line));
    this.#lastActive = this.clock();
    this.#managed = options.managed ?? null;
    const mode = this.vault.mode;
    this.base = loadConfig(this.env, { locked: mode === 'encrypted' || mode === 'interrupted' });
    this.outer = this.#routes();
  }

  get fetch() {
    return (request: Request, env?: unknown) => this.outer.fetch(request, env as object);
  }

  // ---- Starting ----------------------------------------------------------------------------

  async start(): Promise<void> {
    const mode = this.vault.mode;
    if (this.#managed && (mode === 'unprotected' || this.env.SHOUTFETTI_ENCRYPTION === 'off')) throw new Error('A hosted workspace is always protected by its customer\'s passphrase.');
    if (mode === 'unprotected' || (mode === 'fresh' && this.env.SHOUTFETTI_ENCRYPTION === 'off')) {
      this.#run(null);
    } else if (mode === 'fresh') {
      this.state = 'fresh';
      this.freshCode = String(randomInt(10_000_000, 99_999_999));
    } else if (mode === 'interrupted') {
      this.state = 'interrupted';
    } else {
      this.state = 'locked';
      if (this.#managed) await this.#openForWork(); else await this.#unlockFromOutside();
    }
    if (this.#useTimers) this.#timers.push(setInterval(() => void this.watch(), 30_000));
  }

  async #openForWork(): Promise<void> {
    const key = this.#managed?.serviceKey;
    if (!key) return;
    try {
      await this.unlock({ service: key });
    } catch (error) {
      console.error(`OPEN FOR WORK: ${(error as Error).message} This workspace waits for its owner.`);
    }
  }

  /** What a person sees: locked until they give the passphrase, even where the work goes on behind it. */
  get screenState(): State {
    return this.state === 'unlocked' && this.#keepsOpen && !this.#screens ? 'locked' : this.state;
  }
  get keepsOpen(): boolean {
    return this.#keepsOpen;
  }

  /** The owner lets the service open this workspace for work that runs by itself. Their own secret is needed, and is used here only. */
  async keepOpen(secret: Secret, key: Buffer): Promise<void> {
    if (!this.#managed || !['locked', 'unlocked'].includes(this.state)) throw new UserError(msg('Nothing is waiting to be unlocked.'), 409);
    await this.unlock(secret);
    await this.vault.addService(secret, key);
    this.#keepsOpen = true;
    this.#screens = true;
    this.#lastActive = this.clock();
  }

  /** Takes that back. The workspace locks unless its owner has it open. */
  async stopKeepingOpen(): Promise<void> {
    this.vault.removeService();
    const away = this.screenState === 'locked';
    this.#keepsOpen = false;
    if (away) await this.lock();
  }

  /** The opt-in "unlock at start": a secret the owner's orchestrator supplies from outside the data folder. */
  async #unlockFromOutside(): Promise<void> {
    const { SHOUTFETTI_PASSPHRASE: passphrase, SHOUTFETTI_PASSPHRASE_FILE: file, SHOUTFETTI_KEYFILE: keyfile } = this.env;
    let secret: Secret | null = null;
    try {
      if (passphrase) secret = { passphrase };
      else if (file) secret = { passphrase: readFileSync(file, 'utf8').replace(/\r?\n$/, '') };
      else if (keyfile) secret = { keyfile: readFileSync(keyfile) };
    } catch (error) {
      this.#log(`UNLOCK AT START: the secret could not be read: ${(error as Error).message}`);
    }
    if (!secret) return;
    try {
      await this.unlock(secret);
      this.#log('Unlocked at start with a secret from outside the data folder.');
    } catch (error) {
      this.#log(`UNLOCK AT START FAILED: ${(error as Error).message}. Shoutfetti stays locked.`);
    }
  }

  // ---- Building and stopping the app ----------------------------------------------------------

  #run(keys: Keys | null): void {
    const { dataDir } = this.vault;
    let db = openDb(dataDir, MIGRATIONS_COUNT, keys?.database ?? null);
    let box: SecretBox;
    let edgeKey: string | null = null;
    const managed = this.#managed;
    if (managed) {
      // Inside its own file a workspace is always workspace 1, like a self-hosted install, so a moved-in install and a restored copy line up.
      // The file, the key and the process are what keep tenants apart (docs/MANAGED.md). Texting is off unless the operator allowed it.
      this.#raw = db;
      db = createWorkspace(db, 1, managed.name, managed.texting ? { texting: true } : MANAGED_POLICY);
    }
    if (keys) {
      // Keys that used to be files beside the data live inside it now. A new one (from "npm run setup") is taken in and its file wiped.
      const loose = join(dataDir, 'edge.key');
      if (existsSync(loose)) {
        db.prepare("INSERT OR REPLACE INTO vault_secrets (name, value) VALUES ('edge.key', ?)").run(readFileSync(loose, 'utf8').trim());
        rmSync(loose, { force: true });
      }
      box = SecretBox.fromDb(db);
      edgeKey = String(db.prepare("SELECT value FROM vault_secrets WHERE name = 'edge.key'").get()?.value ?? '') || null;
    } else {
      finishKey(dataDir, db);
      box = SecretBox.fromDataDir(dataDir);
    }
    const config = keys && !managed ? loadConfig(this.env, { edgeKey }) : this.base;
    this.services = this.#services(db, config, box);
    this.state = keys ? 'unlocked' : 'unprotected';
    this.error = null;
    this.progress = null;
    this.#lastActive = this.clock();
    if (this.#useTimers) this.#timers.push(...this.#schedule(this.services));
    this.services.housekeeping();
    const code = managed ? null : newSetupCode(db);
    if (code) this.#log(`\n  First-time setup code: ${code}\n`);
    this.#log(this.state === 'unlocked' ? 'Your data is encrypted and unlocked.' : 'WARNING: your data is NOT encrypted. Open Settings › Security to protect it.');
  }

  #services(db: DB, config: Config, box: SecretBox): Services {
    const clock = () => this.clock();
    const sender = new Sender(makeContext(db, config, box, receive));
    const mailer = new EmailSender(makeEmailContext(db, config, box));
    const edge = new EdgeSync(sender.ctx, config);
    const cloud = new CloudSender(sender.ctx, edge, clock, mailer.ctx);
    if (edge.enabled) sender.ctx.publishPicture = (name, data, type) => edge.publishPicture(name, data, type);
    // Hosted, with a send queue: what went out while this was locked is read first, and from here the send worker does the publishing.
    const queueOptions = this.#managed?.sendQueue;
    const queue = queueOptions ? new QueueSync({ ...queueOptions, db, box, config, clock }) : null;
    const publisher = new Publisher({ db, config, box, clock, sendsElsewhere: queue !== null, publishPicture: edge.enabled ? (name, data, type, keepDays) => edge.publishPicture(name, data, type, keepDays) : undefined });
    const waker = new PhoneWaker({ db, box, clock });
    const controls = this.controls();
    const app = createApp(db, config, box, sender.ctx, mailer.ctx, clock, controls, queue);
    edge.attach((request) => app.fetch(request));
    let held = false;
    const services: Services = {
      db, box, config, app, sender, publisher, queue,
      tick: () => {
        queue?.tick().catch((error: Error) => console.error(`SEND QUEUE: ${error.name}`));
        edge.tick().catch((error: Error) => console.error(`CLOUDFLARE WORKER: ${error.stack}`));
        cloud.tick().catch((error: Error) => console.error(`CLOUD SENDING: ${error.stack}`));
        // With a Worker, nothing is sent until its queue has been read, so a STOP that arrived while this computer was off is applied first.
        if (!edge.fresh()) {
          if (!held) console.error('Sending is on hold until the Cloudflare Worker has been read.');
          held = true;
          publisher.tick().catch((error: Error) => console.error(`SOCIAL PROBLEM: ${error.stack}`));
          return;
        }
        held = false;
        sender.tick().catch((error: Error) => console.error(`SENDING PROBLEM: ${error.stack}`));
        waker.tick().catch((error: Error) => console.error(`PHONE WAKE: ${error.stack}`));
        mailer.tick().catch((error: Error) => console.error(`EMAIL PROBLEM: ${error.stack}`));
        publisher.tick().catch((error: Error) => console.error(`SOCIAL PROBLEM: ${error.stack}`));
      },
      housekeeping: () => {
        try {
          purgePlans(db);
          purgeMigrationLeftovers(this.vault.dataDir, Date.now());
          purgeOld(db, Date.now());
          purgeOldEmail(db, Date.now());
          purgeOldChat(db);
          // A managed workspace is backed up by the operator (data folder and salt, apart from the master key), not by itself.
          const made = this.#managed ? null : backupIfDue(db, this.vault.dataDir, config.backupDir, this.vault.store());
          if (made) this.#log(`Backup saved: ${made}`);
          this.#rememberDue(db);
        } catch (error) {
          console.error(`BACKUP FAILED: ${(error as Error).message}`);
        }
      },
      stop: () => undefined,
    };
    return services;
  }

  #schedule(s: Services): NodeJS.Timeout[] {
    return [
      setInterval(() => s.housekeeping(), 3600_000),
      setInterval(() => { if (this.services === s) s.tick(); }, 1000),
      // Repeating sends are looked at every half minute.
      setInterval(() => runDue(s.db, Date.now()), 30_000),
      setInterval(() => this.#rememberDue(s.db), 60_000),
    ];
  }

  /** Keeps the time the next post is due beside the keys, so a locked app can say something is waiting. Only a time, nothing else. */
  #rememberDue(db: DB): void {
    if (this.state !== 'unlocked') return;
    const row = db.prepare(`SELECT min(scheduled_at) AS t FROM social_posts WHERE workspace_id = ${db.workspace} AND state IN ('queued','scheduled')`).get();
    const run = db.prepare("SELECT min(next_at) AS t FROM runs WHERE state IN ('scheduled','sending','paused') AND next_at > 0").get();
    const times = [row?.t, run?.t].filter((t) => typeof t === 'number' && t > 0) as number[];
    this.vault.update({ nextDue: times.length ? Math.min(...times) : null });
  }

  /** Stops everything that reads data, closes the database, and removes every decrypted copy from the scratch folder. */
  #stop(): void {
    for (const timer of this.#timers.splice(0)) clearInterval(timer);
    if (this.#useTimers) this.#timers.push(setInterval(() => void this.watch(), 30_000));
    const s = this.services;
    this.services = null;
    if (s) {
      try {
        s.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        s.db.close();
        this.#raw?.close();
        this.#raw = null;
      } catch { /* closed already */ }
    }
  }

  // ---- Unlocking and locking -------------------------------------------------------------

  async unlock(secret: Secret, caller = HERE): Promise<void> {
    if (this.state === 'unlocked' && this.screenState === 'locked') {
      await this.vault.check(secret, caller);
      this.#screens = true;
      this.#lastActive = this.clock();
      return;
    }
    if (this.state === 'unlocked' || this.state === 'unprotected') return;
    if (this.state !== 'locked') throw new UserError(msg('Nothing is waiting to be unlocked.'), 409);
    if (this.#busy) throw new UserError(msg('Another unlock is in progress.'), 409);
    this.#busy = true;
    try {
      const keys = await this.vault.unlock(secret, KEYSTORE_FILE, caller);
      try {
        this.#run(keys);
      } catch (error) {
        this.vault.lock();
        throw error;
      }
      this.#announced = false;
      this.#keepsOpen = 'service' in secret;
      this.#screens = !('service' in secret);
    } finally {
      this.#busy = false;
    }
  }

  async lock(): Promise<void> {
    if (this.state !== 'unlocked') return;
    if (this.#keepsOpen) {
      // Locking the screens is all a person asks for here. The work behind them goes on.
      this.#screens = false;
      return;
    }
    const db = this.services?.db;
    if (db) this.#rememberDue(db);
    const publisher = this.services?.publisher;
    // Timers stop first, then a pass in progress is given time to finish before the database is closed under it.
    for (const timer of this.#timers.splice(0)) clearInterval(timer);
    for (let waited = 0; publisher?.busy && waited < 60_000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    // Everything scheduled is sealed for the send worker before the key goes away.
    await this.services?.queue?.sync().catch((error: Error) => console.error(`SEND QUEUE: ${error.name}`));
    this.#stop();
    this.vault.lock();
    wipeScratch();
    this.state = 'locked';
    this.#lastNoticeAt = 0;
  }

  /** Called every half minute: locks when idle for too long, and tells the owner if something is waiting. */
  async watch(): Promise<void> {
    const now = this.clock();
    if (this.state === 'unlocked') {
      const minutes = (this.vault.store()?.autolockMinutes ?? 0) || (this.#keepsOpen ? this.#managed?.screenMinutes ?? 20 : 0);
      if (minutes > 0 && now - this.#lastActive > minutes * 60_000) await this.lock();
      return;
    }
    if (this.state !== 'locked' || !this.#notice) return;
    const due = this.vault.store()?.nextDue ?? null;
    const overdue = due !== null && due <= now;
    const first = !this.#announced;
    const again = overdue && (this.#lastNoticeDue !== due || now - this.#lastNoticeAt >= SIX_HOURS);
    if (!first && !again) return;
    this.#announced = true;
    this.#lastNoticeAt = now;
    this.#lastNoticeDue = overdue ? due : null;
    const where = this.base.origin;
    const subject = overdue ? 'Shoutfetti is locked and posts are overdue' : 'Shoutfetti restarted and is locked';
    const text = overdue
      ? `Shoutfetti is locked, so scheduled posts and messages that were due cannot go out. Unlock it: ${where}`
      : `Shoutfetti restarted and is waiting for its passphrase. Nothing scheduled will go out until it is unlocked: ${where}`;
    await this.#notice(subject, text).catch(() => undefined);
  }

  // ---- Controls given to the signed-in app ---------------------------------------------------

  status(): VaultStatus {
    const store = this.vault.store();
    return {
      state: this.screenState, keepsOpen: this.#keepsOpen, encrypted: this.vault.mode === 'encrypted' || this.state === 'unlocked' || this.state === 'locked',
      progress: this.progress, error: this.error, autolockMinutes: store?.autolockMinutes ?? 0,
      unlockAtStart: !!(this.env.SHOUTFETTI_PASSPHRASE || this.env.SHOUTFETTI_PASSPHRASE_FILE || this.env.SHOUTFETTI_KEYFILE),
      hasKeyfile: this.vault.hasKeyfile(), passkeys: this.vault.passkeyIds(), nextDue: store?.nextDue ?? null,
    };
  }

  /** When the next scheduled post or send is due (ms), or null. The control plane uses it to wake an idle workspace. */
  dueAt(): number | null {
    const db = this.services?.db;
    if (!db) return null;
    const row = db.prepare(`SELECT min(scheduled_at) AS t FROM social_posts WHERE workspace_id = ${db.workspace} AND state IN ('queued','scheduled')`).get();
    const run = db.prepare("SELECT min(next_at) AS t FROM runs WHERE state IN ('scheduled','sending','paused') AND next_at > 0").get();
    const times = [row?.t, run?.t].filter((t) => typeof t === 'number' && t > 0) as number[];
    return times.length ? Math.min(...times) : null;
  }

  controls(): Controls {
    return {
      hosted: Boolean(this.#managed),
      status: () => this.status(),
      protect: (passphrase) => this.protect(passphrase),
      lock: () => this.lock(),
      changePassphrase: (current, next) => this.vault.changePassphrase(current, next),
      newRecovery: (passphrase) => this.vault.newRecovery(passphrase),
      addKeyfile: async (passphrase) => (await this.vault.addKeyfile(passphrase)).toString('base64'),
      removeKeyfile: (passphrase) => this.vault.removeKeyfile(passphrase),
      addPasskey: (id, prf) => this.vault.addPasskey(id, prf),
      removePasskey: (id) => this.vault.removePasskey(id),
      setAutolock: (minutes) => this.vault.update({ autolockMinutes: Math.max(0, Math.min(1440, Math.round(minutes))) }),
    };
  }

  /** Moves a running, unprotected install into the vault. Everything stops while it happens, and starts again unlocked. */
  async protect(passphrase: string): Promise<{ recoveryKey: string }> {
    if (this.state !== 'unprotected') throw new UserError(msg('This data is already protected.'), 409);
    const recoveryKey = await begin(this.vault, passphrase);
    this.#stop();
    this.state = 'migrating';
    this.progress = { phase: 'build', done: 0, total: 1 };
    void this.#finishMove();
    return { recoveryKey };
  }

  async #finishMove(): Promise<void> {
    try {
      const keys = this.vault.keys();
      setFileKey(keys.files);
      await encryptRun(this.vault, this.base.backupDir, (p) => { this.progress = p; });
      this.#run(keys);
    } catch (error) {
      this.error = (error as Error).message;
      this.state = 'interrupted';
      this.vault.lock();
      console.error(`PROTECTING THE DATA STOPPED: ${(error as Error).stack}`);
    }
  }

  /** After an interrupted move: the passphrase opens the pending keystore and the move carries on. */
  async resume(passphrase: string, caller = HERE): Promise<void> {
    if (this.state !== 'interrupted') throw new UserError(msg('Nothing is waiting to be finished.'), 409);
    const file = existsSync(join(this.vault.dataDir, PENDING_KEYSTORE)) ? PENDING_KEYSTORE : KEYSTORE_FILE;
    await this.vault.unlock({ passphrase }, file, caller);
    this.state = 'migrating';
    this.error = null;
    this.progress = { phase: 'build', done: 0, total: 1 };
    void this.#finishMove();
  }

  async setup(passphrase: string, code: string, skip: boolean, caller = HERE): Promise<{ recoveryKey: string | null }> {
    if (this.state !== 'fresh') throw new UserError(msg('This is already set up.'), 409);
    // In a hosted workspace the service has already signed the customer in, and a workspace that is not protected is not allowed.
    if (this.#managed && skip) throw new UserError(msg('The service looks after this for you.'), 403);
    if (!this.#managed) {
      this.#codeTries.check(caller);
      if (!this.freshCode || code.trim() !== this.freshCode) {
        this.#codeTries.failed(caller);
        if (++this.#codeWrong >= CODE_TRIES) {
          this.#codeWrong = 0;
          this.freshCode = String(randomInt(10_000_000, 99_999_999));
          this.#log(`\n  Passphrase page code: ${this.freshCode}\n  This one replaces the code before it, after ${CODE_TRIES} wrong tries.\n`);
        }
        throw new UserError(msg('That setup code is not right. It is printed in the log where Shoutfetti started.'), 403);
      }
    }
    if (skip) {
      this.#run(null);
      return { recoveryKey: null };
    }
    const recoveryKey = await createFresh(this.vault, passphrase);
    const keys = this.vault.keys();
    setFileKey(keys.files);
    this.#run(keys);
    return { recoveryKey };
  }

  /** For tests and shutdown. */
  close(): void {
    this.#stop();
    for (const timer of this.#timers.splice(0)) clearInterval(timer);
    this.vault.lock();
    wipeScratch();
  }

  // ---- HTTP -------------------------------------------------------------------------------

  #routes(): Hono {
    const app = new Hono();
    const allowed = new Set([new URL(this.base.origin).host, `localhost:${this.base.port}`, `127.0.0.1:${this.base.port}`]);
    const secure = this.base.origin.startsWith('https:');
    app.onError((error, c) => {
      if (error instanceof UserError) return c.json({ error: error.message }, error.status as ContentfulStatusCode);
      if (error instanceof SyntaxError) return c.json({ error: msg('The request was not valid JSON.') }, 400);
      console.error(error.stack);
      return c.json({ error: msg('Something went wrong on the server.') }, 500);
    });
    // A person (never an access token or a visitor to the public pages) in front of locked screens.
    const waiting = (c: { req: { header(n: string): string | undefined } }) =>
      this.services !== null && this.screenState === 'locked' && (c.req.header('cookie') ?? '').includes('shoutfetti=') && !c.req.header('authorization');
    app.use('*', async (c, next) => {
      const sessionCookie = (c.req.header('cookie') ?? '').includes('shoutfetti=');
      if (sessionCookie) this.#lastActive = this.clock();
      if (!this.services) {
        // Locked, or not yet set up: only the vault's own doors, and the page that opens them.
        const host = c.req.header('host') ?? new URL(c.req.url).host;
        if (!allowed.has(host) && !(this.base.publicOrigin && host === new URL(this.base.publicOrigin).host)) return c.text('Unknown host.', 421);
      }
      await next();
      if (!this.services || waiting(c)) {
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Cache-Control', 'no-store');
        if (secure) c.header('Strict-Transport-Security', 'max-age=31536000');
      }
    });
    const json = async <T>(c: { req: { json(): Promise<unknown> } }): Promise<T> => {
      const value = await c.req.json();
      if (!value || typeof value !== 'object') throw new UserError(msg('The request was empty.'));
      return value as T;
    };
    const sameSite = (c: { req: { method: string; header(n: string): string | undefined } }) => {
      if (c.req.method !== 'GET' && c.req.header('origin') !== this.base.origin) throw new UserError(msg('This request came from another address.'), 403);
    };

    // A hosted workspace's signed-in customer (the gate drops every browser cookie and sets its own for them alone) has one count wherever
    // they are. Anyone else is counted by their own address, and is never taken for someone at this computer.
    const caller = (c: Context) => {
      if (this.#managed && (c.req.header('cookie') ?? '').includes('shoutfetti=')) return HERE;
      const who = callerOf((name) => c.req.header(name), (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress);
      return this.#managed && who === HERE ? 'visitor' : who;
    };
    // These doors are open before anyone has signed in, and what they take is small.
    const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: msg('That message is too long.') }, 413) });

    app.get('/healthz', (c) => (this.services ? this.services.app.fetch(c.req.raw) : c.json({ ok: true, state: this.state })));
    app.get('/api/vault/status', (c) => c.json({ ...this.status(), language: fromAcceptHeader(c.req.header('accept-language') ?? '') }));
    app.get('/api/vault/lock.js', (c) => c.body(lockScript(), 200, { 'Content-Type': 'text/javascript; charset=utf-8' }));
    // One tap: the passkey's answer proves who it is and derives the secret that opens the vault. Once open, the same answer signs in.
    app.get('/api/vault/passkey/options', (c) => {
      if (this.screenState !== 'locked') throw new UserError(msg('Nothing is waiting to be unlocked.'), 409);
      const ids = this.vault.passkeyIds();
      if (!ids.length) throw new UserError(msg('No passkey is set up to unlock this. Use your passphrase.'), 404);
      const challenge = randomBytes(32).toString('base64url');
      this.#passkeyChallenges.set(challenge, this.clock() + 5 * 60_000);
      for (const [key, until] of this.#passkeyChallenges) if (until < this.clock()) this.#passkeyChallenges.delete(key);
      return c.json({ challenge, rpId: new URL(this.base.origin).hostname, credentialIds: ids, salt: PRF_SALT.toString('base64url') });
    });
    app.post('/api/vault/unlock', small, async (c) => {
      sameSite(c);
      const input = await json<{ passphrase?: string; recovery?: string; keyfile?: string; passkey?: { credentialId: string; prf: string; response: { response?: { clientDataJSON?: string } } } }>(c);
      if (input.passkey) {
        const { credentialId, prf, response } = input.passkey;
        let challenge = '';
        try { challenge = JSON.parse(Buffer.from(String(response?.response?.clientDataJSON), 'base64url').toString()).challenge; } catch { /* checked next */ }
        const until = this.#passkeyChallenges.get(challenge);
        this.#passkeyChallenges.delete(challenge);
        if (!until || until < this.clock()) throw new UserError(msg('That took too long. Try again.'), 403);
        const secret = Buffer.from(String(prf), 'base64url');
        if (secret.length !== 32) throw new UserError(msg('This passkey cannot unlock your data. Use your passphrase instead.'));
        await this.unlock({ prf: secret, credentialId: String(credentialId) }, caller(c));
        // The same tap signs in. If it cannot (a passkey that was removed since), the vault is still open and sign-in is asked for.
        const services = this.services;
        if (services) {
          const row = services.db.prepare('INSERT INTO challenges (id, challenge, kind, grant_hash, expires_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
            .get(randomBytes(16).toString('hex'), challenge, 'login', null, Date.now() + 60_000);
          const answer = await services.app.fetch(new Request(new URL('/api/auth/login/verify', c.req.url), {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: this.base.origin, host: c.req.header('host') ?? new URL(this.base.origin).host },
            body: JSON.stringify({ challengeId: row!.id, response }),
          }));
          if (answer.ok) return answer;
        }
        return c.json({ ok: true, signedIn: false });
      }
      const secret: Secret | null = input.passphrase ? { passphrase: input.passphrase }
        : input.recovery ? { recovery: input.recovery } : input.keyfile ? { keyfile: Buffer.from(input.keyfile, 'base64') } : null;
      if (!secret) throw new UserError(msg('Enter your passphrase.'));
      await this.unlock(secret, caller(c));
      return c.json({ ok: true });
    });
    app.post('/api/vault/resume', small, async (c) => {
      sameSite(c);
      await this.resume((await json<{ passphrase?: string }>(c)).passphrase ?? '', caller(c));
      return c.json({ ok: true });
    });
    app.post('/api/vault/setup', small, async (c) => {
      sameSite(c);
      const input = await json<{ passphrase?: string; code?: string; skip?: boolean }>(c);
      return c.json(await this.setup(input.passphrase ?? '', input.code ?? '', !!input.skip, caller(c)));
    });

    app.all('*', (c) => {
      if (this.services && !waiting(c)) return this.services.app.fetch(c.req.raw);
      const path = new URL(c.req.url).pathname;
      const wantsPage = c.req.method === 'GET' && (c.req.header('accept') ?? '').includes('text/html');
      if (wantsPage) {
        return c.html(lockPage({ state: this.screenState, language: fromAcceptHeader(c.req.header('accept-language') ?? ''), status: this.status(), managed: this.#managed !== null }), 200);
      }
      if (path.startsWith('/api/') && !path.startsWith('/api/vault/')) {
        // Callers inside the app are told plainly; Twilio and the public pages are told to try again later.
        const mine = (c.req.header('cookie') ?? '').includes('shoutfetti=') || !!c.req.header('authorization');
        return c.json({ locked: true, state: this.screenState, error: msg('Shoutfetti is locked. Unlock it first.') }, mine ? 423 : 503, mine ? {} : { 'Retry-After': '300' });
      }
      return c.text(msg('Shoutfetti is locked. Unlock it first.'), 503, { 'Retry-After': '300' });
    });
    return app;
  }
}

export const newToken = () => randomBytes(16).toString('hex');
