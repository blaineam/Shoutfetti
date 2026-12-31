// The send queue: the one narrow exception to "the service cannot read a workspace".
//
// A workspace is locked unless its customer has typed the passphrase, and a locked workspace cannot send anything. A scheduled post must
// still go out while nobody is signed in, so when a customer schedules one, their UNLOCKED workspace seals ONLY what is needed to publish
// that one post (final text, the files, the target account, the minimum credential) into an envelope addressed to a SEND KEY. Only the send
// worker holds the private half; the control plane, the workspace processes and every operator route hold only the public half, so they can
// add envelopes and count them but cannot open one. At send time the worker opens the envelope, posts, and deletes it.
//
// What this means, stated plainly (docs/MANAGED.md): while a post is scheduled the service holds that post and its posting credential and
// could technically read them; a compromised send worker or operator with root on its host could read the queue. Everything else stays locked.
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isShown } from '../texting/public-media.ts';

const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const pub = (raw: Buffer) => createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
const priv = (raw: Buffer) => createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: 'der', type: 'pkcs8' });

export interface Envelope { v: 1; ws: number; id: string; dueAt: number; epk: string; nonce: string; ct: string; tag: string }
export interface Meta { ws: number; id: string; dueAt: number; tries: number; lastError: string | null }
export interface Receipt { id: string; ws: number; at: number; ok: boolean; /** A short code only, never a message that could carry content. */ code: string }

/** Makes the send key if there is none. The private half stays in this file (0600); only the public half is returned and written beside it. */
export function createSendKey(file: string): string {
  const pubFile = `${file}.pub`;
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const rawPriv = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  const rawPub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  try {
    // 'wx' creates the file atomically at 0600 and refuses an existing file or a planted link, so there is no check-then-write gap.
    writeFileSync(file, `${rawPriv.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return readFileSync(pubFile, 'utf8').trim();
    throw e;
  }
  writeFileSync(pubFile, `${rawPub.toString('base64')}\n`);
  return rawPub.toString('base64');
}
export const readSendPrivateKey = (file: string): Buffer => Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
/** The public half of a private key, for sealing something only its holder can open (the send worker's notes to itself). */
export const publicOf = (privateKey: Buffer): Buffer => createPublicKey(priv(privateKey)).export({ type: 'spki', format: 'der' }).subarray(-32);
/** A fresh pair for answers: a workspace keeps the private half inside its own encrypted database and puts the public half in each envelope. */
export function newKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'), privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('base64') };
}
/** A key only the holder of `privateKey` can work out again, for one named purpose. */
export const derivedKey = (privateKey: Buffer, purpose: string): Buffer => Buffer.from(hkdfSync('sha256', privateKey, Buffer.alloc(0), `shoutfetti/send/derived/${purpose}`, 32));

const aad = (m: { ws: number; id: string; dueAt: number }) => Buffer.from(`shoutfetti/send/v1/${m.ws}/${m.id}/${m.dueAt}`);
function key(shared: Buffer, epk: Buffer, to: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([epk, to]), 'shoutfetti/send/v1', 32));
}

/** Sealed to the public key: whoever calls this (a workspace, the control plane) cannot open the result. */
export function seal(publicKey: Buffer, m: { ws: number; dueAt: number; id?: string }, payload: unknown): Envelope {
  const id = m.id ?? randomBytes(12).toString('hex');
  const eph = generateKeyPairSync('x25519');
  const epk = eph.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const k = key(diffieHellman({ privateKey: eph.privateKey, publicKey: pub(publicKey) }), epk, publicKey);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', k, nonce);
  cipher.setAAD(aad({ ws: m.ws, id, dueAt: m.dueAt }));
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  k.fill(0);
  return { v: 1, ws: m.ws, id, dueAt: m.dueAt, epk: epk.toString('base64'), nonce: nonce.toString('base64'), ct: ct.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

/** Only the send worker calls this. A wrong key, a changed envelope or a moved one (another workspace, another time) fails. */
export function openEnvelope(privateKey: Buffer, env: Envelope): unknown {
  const me = createPublicKey(priv(privateKey)).export({ type: 'spki', format: 'der' }).subarray(-32);
  const epk = Buffer.from(env.epk, 'base64');
  const k = key(diffieHellman({ privateKey: priv(privateKey), publicKey: pub(epk) }), epk, me);
  const d = createDecipheriv('aes-256-gcm', k, Buffer.from(env.nonce, 'base64'));
  d.setAAD(aad(env));
  d.setAuthTag(Buffer.from(env.tag, 'base64'));
  const text = Buffer.concat([d.update(Buffer.from(env.ct, 'base64')), d.final()]).toString('utf8');
  k.fill(0);
  return JSON.parse(text);
}

const ID = /^[a-f0-9]{24}$/;
const PUBLIC_NAME = /^[A-Za-z0-9_-]{8,40}\.(?:jpg|png|gif)$/;
/** A picture a network fetches is kept this long at most. */
export const PUBLIC_KEPT_MS = 3 * 24 * 3600_000;
type Stored = Envelope & { tries: number; lastError: string | null; nextAt?: number };
/** One workspace's queue folder. A workspace gets its own folder and no other; the send worker walks all of them. */
export class SendQueue {
  readonly dir: string;
  /** The workspace's own folder. The same as `dir`, except for a token line's queue, which lies inside it (sendline.ts). */
  readonly home: string;
  constructor(dir: string, home = dir) {
    this.dir = dir;
    this.home = home;
  }
  #file(id: string, ext = 'env') {
    if (!ID.test(id)) throw new Error('Bad queue id.');
    return join(this.dir, `${id}.${ext}`);
  }
  add(env: Envelope): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.#file(env.id);
    writeFileSync(`${file}.new`, JSON.stringify({ ...env, tries: 0, lastError: null }), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
  has(id: string): boolean {
    return existsSync(this.#file(id));
  }
  /** Times, counts and failure codes only: this is all an operator route may read. `dueAt` is when it is next looked at. */
  meta(): Meta[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith('.env')).flatMap((f) => {
      try {
        const e = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as Stored;
        return [{ ws: e.ws, id: e.id, dueAt: e.nextAt ?? e.dueAt, tries: e.tries, lastError: e.lastError }];
      } catch {
        return []; // taken back between the listing and the read
      }
    }).sort((a, b) => a.dueAt - b.dueAt);
  }
  /** For the send worker only: the sealed envelope (still sealed). */
  read(id: string): Stored | null {
    try {
      return JSON.parse(readFileSync(this.#file(id), 'utf8'));
    } catch {
      return null;
    }
  }
  #rewrite(id: string, change: (e: Stored) => Stored): void {
    const e = this.read(id);
    if (!e) return;
    const file = this.#file(id);
    writeFileSync(`${file}.new`, JSON.stringify(change(e)), { mode: 0o600 });
    // Taken back while this was being written: it must not come back.
    if (existsSync(file)) renameSync(`${file}.new`, file);
    else rmSync(`${file}.new`, { force: true });
  }
  fail(id: string, code: string): void {
    this.#rewrite(id, (e) => ({ ...e, tries: e.tries + 1, lastError: code }));
  }
  /** A post that goes out in steps (made ready, then published, then checked) is looked at again at this time. The sealed part is untouched. */
  again(id: string, nextAt: number): void {
    this.#rewrite(id, (e) => ({ ...e, nextAt, tries: 0, lastError: null }));
  }
  /** The customer's "remove from send queue", a send, an expiry and a crypto-shred all end here: the envelope is gone, with the worker's notes on it. */
  remove(id: string): void {
    rmSync(this.#file(id), { force: true });
    rmSync(this.workDir(id), { recursive: true, force: true });
  }

  // ---- One at a time: the worker says when it is working on an envelope, and a workspace never takes one back in the middle ----

  /**
   * True when this caller now holds the envelope. There is one send worker, so a claim it finds when it starts was left by a worker
   * that stopped in the middle, and `takeOver` takes it: the record of how far that post had got is still there, and is used.
   */
  claim(id: string, takeOver = false): boolean {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.#file(id, 'busy');
    try {
      closeSync(openSync(file, 'wx', 0o600));
      return true;
    } catch {
      return takeOver && existsSync(file);
    }
  }
  release(id: string): void {
    rmSync(this.#file(id, 'busy'), { force: true });
  }
  /** Whether the worker is in the middle of this envelope. A workspace never takes one back then, however long ago the claim was made. */
  busy(id: string): boolean {
    return existsSync(this.#file(id, 'busy'));
  }
  /**
   * The workspace takes an envelope back (the customer changed or cancelled the post). False when the worker is working on it right now:
   * nothing is changed then, and the caller says "try again in a moment". After a true answer the worker can never start on it.
   */
  takeBack(id: string): boolean {
    if (this.busy(id)) return false;
    const file = this.#file(id);
    const aside = `${file}.back`;
    try {
      renameSync(file, aside);
    } catch {
      return true; // already gone (sent, or removed)
    }
    // The worker claims first and reads second, so a claim made before the rename shows here, and one made after finds no envelope.
    if (this.busy(id)) {
      renameSync(aside, file);
      return false;
    }
    rmSync(aside, { force: true });
    rmSync(this.workDir(id), { recursive: true, force: true });
    return true;
  }
  /** Where the worker keeps its own record of how far an envelope has got. Encrypted with a key only the worker can work out. */
  workDir(id: string): string {
    return this.#file(id, 'work');
  }

  // ---- Answers: what happened, sealed to the workspace's own key, so only the unlocked workspace can read them ----

  answer(env: Envelope): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!ID.test(env.id) || !Number.isSafeInteger(env.dueAt)) throw new Error('Bad answer.');
    const file = join(this.dir, `${env.id}.${String(env.dueAt).padStart(8, '0')}.ret`);
    writeFileSync(`${file}.new`, JSON.stringify(env), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
  /** Every waiting answer, oldest first for each envelope. The caller deletes each one it has applied. */
  answers(): Array<{ file: string; env: Envelope }> {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((n) => /^[a-f0-9]{24}\.\d{8,}\.ret$/.test(n)).sort().flatMap((n) => {
      try {
        return [{ file: join(this.dir, n), env: JSON.parse(readFileSync(join(this.dir, n), 'utf8')) as Envelope }];
      } catch {
        return [];
      }
    });
  }

  // ---- Files: a post's pictures and videos, each encrypted with its own key (the key travels inside the envelope) ----

  mediaFile(name: string): string {
    if (!/^[a-f0-9]{24,64}$/.test(name)) throw new Error('Bad media name.');
    mkdirSync(join(this.dir, 'media'), { recursive: true, mode: 0o700 });
    return join(this.dir, 'media', `${name}.blob`);
  }
  mediaNames(): string[] {
    const dir = join(this.dir, 'media');
    return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.blob')).map((n) => n.slice(0, -5)) : [];
  }

  // ---- Pictures a network fetches itself (Instagram, Threads): public by nature, kept only until the post has gone out ----

  publicFile(name: string): string {
    if (!PUBLIC_NAME.test(name)) throw new Error('Bad picture name.');
    return join(this.dir, 'public', name);
  }
  publishPublic(name: string, data: Uint8Array, type: string): void {
    mkdirSync(join(this.dir, 'public'), { recursive: true, mode: 0o700 });
    const file = this.publicFile(name);
    writeFileSync(`${file}.type`, isShown(type) ? type : 'application/octet-stream', { mode: 0o600 });
    writeFileSync(`${file}.new`, data, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
  unpublish(name: string): void {
    const file = this.publicFile(name);
    rmSync(file, { force: true });
    rmSync(`${file}.type`, { force: true });
  }
  readPublic(name: string, maxAgeMs = PUBLIC_KEPT_MS): { data: Buffer; type: string } | null {
    if (!PUBLIC_NAME.test(name)) return null;
    try {
      const file = this.publicFile(name);
      if (Date.now() - statSync(file).mtimeMs > maxAgeMs) return null;
      return { data: readFileSync(file), type: readFileSync(`${file}.type`, 'utf8') };
    } catch {
      return null;
    }
  }
  sweepPublic(maxAgeMs = PUBLIC_KEPT_MS): void {
    const dir = join(this.dir, 'public');
    if (!existsSync(dir)) return;
    for (const n of readdirSync(dir)) {
      try {
        if (Date.now() - statSync(join(dir, n)).mtimeMs > maxAgeMs) rmSync(join(dir, n), { force: true });
      } catch { /* gone */ }
    }
  }
  receipt(r: Receipt): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.#file(r.id, 'receipt'), JSON.stringify(r), { mode: 0o600 });
  }
  /** The workspace reads what happened when it is next unlocked, then clears it. */
  takeReceipts(): Receipt[] {
    if (!existsSync(this.dir)) return [];
    const out: Receipt[] = [];
    for (const f of readdirSync(this.dir).filter((n) => n.endsWith('.receipt'))) {
      out.push(JSON.parse(readFileSync(join(this.dir, f), 'utf8')));
      rmSync(join(this.dir, f), { force: true });
    }
    return out;
  }
  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export const MAX_TRIES = 3;
/** A post whose time went by this long ago is not sent late; its envelope is deleted. */
export const EXPIRES_AFTER_MS = 25 * 60_000;

/**
 * Takes one opened envelope and works on it. Null: it is finished, well. A short code: it failed (tried again up to three times). `again`:
 * it is not finished (a post goes out in steps) and is looked at next at that time. The production binding is sendrun.ts, which runs the
 * same publishers a workspace uses.
 */
export type Deliver = (workspace: number, payload: unknown, about: { id: string; queue: SendQueue }) => Promise<string | null | { again: number } | { failed: string }>;

export interface WorkerOptions {
  clock?: () => number;
  /** Deletes an envelope whose time went by long ago without trying it. Off when the deliverer decides lateness itself, account by account. */
  expire?: boolean;
}

export class SendWorker {
  readonly #root: string;
  readonly #key: Buffer;
  readonly #deliver: Deliver;
  readonly #clock: () => number;
  readonly #expire: boolean;
  #first = true;
  constructor(root: string, privateKey: Buffer, deliver: Deliver, options: WorkerOptions | (() => number) = {}) {
    const o = typeof options === 'function' ? { clock: options } : options;
    this.#root = root;
    this.#key = privateKey;
    this.#deliver = deliver;
    this.#clock = o.clock ?? (() => Date.now());
    this.#expire = o.expire !== false;
  }

  /** One pass over every workspace's queue. Plaintext lives only in this call's locals. */
  async tick(): Promise<number> {
    const base = join(this.#root, 'sendqueue');
    mkdirSync(base, { recursive: true, mode: 0o700 });
    // Says the worker is alive, so a workspace can tell its customer when it is not. A time, nothing else.
    writeFileSync(join(base, BEAT_FILE), JSON.stringify({ at: this.#clock() }), { mode: 0o600 });
    let sent = 0;
    const takeOver = this.#first;
    this.#first = false;
    for (const name of readdirSync(base)) {
      if (!/^\d+$/.test(name)) continue;
      for (const queue of queuesOf(new SendQueue(join(base, name)))) {
        queue.sweepPublic();
        for (const m of queue.meta()) if (await this.#one(name, queue, m, takeOver)) sent++;
      }
    }
    return sent;
  }

  /** One envelope, if it is due. True when its post is out. */
  async #one(name: string, queue: SendQueue, m: Meta, takeOver: boolean): Promise<boolean> {
    const now = this.#clock();
    if (m.dueAt > now) return false;
    // Claimed before it is read: a workspace taking it back at this moment either sees the claim or has already removed it.
    if (!queue.claim(m.id, takeOver)) return false;
    try {
      const env = queue.read(m.id);
      if (!env) return false;
      if (env.ws !== Number(name)) { queue.remove(m.id); return false; }
      if (this.#expire && now - env.dueAt > EXPIRES_AFTER_MS) { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: false, code: 'expired' }); return false; }
      let result: Awaited<ReturnType<Deliver>>;
      try {
        result = await this.#deliver(env.ws, openEnvelope(this.#key, env), { id: env.id, queue });
      } catch (error) {
        result = (error as { code?: string }).code === 'ERR_OSSL_EVP_BAD_DECRYPT' || /unable to authenticate|bad decrypt/i.test(String((error as Error).message)) ? 'unreadable' : 'error';
        if (result === 'error') console.error(`SEND WORKER: workspace ${env.ws}: ${(error as Error).name}`);
      }
      if (result === null) { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: true, code: 'sent' }); return true; }
      if (typeof result === 'object' && 'again' in result) queue.again(m.id, result.again);
      else if (typeof result === 'object') { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: false, code: result.failed }); }
      else if (env.tries + 1 >= MAX_TRIES || result === 'unreadable') { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: false, code: result }); }
      else queue.fail(m.id, result);
      return false;
    } finally {
      queue.release(m.id);
    }
  }
}

/** The folder of a workspace's token line, inside its own: see sendline.ts. */
export const lineDir = (dir: string): string => join(dir, 'line');
/** The workspace left word that its owner switched posting off. Its own posts are out of the queue by then; its line holds still too. */
export const OFF_FILE = 'posting.off';
export const postingOff = (dir: string): boolean => existsSync(join(dir, OFF_FILE));
/** A workspace's queue, and the one its token line fills where there is one. */
export const queuesOf = (queue: SendQueue): SendQueue[] => {
  const dir = lineDir(queue.dir);
  return existsSync(dir) && !postingOff(queue.dir) ? [queue, new SendQueue(dir, queue.dir)] : [queue];
};

export const BEAT_FILE = 'worker.beat';
/** When the send worker last looked at the queues, or null if it never has. */
export function workerBeat(root: string): number | null {
  try {
    return Number(JSON.parse(readFileSync(join(root, 'sendqueue', BEAT_FILE), 'utf8')).at) || null;
  } catch {
    return null;
  }
}
