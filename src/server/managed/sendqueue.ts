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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
  if (existsSync(file)) return readFileSync(pubFile, 'utf8').trim();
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
/** One workspace's queue folder. A workspace gets its own folder and no other; the send worker walks all of them. */
export class SendQueue {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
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
  /** Times, counts and failure codes only: this is all an operator route may read. */
  meta(): Meta[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith('.env')).map((f) => {
      const e = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as Envelope & { tries: number; lastError: string | null };
      return { ws: e.ws, id: e.id, dueAt: e.dueAt, tries: e.tries, lastError: e.lastError };
    }).sort((a, b) => a.dueAt - b.dueAt);
  }
  /** For the send worker only: the sealed envelope (still sealed). */
  read(id: string): (Envelope & { tries: number; lastError: string | null }) | null {
    const file = this.#file(id);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }
  fail(id: string, code: string): void {
    const e = this.read(id);
    if (e) writeFileSync(this.#file(id), JSON.stringify({ ...e, tries: e.tries + 1, lastError: code }), { mode: 0o600 });
  }
  /** The customer's "remove from send queue", a send, an expiry and a crypto-shred all end here: the envelope is gone. */
  remove(id: string): void {
    rmSync(this.#file(id), { force: true });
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

/** Takes one decrypted payload and publishes it. Returns a short code on failure, null on success. The production binding is the direct publishers. */
export type Deliver = (workspace: number, payload: unknown) => Promise<string | null>;

export class SendWorker {
  readonly #root: string;
  readonly #key: Buffer;
  readonly #deliver: Deliver;
  readonly #clock: () => number;
  constructor(root: string, privateKey: Buffer, deliver: Deliver, clock: () => number = () => Date.now()) {
    this.#root = root;
    this.#key = privateKey;
    this.#deliver = deliver;
    this.#clock = clock;
  }

  /** One pass over every workspace's queue. Plaintext lives only in this call's locals. */
  async tick(): Promise<number> {
    const base = join(this.#root, 'sendqueue');
    if (!existsSync(base)) return 0;
    let sent = 0;
    for (const name of readdirSync(base)) {
      if (!/^\d+$/.test(name)) continue;
      const queue = new SendQueue(join(base, name));
      for (const m of queue.meta()) {
        const now = this.#clock();
        if (m.dueAt > now) continue;
        if (now - m.dueAt > EXPIRES_AFTER_MS) { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: false, code: 'expired' }); continue; }
        const env = queue.read(m.id);
        if (!env || env.ws !== Number(name)) { queue.remove(m.id); continue; }
        let code: string | null;
        try {
          code = await this.#deliver(env.ws, openEnvelope(this.#key, env));
        } catch (error) {
          code = (error as { code?: string }).code === 'ERR_OSSL_EVP_BAD_DECRYPT' ? 'unreadable' : 'error';
        }
        if (code === null) { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: true, code: 'sent' }); sent++; }
        else if (env.tries + 1 >= MAX_TRIES || code === 'unreadable') { queue.remove(m.id); queue.receipt({ id: m.id, ws: m.ws, at: now, ok: false, code }); }
        else queue.fail(m.id, code);
      }
    }
    return sent;
  }
}
