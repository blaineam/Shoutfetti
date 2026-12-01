// Links that carry an email address without showing it. The key is in the database, so every
// backup has it and old unsubscribe links keep working after a restore or a move.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DB } from '../db.ts';
import { read, write } from './settings.ts';

export interface LinkToken {
  purpose: 'unsubscribe' | 'confirm';
  address: string;
  at: number;
}

function key(db: DB): Buffer {
  let hex = read<string>(db, 'linkKey', '');
  if (!hex) {
    hex = randomBytes(32).toString('hex');
    write(db, 'linkKey', hex);
  }
  return Buffer.from(hex, 'hex');
}

export function makeToken(db: DB, token: LinkToken): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(db), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify([token.purpose, token.address, token.at])), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function openToken(db: DB, text: string, purpose: LinkToken['purpose']): LinkToken | null {
  if (!/^[A-Za-z0-9_-]{40,600}$/.test(text)) return null;
  const data = Buffer.from(text, 'base64url');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(db), data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    const [found, address, at] = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
    return found === purpose ? { purpose, address, at } : null;
  } catch {
    return null;
  }
}
