// Live chat: websites, conversations, messages, who is blocked, and whether the owner is there.
// A visitor talks through the widget (chat/routes.ts); the owner replies in the Chat screen. Nothing here sends
// email or texts, and a visitor's email address never becomes a contact without the usual confirmed opt-in.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type Hours, NO_HOURS, withinHours } from '../../shared/chat.ts';
import { msg } from '../../shared/i18n/core.ts';
import { createContact } from '../contacts.ts';
import { audit, type DB, now } from '../db.ts';
import { UserError } from '../normalize.ts';

export const LIMITS = {
  message: 2000, name: 80, email: 200, page: 300, siteName: 80, origins: 20, origin: 200, conversationMessages: 300,
  openPerSite: 5000, newPerHour: 5, newPerSitePerDay: 200, firstMessageLinks: 2, blockWords: 200,
} as const;
/** The owner counts as there while a Shoutfetti window has been open this recently, and they have not marked themselves away. */
export const PRESENCE_MS = 2 * 60 * 1000;
export const MAX_RETAIN_DAYS = 3650;

export interface ChatSite {
  id: number; name: string; key: string; origins: string[]; enabled: boolean; retainDays: number; createdAt: string;
  /** How the widget looks on this website: a #rrggbb color for the button, and what it says first while the owner is here. Either may be empty. */
  color: string; greeting: string;
}
export interface ChatMessage { id: number; sender: 'visitor' | 'owner'; body: string; at: number }
export interface ChatSummary {
  id: number; siteId: number; siteName: string; kind: 'chat' | 'message'; name: string; email: string; contactId: number | null;
  page: string; language: string; status: 'open' | 'closed'; unread: number; createdAt: number; lastAt: number; lastText: string;
}

// ---- Waking up whoever is waiting for news (long polling) -------------------------------------

class Bus {
  version = 0;
  readonly waiting = new Set<() => void>();
}
const buses = new WeakMap<DB, Bus>();
const bus = (db: DB): Bus => {
  let found = buses.get(db);
  if (!found) buses.set(db, (found = new Bus()));
  return found;
};
export const changeVersion = (db: DB): number => bus(db).version;
/** Something changed: wake everyone waiting. */
export function announce(db: DB): void {
  const b = bus(db);
  b.version++;
  for (const wake of [...b.waiting]) wake();
}
/** Resolves when something changes after `since`, or after `ms`, whichever is first. */
export function waitForChange(db: DB, since: number, ms: number): Promise<number> {
  const b = bus(db);
  if (b.version !== since || ms <= 0) return Promise.resolve(b.version);
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      b.waiting.delete(finish);
      done(b.version);
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    b.waiting.add(finish);
  });
}

// ---- Settings, and whether the owner is there --------------------------------------------------

const setting = (db: DB, key: string, fallback = ''): string =>
  String(db.prepare('SELECT value FROM chat_settings WHERE key = ?').get(key)?.value ?? fallback);
const putSetting = (db: DB, key: string, value: string): void => {
  db.prepare('INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
};

const lastSeen = new WeakMap<DB, number>();
/** A signed-in Shoutfetti window is open. Called by the screens' regular check. */
export const ownerSeen = (db: DB, at = Date.now()): void => void lastSeen.set(db, at);
export const isAway = (db: DB): boolean => setting(db, 'away') === '1';
export function getHours(db: DB): Hours {
  try {
    return { ...NO_HOURS, ...(JSON.parse(setting(db, 'hours') || '{}') as Partial<Hours>) };
  } catch {
    return NO_HOURS;
  }
}
export function setHours(db: DB, input: Record<string, unknown>, actor: string): Hours {
  const time = (v: unknown) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? ''));
    if (!m) throw new UserError(msg('Give the time as hours and minutes, such as 09:00.'));
    return `${m[1]}:${m[2]}`;
  };
  const zone = String(input.zone ?? '');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    throw new UserError(msg('That time zone is not known.'));
  }
  const days = [...new Set((Array.isArray(input.days) ? input.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (input.enabled === true && days.length === 0) throw new UserError(msg('Choose at least one day.'));
  const hours: Hours = { enabled: input.enabled === true, days, from: time(input.from), to: time(input.to), zone };
  putSetting(db, 'hours', JSON.stringify(hours));
  audit(db, actor, 'chat.hours', hours.enabled ? `${hours.from}-${hours.to}` : 'off');
  announce(db);
  return hours;
}
export const inHours = (db: DB, at = Date.now()): boolean => withinHours(getHours(db), at);
export function isOnline(db: DB, at = Date.now()): boolean {
  return !isAway(db) && inHours(db, at) && at - (lastSeen.get(db) ?? 0) < PRESENCE_MS;
}
export function setAway(db: DB, away: boolean, actor: string): void {
  putSetting(db, 'away', away ? '1' : '0');
  audit(db, actor, away ? 'chat.away' : 'chat.back');
  announce(db);
}

/** A visitor is only ever remembered as a hash that cannot be turned back into an address, and means nothing without this install's salt. */
export function hashVisitor(db: DB, ip: string): string {
  let salt = setting(db, 'salt');
  if (!salt) putSetting(db, 'salt', (salt = randomBytes(16).toString('hex')));
  return createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 32);
}

// ---- Websites ---------------------------------------------------------------------------------

/** One address a page may be on: https://example.com, or https://*.example.com for every subdomain. http only for localhost. */
export function cleanOrigin(input: unknown): string {
  const text = String(input ?? '').trim().toLowerCase().replace(/\/+$/, '');
  const wild = text.replace('//*.', '//wildcard.');
  let url: URL;
  try {
    url = new URL(wild);
  } catch {
    throw new UserError(msg('"{origin}" is not a website address. Use the form https://example.com', { origin: String(input ?? '').slice(0, 80) }));
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new UserError(msg('"{origin}" is not a website address. Use the form https://example.com', { origin: String(input ?? '').slice(0, 80) }));
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || text.length > LIMITS.origin || text.includes('..')) {
    throw new UserError(msg('Give only the website address, without a path. For example https://example.com'));
  }
  if (text.includes('*') && !/^https?:\/\/\*\.[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(text)) {
    throw new UserError(msg('A star can only stand for the start of the name, as in https://*.example.com'));
  }
  return text;
}

export { originAllowed } from '../../shared/chat.ts';

const lookOf = (db: DB, id: number): { color: string; greeting: string } => {
  try {
    const v = JSON.parse(setting(db, `look:${id}`) || '{}') as { color?: string; greeting?: string };
    return { color: v.color ?? '', greeting: v.greeting ?? '' };
  } catch {
    return { color: '', greeting: '' };
  }
};
const siteFrom = (db: DB, r: Record<string, any>): ChatSite => ({
  ...lookOf(db, Number(r.id)),
  id: Number(r.id), name: String(r.name), key: String(r.key), origins: JSON.parse(String(r.origins)) as string[],
  enabled: Boolean(r.enabled), retainDays: Number(r.retain_days), createdAt: String(r.created_at),
});
export const listSites = (db: DB): ChatSite[] => db.prepare('SELECT * FROM chat_sites ORDER BY id').all().map((r) => siteFrom(db, r));
export const siteByKey = (db: DB, key: unknown): ChatSite | null => {
  const row = typeof key === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(key) ? db.prepare('SELECT * FROM chat_sites WHERE key = ?').get(key) : null;
  return row ? siteFrom(db, row) : null;
};

function siteFields(input: Record<string, unknown>, previous?: ChatSite) {
  const name = String(input.name ?? previous?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.siteName);
  if (!name) throw new UserError(msg('Give the website a name, so you know which one a conversation came from.'));
  const raw = input.origins ?? previous?.origins ?? [];
  const list = (Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/)).map((o) => String(o).trim()).filter(Boolean);
  if (list.length > LIMITS.origins) throw new UserError(msg('That is too many website addresses.'));
  const origins = [...new Set(list.map(cleanOrigin))];
  const days = Number(input.retainDays ?? previous?.retainDays ?? 90);
  if (!Number.isInteger(days) || days < 0 || days > MAX_RETAIN_DAYS) throw new UserError(msg('Keep conversations for a whole number of days, or 0 to keep them until you delete them.'));
  const color = String(input.color ?? previous?.color ?? '').trim();
  if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new UserError(msg('Give the color as # and six letters or digits, such as #6d28d9.'));
  const greeting = String(input.greeting ?? previous?.greeting ?? '').replace(/\s+/g, ' ').trim();
  if (greeting.length > 300) throw new UserError(msg('The greeting is too long.'));
  return { color, greeting, name, origins, days, enabled: input.enabled === undefined ? (previous?.enabled ?? true) : Boolean(input.enabled) };
}

export function createSite(db: DB, input: Record<string, unknown>, actor: string): ChatSite {
  const f = siteFields(input);
  const key = `pk_${randomBytes(15).toString('base64url')}`;
  db.prepare('INSERT INTO chat_sites (name, key, origins, enabled, retain_days, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(f.name, key, JSON.stringify(f.origins), f.enabled ? 1 : 0, f.days, now());
  const made = siteByKey(db, key)!;
  putSetting(db, `look:${made.id}`, JSON.stringify({ color: f.color, greeting: f.greeting }));
  audit(db, actor, 'chat.site.create', f.name);
  announce(db);
  return siteByKey(db, key)!;
}
export function editSite(db: DB, id: number, input: Record<string, unknown>, actor: string): ChatSite {
  const row = db.prepare('SELECT * FROM chat_sites WHERE id = ?').get(id);
  if (!row) throw new UserError(msg('That website no longer exists.'), 404);
  const f = siteFields(input, siteFrom(db, row));
  db.prepare('UPDATE chat_sites SET name = ?, origins = ?, enabled = ?, retain_days = ? WHERE id = ?')
    .run(f.name, JSON.stringify(f.origins), f.enabled ? 1 : 0, f.days, id);
  putSetting(db, `look:${id}`, JSON.stringify({ color: f.color, greeting: f.greeting }));
  audit(db, actor, 'chat.site.edit', f.name);
  announce(db);
  return siteFrom(db, db.prepare('SELECT * FROM chat_sites WHERE id = ?').get(id)!);
}
export function deleteSite(db: DB, id: number, actor: string): void {
  if (!db.prepare('DELETE FROM chat_sites WHERE id = ?').run(id).changes) throw new UserError(msg('That website no longer exists.'), 404);
  db.prepare('DELETE FROM chat_settings WHERE key = ?').run(`look:${id}`);
  audit(db, actor, 'chat.site.delete', `id ${id}`);
  announce(db);
}

// ---- Quick replies ----------------------------------------------------------------------------

export interface Canned { title: string; text: string }
const MAX_CANNED = 20;
export function listCanned(db: DB): Canned[] {
  try {
    const list = JSON.parse(setting(db, 'canned') ?? '[]') as Canned[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
export function addCanned(db: DB, input: Record<string, unknown>, actor: string): Canned[] {
  const title = cleanLine(input.title, 40);
  const text = String(input.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!title || !text) throw new UserError(msg('Give the quick reply a short name and the words to send.'));
  if (text.length > LIMITS.message) throw new UserError(msg('That message is too long.'));
  const list = listCanned(db).filter((c) => c.title !== title);
  if (list.length >= MAX_CANNED) throw new UserError(msg('There are too many quick replies. Remove some first.'));
  list.push({ title, text });
  putSetting(db, 'canned', JSON.stringify(list));
  audit(db, actor, 'chat.canned.add', title);
  return list;
}
export function removeCanned(db: DB, title: string, actor: string): Canned[] {
  const list = listCanned(db).filter((c) => c.title !== title);
  putSetting(db, 'canned', JSON.stringify(list));
  audit(db, actor, 'chat.canned.remove', title);
  return list;
}

// ---- What is refused --------------------------------------------------------------------------

export interface Block { kind: 'visitor' | 'email' | 'word'; value: string; note: string; at: string }
export const listBlocks = (db: DB): Block[] =>
  db.prepare("SELECT kind, value, note, at FROM chat_blocks WHERE kind != 'visitor' ORDER BY at DESC").all() as unknown as Block[];

export function addBlock(db: DB, kind: string, value: unknown, actor: string, note = ''): void {
  if (kind !== 'email' && kind !== 'word') throw new UserError(msg('Block an email address or a word.'));
  let text = String(value ?? '').trim().toLowerCase().slice(0, 200);
  if (kind === 'email') text = text.replace(/^@/, '');
  if (!text || (kind === 'email' && !/^[^\s@]+@[^\s@]+$|^[^\s@]+\.[^\s@]+$/.test(text))) {
    throw new UserError(kind === 'email' ? msg('Give an email address, or a domain such as example.com.') : msg('Give a word or phrase to block.'));
  }
  if (Number(db.prepare("SELECT count(*) AS n FROM chat_blocks WHERE kind = 'word'").get()!.n) >= LIMITS.blockWords && kind === 'word') {
    throw new UserError(msg('There are too many blocked words. Remove some first.'));
  }
  db.prepare('INSERT INTO chat_blocks (kind, value, note, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(kind, text, note.slice(0, 200), now());
  audit(db, actor, 'chat.block', `${kind}`);
}
export function removeBlock(db: DB, kind: string, value: string, actor: string): void {
  db.prepare('DELETE FROM chat_blocks WHERE kind = ? AND value = ?').run(kind, value);
  audit(db, actor, 'chat.unblock', kind);
}
export function blockVisitor(db: DB, conversationId: number, actor: string): void {
  const row = db.prepare('SELECT ip_hash, email FROM chat_conversations WHERE id = ?').get(conversationId);
  if (!row) throw new UserError(msg('That conversation no longer exists.'), 404);
  if (row.ip_hash) db.prepare("INSERT INTO chat_blocks (kind, value, note, at) VALUES ('visitor', ?, '', ?) ON CONFLICT DO NOTHING").run(row.ip_hash, now());
  if (row.email) addBlock(db, 'email', row.email, actor);
  audit(db, actor, 'chat.block.visitor', `conversation ${conversationId}`);
}

/** Why a visitor or message is refused, or '' if it is fine. The reason is never shown to the visitor. */
export function refusal(db: DB, who: { visitor: string; email?: string; text?: string }): string {
  if (db.prepare("SELECT 1 FROM chat_blocks WHERE kind = 'visitor' AND value = ?").get(who.visitor)) return 'visitor';
  if (who.email) {
    const domain = who.email.split('@')[1] ?? '';
    if (db.prepare("SELECT 1 FROM chat_blocks WHERE kind = 'email' AND value IN (?, ?)").get(who.email, domain)) return 'email';
  }
  if (who.text) {
    const lower = who.text.toLowerCase();
    for (const row of db.prepare("SELECT value FROM chat_blocks WHERE kind = 'word'").all()) if (lower.includes(String(row.value))) return 'word';
  }
  return '';
}

// ---- Conversations ----------------------------------------------------------------------------

const secretHash = (secret: string) => createHash('sha256').update(secret).digest();
const clean = (value: unknown, max: number) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const cleanLine = (value: unknown, max: number) => clean(value, max).replace(/\s+/g, ' ');
export const cleanMessage = (value: unknown): string => {
  const text = clean(value, LIMITS.message + 1);
  if (!text) throw new UserError(msg('Write a message first.'));
  if (text.length > LIMITS.message) throw new UserError(msg('That message is too long.'));
  return text;
};
const linkCount = (text: string) => (text.match(/https?:\/\/|www\./gi) ?? []).length;

export interface StartInput {
  site: ChatSite; ip: string; name?: unknown; email?: unknown; message: unknown; page?: unknown; language: string; away: boolean;
}
/** Starts a conversation, or a left message when the owner is away. Returns the secret the visitor's browser keeps, shown once. */
export function startConversation(db: DB, input: StartInput, normalizeEmail: (v: string) => string | null): { id: number; secret: string; kind: 'chat' | 'message'; email: string; name: string; text: string } {
  const visitor = hashVisitor(db, input.ip);
  const text = cleanMessage(input.message);
  let email = '';
  const rawEmail = cleanLine(input.email, LIMITS.email);
  if (rawEmail) {
    try {
      email = normalizeEmail(rawEmail) ?? '';
    } catch {
      throw new UserError(msg('That does not look like an email address.'));
    }
  }
  if (input.away && !email) throw new UserError(msg('Give your email address so we can reply.'));
  if (refusal(db, { visitor, email, text })) throw new UserError(msg('Your message could not be sent.'), 403);
  if (linkCount(text) > LIMITS.firstMessageLinks) throw new UserError(msg('Your message could not be sent.'), 403);
  const since = Date.now() - 3600_000;
  if (Number(db.prepare('SELECT count(*) AS n FROM chat_conversations WHERE ip_hash = ? AND created_at > ?').get(visitor, since)!.n) >= LIMITS.newPerHour) {
    throw new UserError(msg('Too many tries. Wait a minute.'), 429);
  }
  if (Number(db.prepare('SELECT count(*) AS n FROM chat_conversations WHERE site_id = ? AND created_at > ?').get(input.site.id, Date.now() - 86_400_000)!.n) >= LIMITS.newPerSitePerDay) {
    throw new UserError(msg('Chat is busy right now. Please try again later.'), 429);
  }
  if (Number(db.prepare('SELECT count(*) AS n FROM chat_conversations WHERE site_id = ?').get(input.site.id)!.n) >= LIMITS.openPerSite) {
    throw new UserError(msg('Chat is busy right now. Please try again later.'), 429);
  }
  const secret = randomBytes(24).toString('base64url');
  const at = Date.now();
  const kind = input.away ? 'message' : 'chat';
  const contact = email ? db.prepare(`SELECT id FROM contacts WHERE workspace_id = ${db.workspace} AND email = ? LIMIT 1`).get(email) : undefined;
  const id = Number(db.prepare(
    `INSERT INTO chat_conversations (site_id, secret_hash, kind, name, email, contact_id, page, language, ip_hash, unread, created_at, last_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(input.site.id, secretHash(secret).toString('hex'), kind, cleanLine(input.name, LIMITS.name), email, contact ? Number(contact.id) : null,
    cleanLine(input.page, LIMITS.page), input.language, visitor, at, at).lastInsertRowid);
  db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'visitor', ?, ?)").run(id, text, at);
  announce(db);
  return { id, secret, kind, email, name: cleanLine(input.name, LIMITS.name), text };
}

/** The conversation a visitor's browser proves it owns, or null. The same answer for a wrong secret and a missing conversation. */
export function ownConversation(db: DB, site: ChatSite, id: unknown, secret: unknown) {
  if (!Number.isInteger(id) || typeof secret !== 'string' || secret.length < 20 || secret.length > 100) return null;
  const row = db.prepare('SELECT * FROM chat_conversations WHERE id = ? AND site_id = ?').get(id as number, site.id);
  if (!row) return null;
  const given = secretHash(secret);
  const stored = Buffer.from(String(row.secret_hash), 'hex');
  return stored.length === given.length && timingSafeEqual(stored, given) ? row : null;
}

export function visitorSays(db: DB, site: ChatSite, id: unknown, secret: unknown, ip: string, body: unknown): ChatMessage {
  const row = ownConversation(db, site, id, secret);
  if (!row) throw new UserError(msg('This conversation is no longer open.'), 404);
  const text = cleanMessage(body);
  if (refusal(db, { visitor: hashVisitor(db, ip), email: String(row.email), text })) throw new UserError(msg('Your message could not be sent.'), 403);
  if (row.status === 'closed') throw new UserError(msg('This conversation was closed. Start a new one.'), 409);
  if (Number(db.prepare('SELECT count(*) AS n FROM chat_messages WHERE conversation_id = ?').get(Number(row.id))!.n) >= LIMITS.conversationMessages) {
    throw new UserError(msg('This conversation is too long. Start a new one.'), 409);
  }
  const at = Date.now();
  const made = db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'visitor', ?, ?)").run(Number(row.id), text, at);
  db.prepare('UPDATE chat_conversations SET unread = unread + 1, last_at = ? WHERE id = ?').run(at, Number(row.id));
  announce(db);
  return { id: Number(made.lastInsertRowid), sender: 'visitor', body: text, at };
}

export function messagesAfter(db: DB, conversationId: number, after: number): ChatMessage[] {
  return db.prepare('SELECT id, sender, body, at FROM chat_messages WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 200')
    .all(conversationId, after) as unknown as ChatMessage[];
}

const summaryFrom = (r: Record<string, any>): ChatSummary => ({
  id: Number(r.id), siteId: Number(r.site_id), siteName: String(r.site_name), kind: r.kind, name: String(r.name), email: String(r.email),
  contactId: r.contact_id === null ? null : Number(r.contact_id), page: String(r.page), language: String(r.language), status: r.status,
  unread: Number(r.unread), createdAt: Number(r.created_at), lastAt: Number(r.last_at), lastText: String(r.last_text ?? ''),
});
const SUMMARY = `SELECT c.*, s.name AS site_name,
  (SELECT body FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_text
  FROM chat_conversations c JOIN chat_sites s ON s.id = c.site_id`;

export const listConversations = (db: DB): ChatSummary[] =>
  db.prepare(`${SUMMARY} ORDER BY c.last_at DESC, c.id DESC LIMIT 500`).all().map(summaryFrom);
export const unreadCount = (db: DB): number =>
  Number(db.prepare('SELECT count(*) AS n FROM chat_conversations WHERE unread > 0').get()!.n);

export function openConversation(db: DB, id: number, after = 0): { conversation: ChatSummary; messages: ChatMessage[] } {
  const row = db.prepare(`${SUMMARY} WHERE c.id = ?`).get(id);
  if (!row) throw new UserError(msg('That conversation no longer exists.'), 404);
  if (Number(row.unread)) {
    db.prepare('UPDATE chat_conversations SET unread = 0 WHERE id = ?').run(id);
    announce(db);
  }
  return { conversation: { ...summaryFrom(row), unread: 0 }, messages: messagesAfter(db, id, after) };
}

export function ownerReplies(db: DB, id: number, body: unknown): ChatMessage {
  const row = db.prepare('SELECT id FROM chat_conversations WHERE id = ?').get(id);
  if (!row) throw new UserError(msg('That conversation no longer exists.'), 404);
  const text = cleanMessage(body);
  const at = Date.now();
  const made = db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'owner', ?, ?)").run(id, text, at);
  db.prepare("UPDATE chat_conversations SET unread = 0, last_at = ?, status = 'open' WHERE id = ?").run(at, id);
  announce(db);
  return { id: Number(made.lastInsertRowid), sender: 'owner', body: text, at };
}

/**
 * Keeps the person in the contact list, so the owner has their name and address with the rest. This is only a record:
 * their email and text status stay "unknown", so nothing can be sent to them until they opt in the usual way.
 */
export function saveAsContact(db: DB, id: number, actor: string): number {
  const row = db.prepare('SELECT id, name, email, contact_id FROM chat_conversations WHERE id = ?').get(id);
  if (!row) throw new UserError(msg('That conversation no longer exists.'), 404);
  if (row.contact_id !== null) return Number(row.contact_id);
  const email = String(row.email);
  if (!email) throw new UserError(msg('This visitor gave no email address, so there is nothing to save.'));
  const known = db.prepare(`SELECT id FROM contacts WHERE workspace_id = ${db.workspace} AND email = ?`).get(email);
  let contactId: number;
  if (known) {
    contactId = Number(known.id);
  } else {
    const [first = '', ...rest] = String(row.name).split(/\s+/).filter(Boolean);
    contactId = createContact(db, { email, firstName: first, lastName: rest.join(' '), tags: ['Chat'] }, actor).id;
  }
  db.prepare('UPDATE chat_conversations SET contact_id = ? WHERE id = ?').run(contactId, id);
  audit(db, actor, 'chat.contact', `conversation ${id}`);
  announce(db);
  return contactId;
}

export function setConversationStatus(db: DB, id: number, status: 'open' | 'closed', actor: string): void {
  if (!db.prepare('UPDATE chat_conversations SET status = ? WHERE id = ?').run(status, id).changes) throw new UserError(msg('That conversation no longer exists.'), 404);
  audit(db, actor, `chat.${status}`, `conversation ${id}`);
  announce(db);
}

/** Gone for good: every message with it. */
export function deleteConversation(db: DB, id: number, actor: string): void {
  if (!db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(id).changes) throw new UserError(msg('That conversation no longer exists.'), 404);
  audit(db, actor, 'chat.delete', `conversation ${id}`);
  announce(db);
}

/** Deletes conversations nobody has written in for as long as their website says to keep them. Returns how many. */
export function purgeOldChat(db: DB, at = Date.now()): number {
  let removed = 0;
  for (const site of listSites(db)) {
    if (!site.retainDays) continue;
    removed += Number(db.prepare('DELETE FROM chat_conversations WHERE site_id = ? AND last_at < ?').run(site.id, at - site.retainDays * 86_400_000).changes);
  }
  if (removed) announce(db);
  return removed;
}
