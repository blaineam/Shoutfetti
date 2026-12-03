// Short links on this business's own address: https://your-address/l/abc123 goes to a long link.
// Carriers filter links from public shorteners that many senders share, so these use the business's own address.
// They are made by a signed-in person (or a token that may edit), and anyone may follow one.
import { randomInt } from 'node:crypto';
import { msg } from '../shared/i18n/core.ts';
import { audit, type DB, now } from './db.ts';
import { UserError } from './normalize.ts';
import { read, write } from './texting/settings.ts';

export interface ShortLink {
  code: string;
  url: string;
  label: string;
  clicks: number;
  lastClick: string;
  createdAt: string;
  /** The whole short address, when this app knows its public address. */
  short: string;
}

/** No letters that look alike. */
export const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
export const MAX_LINKS = 5000;
const MAX_URL = 2000;

/** Where short links live: the public address, set when the app starts. */
export const originOf = (db: DB): string => read(db, 'publicOrigin', '');
export const rememberOrigin = (db: DB, origin: string): void => {
  if (originOf(db) !== origin) write(db, 'publicOrigin', origin);
};

const shortOf = (db: DB, code: string) => (originOf(db) ? `${originOf(db)}/l/${code}` : '');

const fromRow = (db: DB, r: Record<string, any>): ShortLink => ({
  code: String(r.code), url: String(r.url), label: String(r.label), clicks: Number(r.clicks), lastClick: String(r.last_click),
  createdAt: String(r.created_at), short: shortOf(db, String(r.code)),
});

export const listLinks = (db: DB): ShortLink[] =>
  db.prepare('SELECT * FROM short_links ORDER BY created_at DESC, code LIMIT 1000').all().map((r) => fromRow(db, r));

/** The address to follow, or a message saying why it cannot be shortened. Only web addresses, with nothing secret in them. */
export function cleanUrl(input: unknown, origin: string): string {
  const text = String(input ?? '').trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UserError(msg('That is not a web address. It starts with https://'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UserError(msg('Only web addresses can be shortened.'));
  if (url.username || url.password) throw new UserError(msg('A link with a user name or password in it cannot be shortened.'));
  if (text.length > MAX_URL) throw new UserError(msg('That link is too long.'));
  // A short link to a short link, or to this very address, could only loop or hide where it goes.
  if (origin && url.origin === new URL(origin).origin && url.pathname.startsWith('/l/')) throw new UserError(msg('That is already a short link.'));
  return url.toString();
}

export function createLink(db: DB, input: unknown, label: unknown, actor: string): ShortLink {
  if (!originOf(db)) throw new UserError(msg('Short links need the public address. Run npm run setup, or set SHOUTFETTI_ORIGIN.'), 409);
  const url = cleanUrl(input, originOf(db));
  const existing = db.prepare('SELECT * FROM short_links WHERE url = ?').get(url);
  if (existing) return fromRow(db, existing);
  if (Number(db.prepare('SELECT count(*) AS n FROM short_links').get()!.n) >= MAX_LINKS) throw new UserError(msg('There are too many short links. Delete some you no longer use.'), 409);
  let code = '';
  for (let tries = 0; tries < 20; tries++) {
    const next = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (!db.prepare('SELECT 1 FROM short_links WHERE code = ?').get(next)) {
      code = next;
      break;
    }
  }
  if (!code) throw new UserError(msg('A short link could not be made. Try again.'), 500);
  db.prepare('INSERT INTO short_links (code, url, label, created_at) VALUES (?, ?, ?, ?)').run(code, url, String(label ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80), now());
  audit(db, actor, 'link.create', code);
  return fromRow(db, db.prepare('SELECT * FROM short_links WHERE code = ?').get(code)!);
}

export function deleteLink(db: DB, code: string, actor: string): void {
  if (!db.prepare('DELETE FROM short_links WHERE code = ?').run(code).changes) throw new UserError(msg('That short link no longer exists.'), 404);
  audit(db, actor, 'link.delete', code);
}

/** Following one. Returns where it goes, or null. */
export function follow(db: DB, code: string): string | null {
  const row = db.prepare('SELECT url FROM short_links WHERE code = ?').get(code);
  if (!row) return null;
  db.prepare('UPDATE short_links SET clicks = clicks + 1, last_click = ? WHERE code = ?').run(now(), code);
  return String(row.url);
}

/** Clicks counted at the Cloudflare Worker while this computer was off. */
export function addClicks(db: DB, counts: Record<string, number>): void {
  for (const [code, n] of Object.entries(counts)) {
    if (Number.isInteger(n) && n > 0) db.prepare('UPDATE short_links SET clicks = clicks + ?, last_click = ? WHERE code = ?').run(n, now(), code);
  }
}

const WEB_ADDRESS = /https?:\/\/[^\s<>"'\u0000-\u001f]+/gi;
const TRAILING = /[.,;:!?)\]}'"]+$/;

/**
 * Replaces long web addresses in some words with short ones. A link already short enough, or already one of these, is left alone,
 * and a link that cannot be shortened (not a valid address) is left as it is. Returns what changed so it can be shown.
 */
export function shortenText(db: DB, text: string): { text: string; changed: Array<{ from: string; to: string }>; saved: number } {
  const origin = originOf(db);
  if (!origin) return { text, changed: [], saved: 0 };
  const changed: Array<{ from: string; to: string }> = [];
  const out = text.replace(WEB_ADDRESS, (found) => {
    const trailing = TRAILING.exec(found)?.[0] ?? '';
    const address = trailing ? found.slice(0, -trailing.length) : found;
    if (address.startsWith(`${origin}/l/`)) return found;
    // Only worth doing when it saves something real.
    if (address.length < origin.length + 3 + CODE_LENGTH + 8) return found;
    try {
      const link = createLink(db, address, '', 'shorten');
      changed.push({ from: address, to: link.short });
      return `${link.short}${trailing}`;
    } catch {
      return found;
    }
  });
  return { text: out, changed, saved: text.length - out.length };
}
