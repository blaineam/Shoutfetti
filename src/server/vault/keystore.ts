// The key hierarchy.
//
//   passphrase  --Argon2id-->  key  --unwraps-->  DEK (32 random bytes, made once)
//   recovery key ----HKDF---->  key  --unwraps-->  DEK
//   key file    ----HKDF---->  key  --unwraps-->  DEK
//   service key ----HKDF---->  key  --unwraps-->  DEK   (hosted, only where its owner chose "keeps working while locked")
//   DEK  --HKDF-->  database key | file key | secrets key
//
// Changing the passphrase re-wraps the DEK. Nothing else is touched, so it is instant however much data there is.
// keystore.json holds only the wrapped DEK and the settings needed to unwrap it. It is safe to leave next to the data: without
// the passphrase (or the recovery key, or the key file) it opens nothing.
import { argon2, createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, fsyncSync, closeSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const KEYSTORE_FILE = 'keystore.json';
export const MIN_PASSPHRASE = 12;

export interface Kdf { alg: 'argon2id'; m: number; t: number; p: number }
/** 128 MiB, 4 passes, 4 lanes: about a third of a second on a modern computer, and costly to try millions of guesses on. */
export const DEFAULT_KDF: Kdf = { alg: 'argon2id', m: 131072, t: 4, p: 4 };

export type SlotKind = 'passphrase' | 'recovery' | 'keyfile' | 'passkey' | 'service';
/** What a passkey is asked to sign into its PRF: the same for every passkey, so any enrolled one opens the vault. Not secret. */
export const PRF_SALT = createHash('sha256').update('shoutfetti/vault/prf/v1').digest();
export interface Slot {
  kind: SlotKind;
  /** Argon2 salt, for a passphrase. */
  salt?: string;
  /** The passkey's credential id, for a passkey slot. Not secret. */
  id?: string;
  kdf?: Kdf;
  nonce: string;
  /** The DEK, sealed. */
  wrapped: string;
  at: string;
}
export interface Keystore {
  v: 1;
  created: string;
  slots: Slot[];
  /** Lock again after this many idle minutes. 0 means never. Not secret. */
  autolockMinutes: number;
  /** When the next post or send is due (milliseconds), so a locked app can say that something is waiting. Not secret, and only a time. */
  nextDue: number | null;
}

export class WrongSecret extends Error {
  constructor() {
    super('That is not the right passphrase, recovery key or key file.');
  }
}

const normalize = (text: string) => text.normalize('NFKC');
const aadFor = (kind: SlotKind) => Buffer.from(`shoutfetti/slot/${kind}/v1`);

function derive(passphrase: string, salt: Buffer, kdf: Kdf): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(kdf.alg, { message: Buffer.from(normalize(passphrase)), nonce: salt, parallelism: kdf.p, tagLength: 32, memory: kdf.m, passes: kdf.t },
      (error, key) => (error ? reject(error) : resolve(key)));
  });
}

function wrap(kind: SlotKind, key: Buffer, dek: Buffer, extra: Partial<Slot>): Slot {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aadFor(kind));
  const sealed = Buffer.concat([cipher.update(dek), cipher.final(), cipher.getAuthTag()]);
  return { kind, nonce: nonce.toString('base64'), wrapped: sealed.toString('base64'), at: new Date().toISOString(), ...extra };
}

function unwrap(slot: Slot, key: Buffer): Buffer {
  const sealed = Buffer.from(slot.wrapped, 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(slot.nonce, 'base64'));
    decipher.setAAD(aadFor(slot.kind));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  } catch {
    throw new WrongSecret();
  }
}

export async function passphraseSlot(passphrase: string, dek: Buffer, kdf: Kdf): Promise<Slot> {
  const salt = randomBytes(16);
  return wrap('passphrase', await derive(passphrase, salt, kdf), dek, { salt: salt.toString('base64'), kdf });
}

const highEntropy = (secret: Buffer, kind: SlotKind) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `shoutfetti/${kind}/v1`, 32));
export const recoverySlot = (recovery: Buffer, dek: Buffer): Slot => wrap('recovery', highEntropy(recovery, 'recovery'), dek, {});
export const passkeySlot = (id: string, prf: Buffer, dek: Buffer): Slot => wrap('passkey', highEntropy(prf, 'passkey'), dek, { id });
export const keyfileSlot = (file: Buffer, dek: Buffer): Slot => wrap('keyfile', highEntropy(createHash('sha256').update(file).digest(), 'keyfile'), dek, {});
export const serviceSlot = (key: Buffer, dek: Buffer): Slot => wrap('service', highEntropy(key, 'service'), dek, {});

// ---- Recovery keys are shown as 13 groups of 4 letters and digits (Crockford base32, no I, L, O or U), 256 bits. ----
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function formatRecoveryKey(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let text = '';
  for (let i = 0; i < bits.length; i += 5) text += ALPHABET[Number.parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return text.match(/.{1,4}/g)!.join('-');
}
export function parseRecoveryKey(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{52}$/.test(clean)) throw new WrongSecret();
  let bits = '';
  for (const ch of clean) bits += ALPHABET.indexOf(ch).toString(2).padStart(5, '0');
  const out = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}
export const newRecoveryKey = () => randomBytes(32);

export type Secret = { passphrase: string } | { recovery: string } | { keyfile: Buffer } | { prf: Buffer; credentialId: string } | { service: Buffer };

/** The DEK, if the secret opens any slot. Slots are tried in turn, and the passphrase's cost is only paid for a passphrase. */
export async function openKeystore(store: Keystore, secret: Secret): Promise<Buffer> {
  if ('passphrase' in secret) {
    for (const slot of store.slots.filter((s) => s.kind === 'passphrase')) {
      try {
        return unwrap(slot, await derive(secret.passphrase, Buffer.from(slot.salt!, 'base64'), slot.kdf!));
      } catch (error) {
        if (!(error instanceof WrongSecret)) throw error;
      }
    }
  } else if ('prf' in secret) {
    const key = highEntropy(secret.prf, 'passkey');
    for (const slot of store.slots.filter((x) => x.kind === 'passkey' && x.id === secret.credentialId)) {
      try { return unwrap(slot, key); } catch { /* next */ }
    }
  } else if ('service' in secret) {
    const key = highEntropy(secret.service, 'service');
    for (const slot of store.slots.filter((s) => s.kind === 'service')) {
      try { return unwrap(slot, key); } catch { /* next */ }
    }
  } else if ('recovery' in secret) {
    const key = highEntropy(parseRecoveryKey(secret.recovery), 'recovery');
    for (const slot of store.slots.filter((s) => s.kind === 'recovery')) {
      try { return unwrap(slot, key); } catch { /* next */ }
    }
  } else {
    const key = highEntropy(createHash('sha256').update(secret.keyfile).digest(), 'keyfile');
    for (const slot of store.slots.filter((s) => s.kind === 'keyfile')) {
      try { return unwrap(slot, key); } catch { /* next */ }
    }
  }
  throw new WrongSecret();
}

export const newDek = () => randomBytes(32);
export const subkey = (dek: Buffer, purpose: 'database' | 'files' | 'secrets'): Buffer =>
  Buffer.from(hkdfSync('sha256', dek, Buffer.alloc(0), `shoutfetti/${purpose}/v1`, 32));

export function readKeystore(dataDir: string, file = KEYSTORE_FILE): Keystore | null {
  const path = join(dataDir, file);
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Keystore;
  if (parsed.v !== 1 || !Array.isArray(parsed.slots)) throw new Error('keystore.json is not one this version understands.');
  return parsed;
}

/** Written to a temporary name, flushed to disk and renamed, so a power cut leaves either the old keystore or the new one. */
export function writeKeystore(dataDir: string, store: Keystore, file = KEYSTORE_FILE): void {
  const path = join(dataDir, file);
  const part = `${path}.part`;
  const fd = openSync(part, 'w', 0o600);
  try {
    writeSync(fd, `${JSON.stringify(store, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(part, path);
}

export function checkPassphrase(passphrase: string): string | null {
  if (normalize(passphrase).length < MIN_PASSPHRASE) return 'short';
  if (/^(.)\1+$/.test(passphrase)) return 'weak';
  return null;
}
