// What one scheduled post needs to go out while its workspace is locked, and nothing more.
//
// The unlocked workspace packs ONE post: its words, its files, its accounts' rows, and the sign-ins of the accounts it goes to (no other
// account's, and no other post). The send worker unpacks that into a small database of its own with the same tables, and runs the very
// same publishers a workspace runs, so a post sent while locked goes out exactly as one sent while unlocked. What happened comes back as an
// answer sealed to a key only the unlocked workspace holds: the control plane and its operators can read neither direction.
import { createHash } from 'node:crypto';
import { SecretBox, SHARED_SEALED } from '../secrets.ts';
import type { DB, Row } from '../db.ts';

export const ACTIVE = (source: string, state: string): boolean => state === 'queued' || (source === 'direct' && state === 'scheduled');
const UNFINISHED = "('pending','scheduled','ready')";

export interface MediaPart { row: Row; blob: string; key: string }
export interface PostPayload {
  v: 1;
  kind: 'post';
  post: Row;
  direct: Row[];
  media: MediaPart[];
  /** Rows of the `social` settings table: only what this post's accounts need. Sealed strings inside are sealed with `boxKey`. */
  social: Record<string, string>;
  boxKey: string;
  /** The workspace's public key for answers. */
  returnTo: string;
  config: { origin: string; publicOrigin: string; workspaceId?: number };
  /** The public client IDs of the service's own developer apps this workspace uses, or null. Never a secret. */
  shared: Record<string, string> | null;
  /** An operator's own workspace: what it names may be on the service's network (outbound.ts). */
  ownNetwork?: true;
}

export interface Answer {
  v: 1;
  post: Row;
  direct: Row[];
  social: Record<string, string>;
  /** For an account whose sign-in the worker renewed: the fingerprints of every older sign-in the new one takes the place of. */
  replaces?: Record<string, string[]>;
}

// ---- Sealed strings: moved from one key to another without knowing which fields hold them ----------------------------

const maybeSealed = (s: string) => s.length >= 40 && /^[A-Za-z0-9+/]+=*$/.test(s);
function opened(box: SecretBox, s: string): string | null {
  if (s.startsWith(SHARED_SEALED) || !maybeSealed(s)) return null;
  try {
    return box.open(s);
  } catch {
    return null;
  }
}
const walk = (value: unknown, each: (s: string) => unknown): unknown =>
  typeof value === 'string' ? each(value)
    : Array.isArray(value) ? value.map((v) => walk(v, each))
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, each)]))
    : value;

/** Every string sealed with `from` comes back sealed with `to`. A string is only ever opened by the key that sealed it, so nothing else changes. */
export const rebox = <T>(value: T, from: SecretBox, to: SecretBox): T => walk(value, (s) => {
  const plain = opened(from, s);
  return plain === null ? s : to.seal(plain);
}) as T;

const canonical = (value: unknown): string =>
  Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object' ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
    : JSON.stringify(value ?? null);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** The same for the same saved sign-in whichever key it is sealed with (sealing is random, so the sealed text itself never matches). */
export const fingerprint = (value: unknown, box: SecretBox): string => sha(canonical(walk(value, (s) => {
  const plain = opened(box, s);
  return plain === null ? s : `sealed:${sha(plain)}`;
})));

// ---- Which settings a post's accounts need ---------------------------------------------------------------------------

const LIST = /^(.*)(Accounts|Account|Circles)$/;
/** What goes with a network's accounts besides its `<name>App`. */
const WITH: Record<string, string[]> = { meta: ['metaIgApp'], haven: ['havenAgent'], youtube: ['youtubeAudit'], '': ['token', 'slotLimit'] };
/** A settings row that lists accounts, and the name its other rows start with. Null for anything else. */
export function accountList(key: string): string | null {
  if (key === 'accounts') return '';
  return LIST.exec(key)?.[1] ?? null;
}
const entriesOf = (value: unknown): Array<{ id?: unknown }> => (Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []) as Array<{ id?: unknown }>;

export interface Described {
  post: Row;
  direct: Row[];
  mediaRows: Row[];
  /** Settings rows as they are in the workspace (sealed with the workspace's own key). */
  social: Record<string, unknown>;
  /** One for each account and app, so a changed sign-in is noticed and the envelope made again. */
  prints: Record<string, string>;
  fingerprint: string;
  dueAt: number;
}

/** Everything about one post that would go in its envelope, and a fingerprint of it. Reads only; makes nothing. */
export function describePost(db: DB, box: SecretBox, postId: number, now: number, more: unknown = null): Described | null {
  const post = db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(postId);
  if (!post) return null;
  const direct = db.prepare('SELECT * FROM social_direct WHERE post_id = ? ORDER BY rowid').all(postId);
  const mediaIds = JSON.parse(String(post.media)) as number[];
  const mediaRows = mediaIds.map((id) => db.prepare('SELECT * FROM social_media WHERE id = ?').get(id)).filter(Boolean) as Row[];
  const targets = new Set((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).map((d) => Number(d.accountId)));
  const all = new Map(db.prepare('SELECT key, value FROM social').all().map((r) => [String(r.key), JSON.parse(String(r.value)) as unknown]));
  const social: Record<string, unknown> = {};
  const prints: Record<string, string> = {};
  const add = (key: string) => {
    if (!all.has(key) || key in social) return;
    social[key] = all.get(key);
    prints[key] = fingerprint(all.get(key), box);
  };
  for (const [key, value] of all) {
    const prefix = accountList(key);
    if (prefix === null) continue;
    if (prefix === '' && post.source !== 'smartpost') continue;
    const kept = entriesOf(value).filter((a) => a && targets.has(Number(a.id)));
    if (!kept.length) continue;
    social[key] = Array.isArray(value) ? kept : kept[0];
    for (const a of kept) prints[`${key}:${Number(a.id)}`] = fingerprint(a, box);
    if (prefix) add(`${prefix}App`);
    for (const extra of WITH[prefix] ?? []) add(extra);
  }
  const whole = sha(canonical([post.content, post.media, post.destinations, post.scheduled_at, post.source, post.replaces ?? null, mediaRows.map((m) => m.sha), prints, more]));
  let dueAt = Math.max(Number(post.not_before) || 0, now);
  if (post.state === 'scheduled') {
    const next = db.prepare(`SELECT min(due_at) AS t FROM social_direct WHERE post_id = ? AND state IN ${UNFINISHED}`).get(postId)?.t;
    dueAt = typeof next === 'number' ? Math.max(next, 0) : now;
  }
  return { post, direct, mediaRows, social, prints, fingerprint: whole, dueAt };
}

/** Every account and what goes with it: what an open workspace leaves for its token line (sendline.ts). */
export function describeAccounts(db: DB, box: SecretBox, more: unknown = null): { social: Record<string, unknown>; fingerprint: string } {
  const all = new Map(db.prepare('SELECT key, value FROM social').all().map((r) => [String(r.key), JSON.parse(String(r.value)) as unknown]));
  const social: Record<string, unknown> = {};
  for (const [key, value] of all) {
    const prefix = accountList(key);
    if (prefix === null || !entriesOf(value).length) continue;
    social[key] = value;
    for (const extra of [...(prefix ? [`${prefix}App`] : []), ...(WITH[prefix] ?? [])]) if (all.has(extra)) social[extra] = all.get(extra);
  }
  const prints = Object.keys(social).sort().map((key) => [key, fingerprint(social[key], box)]);
  return { social, fingerprint: sha(canonical([prints, more])) };
}
/** Where it is left, sealed for the send worker like a post. */
export const STANDING = 'accounts.sealed';
export const STANDING_ID = 'a'.repeat(24);
export interface Standing { v: 1; kind: 'accounts'; social: Record<string, string>; boxKey: string; config: PostPayload['config']; shared: PostPayload['shared'] }

// ---- The worker's side: a small database holding one post -------------------------------------------------------------

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function insert(db: DB, table: 'social_posts' | 'social_direct' | 'social_media', row: Row, replace = false): void {
  const columns = Object.keys(row);
  if (!columns.length || columns.some((c) => !NAME.test(c))) throw new Error('Bad row.');
  db.prepare(`INSERT ${replace ? 'OR REPLACE ' : ''}INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((c) => row[c]));
}

export function checkPayload(value: unknown): PostPayload {
  const p = value as PostPayload;
  if (!p || p.v !== 1 || p.kind !== 'post' || !p.post || !Array.isArray(p.direct) || !Array.isArray(p.media) || !p.social || typeof p.boxKey !== 'string' || typeof p.returnTo !== 'string' || !p.config) {
    throw new Error('Not a post envelope.');
  }
  return p;
}

/** Fills an empty database with the one post. Posting is on in it: the workspace takes the envelope back when its customer switches posting off. */
export function buildFrom(db: DB, p: PostPayload): void {
  for (const [key, value] of Object.entries(p.social)) db.prepare('INSERT OR REPLACE INTO social (key, value) VALUES (?, ?)').run(key, value);
  db.prepare("INSERT OR REPLACE INTO social (key, value) VALUES ('live', 'true')").run();
  for (const m of p.media) insert(db, 'social_media', m.row);
  insert(db, 'social_posts', { ...p.post, workspace_id: db.workspace });
  for (const row of p.direct) insert(db, 'social_direct', row);
  db.prepare("INSERT OR REPLACE INTO social (key, value) VALUES ('__seq', '0')").run();
}

/** When the post next needs working on, or null when nothing more can be done for it here. */
export function nextAt(db: DB, now: number): number | null {
  const post = db.prepare(`SELECT id, source, state, not_before FROM social_posts WHERE workspace_id = ${db.workspace} LIMIT 1`).get();
  if (!post || !ACTIVE(String(post.source), String(post.state))) return null;
  if (post.state === 'queued') return Math.max(Number(post.not_before) || 0, 0);
  const next = db.prepare(`SELECT min(due_at) AS t FROM social_direct WHERE post_id = ? AND state IN ${UNFINISHED}`).get(post.id as number)?.t;
  return typeof next === 'number' ? next : now;
}

/** Settings the worker's database has for its own running, which are no news to the workspace. */
const PRIVATE = /^(live|beat|downtimes|missedTold|__.*|.*App|token|havenAgent|slotLimit|autoFill)$/;

export function answerFrom(db: DB, p: PostPayload, replaces: Record<string, string[]> = {}): Answer {
  const post = db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} LIMIT 1`).get()!;
  const direct = db.prepare('SELECT * FROM social_direct WHERE post_id = ? ORDER BY rowid').all(post.id as number);
  const social: Record<string, string> = {};
  for (const row of db.prepare('SELECT key, value FROM social').all()) {
    const key = String(row.key);
    const value = String(row.value);
    if (PRIVATE.test(key) || p.social[key] === value) continue;
    if (!(key in p.social) && (value === '""' || value === 'null')) continue;
    social[key] = value;
  }
  return { v: 1, post, direct, social, replaces };
}

// ---- The workspace's side: taking an answer in ------------------------------------------------------------------------

/** What an answer may change in a workspace's settings besides the accounts of the post itself: only what the publishers report. */
const NEWS = /^(problem|[a-zA-Z]+Problem|youtubeAudit|usage|accountsAt)$/;
const POST_COLUMNS = ['state', 'note', 'results', 'remote_ids', 'references_', 'tries', 'not_before', 'check_at'] as const;
const DIRECT_COLUMNS = ['post_id', 'account_id', 'state', 'remote_id', 'container', 'url', 'error', 'tries', 'due_at'] as const;

export interface Applied { replaced: { remote: number; ids: number[] } | null }

/**
 * Brings a workspace up to date with what the worker did. `prints` are the fingerprints taken when the envelope was made: a renewed sign-in
 * is taken only for an account the customer has not changed since (reconnecting an account always wins over the worker's renewal).
 */
export function applyAnswer(db: DB, box: SecretBox, postId: number, a: Answer, envelopeBox: SecretBox, prints: Record<string, string>): Applied {
  let replaced: Applied['replaced'] = null;
  const current = db.prepare(`SELECT source, state, replaces FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(postId);
  if (!current || !a || a.v !== 1 || Number(a.post?.id) !== postId) return { replaced };
  // What each account did is a fact, kept even when the post has since been put on hold or cancelled here.
  for (const row of a.direct) {
    if (Number(row.post_id) !== postId) continue;
    const columns = DIRECT_COLUMNS.filter((c) => c in row);
    db.prepare(`INSERT OR REPLACE INTO social_direct (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((c) => row[c]));
  }
  if (ACTIVE(String(current.source), String(current.state))) {
    const columns = POST_COLUMNS.filter((c) => c in a.post);
    db.prepare(`UPDATE social_posts SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE workspace_id = ${db.workspace} AND id = ?`).run(...columns.map((c) => a.post[c]), postId);
    // SmartPost took a change to a post it already held: the old version is retired here too.
    if (current.replaces && a.post.replaces == null && a.post.state === 'scheduled') replaced = { remote: Number(current.replaces), ids: JSON.parse(String(a.post.remote_ids)) as number[] };
  } else if ('results' in a.post) {
    db.prepare(`UPDATE social_posts SET results = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(a.post.results, postId);
  }
  for (const [key, text] of Object.entries(a.social ?? {})) {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    const put = (v: unknown) => db.prepare('INSERT INTO social (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(key, JSON.stringify(v));
    if (accountList(key) !== null) {
      const row = db.prepare('SELECT value FROM social WHERE key = ?').get(key);
      if (!row) continue;
      const held = JSON.parse(String(row.value)) as unknown;
      let changed = false;
      const merged = entriesOf(held).map((have) => {
        const id = Number(have.id);
        const news = entriesOf(value).find((n) => Number(n.id) === id);
        const mine = fingerprint(have, box);
        // Taken when this is the sign-in the envelope was made with, or an older one of the same line. One the customer made since is kept.
        if (!news || !(prints[`${key}:${id}`] === mine || a.replaces?.[`${key}:${id}`]?.includes(mine))) return have;
        changed = true;
        return rebox(news, envelopeBox, box);
      });
      if (changed) put(Array.isArray(held) ? merged : merged[0]);
    } else if (NEWS.test(key)) {
      put(value);
    }
  }
  return { replaced };
}
