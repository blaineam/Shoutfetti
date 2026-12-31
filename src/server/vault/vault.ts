// The vault: what state the data is in, and the operations that change it. It never writes a key to disk. The DEK exists in memory
// only while the app is unlocked.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import { DB_FILE } from '../db.ts';
import { UserError } from '../normalize.ts';
import {
  checkPassphrase, DEFAULT_KDF, formatRecoveryKey, type Kdf, type Keystore, keyfileSlot, KEYSTORE_FILE, MIN_PASSPHRASE, newDek, newRecoveryKey,
  openKeystore, passkeySlot, passphraseSlot, readKeystore, recoverySlot, type Secret, serviceSlot, subkey, WrongSecret, writeKeystore,
} from './keystore.ts';
import { setFileKey } from './storage.ts';

/** Written while data is being moved into the vault and removed when that is finished. Its presence means the work was interrupted. */
export const JOURNAL_FILE = 'encrypt.journal';
export const PENDING_KEYSTORE = 'keystore.pending';

export type Mode =
  /** Nothing exists yet: the first screen asks for a passphrase. */
  | 'fresh'
  /** An install from before encryption: it runs as it did, with a banner and a way to protect it. */
  | 'unprotected'
  /** Protected. Locked until the passphrase is given. */
  | 'encrypted'
  /** Moving data into the vault was stopped part way. The passphrase finishes it. */
  | 'interrupted';

export function detectMode(dataDir: string): Mode {
  if (existsSync(join(dataDir, JOURNAL_FILE))) return 'interrupted';
  if (existsSync(join(dataDir, KEYSTORE_FILE))) return 'encrypted';
  if (existsSync(join(dataDir, DB_FILE))) return 'unprotected';
  return 'fresh';
}

export interface Keys { database: Buffer; files: Buffer; secrets: Buffer }

export class Vault {
  readonly dataDir: string;
  readonly kdf: Kdf;
  #dek: Buffer | null = null;
  #failures = 0;
  #blockedUntil = 0;
  #clock: () => number;

  constructor(dataDir: string, { kdf = DEFAULT_KDF, clock = () => Date.now() }: { kdf?: Kdf; clock?: () => number } = {}) {
    this.dataDir = dataDir;
    this.kdf = kdf;
    this.#clock = clock;
  }

  get mode(): Mode {
    return detectMode(this.dataDir);
  }
  get unlocked(): boolean {
    return this.#dek !== null;
  }
  store(file = KEYSTORE_FILE): Keystore | null {
    return readKeystore(this.dataDir, file);
  }
  keys(): Keys {
    if (!this.#dek) throw new UserError(msg('Shoutfetti is locked. Unlock it first.'), 423);
    return { database: subkey(this.#dek, 'database'), files: subkey(this.#dek, 'files'), secrets: subkey(this.#dek, 'secrets') };
  }

  /** Wrong tries slow down: after three, each one has to wait twice as long as the one before, up to a minute. */
  #throttle(): void {
    const wait = this.#blockedUntil - this.#clock();
    if (wait > 0) throw new UserError(msg('Too many wrong tries. Wait {seconds} seconds.', { seconds: Math.ceil(wait / 1000) }), 429);
  }
  #failed(): void {
    this.#failures++;
    if (this.#failures >= 3) this.#blockedUntil = this.#clock() + Math.min(60_000, 1000 * 2 ** (this.#failures - 3));
  }

  async #open(secret: Secret, file: string): Promise<Buffer> {
    this.#throttle();
    const store = this.store(file);
    if (!store) throw new UserError(msg('Nothing here is encrypted.'));
    try {
      const dek = await openKeystore(store, secret);
      this.#failures = 0;
      return dek;
    } catch (error) {
      if (error instanceof WrongSecret) {
        this.#failed();
        throw new UserError(msg('That is not the right passphrase, recovery key or key file.'), 403);
      }
      throw error;
    }
  }

  async unlock(secret: Secret, file = KEYSTORE_FILE): Promise<Keys> {
    const dek = await this.#open(secret, file);
    this.#dek?.fill(0);
    this.#dek = dek;
    const keys = this.keys();
    setFileKey(keys.files);
    return keys;
  }

  /** Forgets every key. The caller closes the database first. */
  lock(): void {
    this.#dek?.fill(0);
    this.#dek = null;
    setFileKey(null);
  }

  /** A new DEK, wrapped by the passphrase and by a new recovery key. Nothing is written: the caller does that when the data is ready. */
  async create(passphrase: string): Promise<{ store: Keystore; recoveryKey: string }> {
    this.#checkNew(passphrase);
    const dek = newDek();
    const recovery = newRecoveryKey();
    const store: Keystore = {
      v: 1, created: new Date(this.#clock()).toISOString(), autolockMinutes: 0, nextDue: null,
      slots: [await passphraseSlot(passphrase, dek, this.kdf), recoverySlot(recovery, dek)],
    };
    this.#dek?.fill(0);
    this.#dek = dek;
    return { store, recoveryKey: formatRecoveryKey(recovery) };
  }

  #checkNew(passphrase: string): void {
    const problem = checkPassphrase(passphrase);
    if (problem === 'short') throw new UserError(msg('Use at least {count} characters. A few ordinary words in a row is a good passphrase.', { count: MIN_PASSPHRASE }));
    if (problem) throw new UserError(msg('That passphrase is too easy to guess.'));
  }

  /** Makes the passphrase a different one. Only the wrapped key changes, so it is instant however much data there is. */
  async changePassphrase(current: string, next: string): Promise<void> {
    this.#checkNew(next);
    const store = this.store();
    if (!store) throw new UserError(msg('Nothing here is encrypted.'));
    const dek = await this.#open({ passphrase: current }, KEYSTORE_FILE);
    const slot = await passphraseSlot(next, dek, this.kdf);
    writeKeystore(this.dataDir, { ...store, slots: [...store.slots.filter((s) => s.kind !== 'passphrase'), slot] });
    dek.fill(0);
  }

  /** Replaces the recovery key. The old one stops working. Needs the passphrase, so a signed-in session alone cannot do it. */
  async newRecovery(passphrase: string): Promise<string> {
    const store = this.store();
    if (!store) throw new UserError(msg('Nothing here is encrypted.'));
    const dek = await this.#open({ passphrase }, KEYSTORE_FILE);
    const recovery = newRecoveryKey();
    writeKeystore(this.dataDir, { ...store, slots: [...store.slots.filter((s) => s.kind !== 'recovery'), recoverySlot(recovery, dek)] });
    dek.fill(0);
    return formatRecoveryKey(recovery);
  }

  /** A key file: a second way to unlock. Returns the file's bytes, which are shown once and are never kept here. */
  async addKeyfile(passphrase: string): Promise<Buffer> {
    const store = this.store();
    if (!store) throw new UserError(msg('Nothing here is encrypted.'));
    const dek = await this.#open({ passphrase }, KEYSTORE_FILE);
    const file = newRecoveryKey();
    writeKeystore(this.dataDir, { ...store, slots: [...store.slots.filter((s) => s.kind !== 'keyfile'), keyfileSlot(file, dek)] });
    dek.fill(0);
    return file;
  }

  async removeKeyfile(passphrase: string): Promise<void> {
    const store = this.store();
    if (!store) return;
    (await this.#open({ passphrase }, KEYSTORE_FILE)).fill(0);
    writeKeystore(this.dataDir, { ...store, slots: store.slots.filter((s) => s.kind !== 'keyfile') });
  }

  /** Whether this secret opens the vault. Changes nothing, and wrong tries slow down as they do when unlocking. */
  async check(secret: Secret): Promise<void> {
    (await this.#open(secret, KEYSTORE_FILE)).fill(0);
  }

  /** Lets a key the hosted service holds open this vault, so work carries on while its owner is away. Only the owner's own secret can add it. */
  async addService(secret: Secret, key: Buffer): Promise<void> {
    if (key.length !== 32) throw new Error('The service key must be 32 bytes.');
    const store = this.store();
    if (!store) throw new UserError(msg('Nothing here is encrypted.'));
    const dek = await this.#open(secret, KEYSTORE_FILE);
    writeKeystore(this.dataDir, { ...store, slots: [...store.slots.filter((s) => s.kind !== 'service'), serviceSlot(key, dek)] });
    dek.fill(0);
  }

  removeService(): void {
    const store = this.store();
    if (!store?.slots.some((s) => s.kind === 'service')) return;
    writeKeystore(this.dataDir, { ...store, slots: store.slots.filter((s) => s.kind !== 'service') });
  }

  /** The two settings that are kept beside the keys because a locked app has to know them. Neither is secret. */
  update(change: Partial<Pick<Keystore, 'autolockMinutes' | 'nextDue'>>): void {
    const store = this.store();
    if (!store) return;
    const next = { ...store, ...change };
    if (next.autolockMinutes === store.autolockMinutes && next.nextDue === store.nextDue) return;
    writeKeystore(this.dataDir, next);
  }

  /** Lets this passkey open the vault. Needs the vault open, so a signed-in session on a running app is enough. */
  addPasskey(id: string, prf: Buffer): void {
    const store = this.store();
    if (!store || !this.#dek) throw new UserError(msg('Shoutfetti is locked. Unlock it first.'), 423);
    writeKeystore(this.dataDir, { ...store, slots: [...store.slots.filter((s) => !(s.kind === 'passkey' && s.id === id)), passkeySlot(id, prf, this.#dek)] });
  }

  removePasskey(id: string): void {
    const store = this.store();
    if (!store || !store.slots.some((s) => s.kind === 'passkey' && s.id === id)) return;
    writeKeystore(this.dataDir, { ...store, slots: store.slots.filter((s) => !(s.kind === 'passkey' && s.id === id)) });
  }

  passkeyIds(): string[] {
    return (this.store()?.slots ?? []).filter((s) => s.kind === 'passkey').map((s) => s.id!);
  }

  hasKeyfile(): boolean {
    return !!this.store()?.slots.some((s) => s.kind === 'keyfile');
  }

  /** The folders and files that should never hold anything readable once the vault is on, for the tests and for `doctor`. */
  leftovers(): string[] {
    const known = new Set(['secrets.key', 'backup.key', 'edge.key']);
    return existsSync(this.dataDir) ? readdirSync(this.dataDir).filter((n) => known.has(n)) : [];
  }
}
