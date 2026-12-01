// Pictures Twilio fetches when sending. Twilio requires file names of 20 characters or fewer.
import { createHash, randomBytes } from 'node:crypto';
import type { DB } from '../db.ts';

const LIFETIME_MS = 3 * 24 * 3600 * 1000;

export function publish(db: DB, data: Buffer, type: string, at: number): string {
  db.prepare('DELETE FROM public_media WHERE expires_at < ?').run(at);
  const sha = createHash('sha256').update(data).digest('hex');
  // The same flyer for many people is stored once.
  const same = db.prepare('SELECT token FROM public_media WHERE sha = ? AND expires_at > ?').get(sha, at + LIFETIME_MS / 2);
  if (same) return same.token as string;
  const token = randomBytes(12).toString('base64url');
  db.prepare('INSERT INTO public_media (token, type, data, sha, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(token, type, data, sha, at + LIFETIME_MS);
  return token;
}

const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' };

export function publicName(db: DB, token: string): string | null {
  const row = db.prepare('SELECT type FROM public_media WHERE token = ?').get(token);
  return row ? `${token}.${EXTENSION[row.type as string] ?? 'jpg'}` : null;
}

export function fetchPublic(db: DB, name: string, at: number): { data: Uint8Array; type: string } | null {
  const token = name.replace(/\.(jpg|png|gif)$/, '');
  const row = db.prepare('SELECT type, data FROM public_media WHERE token = ? AND expires_at > ?').get(token, at);
  return row ? { data: row.data as Uint8Array, type: row.type as string } : null;
}
