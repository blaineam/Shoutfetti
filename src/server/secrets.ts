// Provider credentials are encrypted with a key kept in a file beside the database, not inside it.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

export class SecretBox {
  #key: Buffer;

  constructor(key: Buffer) {
    this.#key = key;
  }

  static fromDataDir(dataDir: string): SecretBox {
    const path = join(dataDir, 'secrets.key');
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; // another process made it first: use that one
    }
    return new SecretBox(Buffer.from(readFileSync(path, 'utf8').trim(), 'hex'));
  }

  /** The key lives inside the encrypted database (vault_secrets), never in a file beside it. */
  static fromDb(db: DB): SecretBox {
    const row = db.prepare("SELECT value FROM vault_secrets WHERE name = 'secrets.key'").get();
    if (row) return new SecretBox(Buffer.from(String(row.value), 'hex'));
    const key = randomBytes(32);
    db.prepare("INSERT INTO vault_secrets (name, value) VALUES ('secrets.key', ?)").run(key.toString('hex'));
    return new SecretBox(key);
  }

  /** For a move to another computer, which carries the key with the data. */
  keyHex(): string {
    return this.#key.toString('hex');
  }

  /** Uses another key from now on, after a move brings in logins sealed with it. */
  replaceKey(key: Buffer): void {
    this.#key = key;
  }

  /** The plain text if this key sealed it (the tag proves it), or null. Never throws. */
  tryOpen(sealed: string): string | null {
    if (sealed.length < 40 || !/^[A-Za-z0-9+/]+=*$/.test(sealed)) return null;
    const data = Buffer.from(sealed, 'base64');
    if (data.length < 29) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  seal(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  open(sealed: string): string {
    const data = Buffer.from(sealed, 'base64');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      throw new UserError(msg('The saved Twilio sign-in cannot be read on this computer. Enter it again.'));
    }
  }
}
