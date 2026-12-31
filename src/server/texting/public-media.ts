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

/** The only kinds ever handed out: pictures and videos a browser shows and never runs. */
const SHOWN = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm']);
export const isShown = (type: unknown): type is string => typeof type === 'string' && SHOWN.has(type);
/** Sent with every file anyone can fetch: even if one were opened as a page, it could load nothing, run nothing and act as nobody. */
export const FILE_POLICY = "default-src 'none'; sandbox; frame-ancestors 'none'";

const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' };

export function publicName(db: DB, token: string): string | null {
  const row = db.prepare('SELECT type FROM public_media WHERE token = ?').get(token);
  return row ? `${token}.${EXTENSION[row.type as string] ?? 'jpg'}` : null;
}

export function fetchPublic(db: DB, name: string, at: number): { data: Uint8Array; type: string } | null {
  const token = name.replace(/\.(jpg|png|gif)$/, '');
  const row = db.prepare('SELECT type, data FROM public_media WHERE token = ? AND expires_at > ?').get(token, at);
  return row && isShown(row.type) ? { data: row.data as Uint8Array, type: row.type } : null;
}

/**
 * The address a network fetches a published file from. On the hosted service's own address a network has no sign-in, so the control plane
 * cannot tell whose file it is: the address names the workspace (`/m/<id>.<name>`), and the control plane forwards that one public path,
 * and nothing else, to that workspace without a session. On a workspace's own hostname, and when self-hosted, the address is unchanged.
 */
export function publicMediaUrl(config: { publicOrigin: string; origin: string; workspaceId?: number }, name: string): string {
  const shared = config.workspaceId !== undefined && config.publicOrigin === config.origin;
  return `${config.publicOrigin}/m/${shared ? `${config.workspaceId}.` : ''}${name}`;
}

/** The public-picture path on the service's own address: workspace id, then the file name. Nothing else is let through anonymously. */
export const SHARED_MEDIA_PATH = /^\/m\/(\d{1,9})\.([A-Za-z0-9_-]{8,40}\.(?:jpg|png|gif))$/;
