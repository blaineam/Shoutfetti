// Posts made in SmartPost itself, so the calendar shows everything that is going out.
// Changing one goes through the same approved plan and publisher as a new post.
import { Readable } from 'node:stream';
import { msg } from '../../shared/i18n/core.ts';
import type { OutsidePost, OutsidePosts, SocialDraft } from '../../shared/social.ts';
import { placeOf, platformOf } from '../../shared/social.ts';
import type { Config } from '../config.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { addSocialMedia } from './media.ts';
import { accounts, read, smartpost, write } from './settings.ts';
import { type RemotePost, SocialError } from './smartpost.ts';

const MINUTE = 60_000;
/** Each look costs several requests from the plan, so the list is reused for a while. */
export const FRESH_MS = 30 * MINUTE;
/** The "check now" button cannot be pressed faster than this. */
const FORCED_GAP_MS = MINUTE;
/** With their own accounts connected and nothing routed through SmartPost, SmartPost is looked at only rarely. */
export const QUIET_MS = 12 * FRESH_MS;

/** True when the person posts through their own accounts and has nothing waiting in SmartPost that Shoutfetti sent. */
export const smartpostQuiet = (db: DB): boolean =>
  accounts(db).some((a) => placeOf(a) === 'direct')
  && !db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'smartpost' AND state IN ('queued','uploading','sending','unknown','scheduled') LIMIT 1`).get();

interface Item {
  id: number;
  content: string;
  at: number;
  /** SmartPost's addresses for the files. */
  media: string[];
  destinations: Array<{
    accountId: number; name: string; accountType: string; status: string; url: string; error: string;
    /** The choices SmartPost reports for this account (its own words, YouTube title and so on), when it says. */
    settings: Record<string, unknown>;
  }>;
}
const SETTINGS = ['messageOverride', 'isStory', 'youTubeTitle', 'youTubeMadeForKids', 'youTubeCategory', 'youTubePrivacy'] as const;
interface Kept { items: Item[]; checkedAt: number; olderLeftOut: boolean }

/** A time without a zone is read as UTC, not as this computer's own time. */
export const remoteTime = (value: unknown) => {
  const text = String(value ?? '');
  return Date.parse(/T[\d:.]+$/.test(text) ? `${text}Z` : text);
};

function keep(post: RemotePost & { mediaUrls?: unknown[] }): Item[] {
  const at = remoteTime(post.postTime);
  if (!Number.isFinite(at)) return [];
  return [{
    id: Number(post.id), content: String(post.content ?? '').slice(0, 5000), at,
    media: (Array.isArray(post.mediaUrls) ? post.mediaUrls : []).map(String).slice(0, 10),
    destinations: (post.destinations ?? []).map((d: Record<string, any>) => ({
      accountId: Number(d.connectedAccountId), name: String(d.name ?? ''), accountType: String(d.accountType ?? ''),
      status: String(d.status ?? ''), url: /^https:\/\//.test(d.publishedUrl ?? '') ? String(d.publishedUrl) : '',
      error: String(d.error ?? d.errorCode ?? '').slice(0, 300),
      settings: Object.fromEntries(SETTINGS.filter((k) => d[k] !== undefined && d[k] !== null).map((k) => [k, d[k]])),
    })),
  }];
}

const running = new WeakMap<DB, Promise<void>>();

async function look(db: DB, box: SecretBox, config: Config, at: number): Promise<void> {
  const token = read(db, 'token', '');
  const client = smartpost(db, box, config);
  if (!client) return;
  write(db, 'outsideTried', at);
  try {
    const scheduled = await client.scheduled();
    const finished = await client.finished();
    // Disconnected or given another token while reading: these belong to the old one.
    if (read(db, 'token', '') !== token) return;
    const byId = new Map([...finished.items, ...scheduled].flatMap(keep).map((p) => [p.id, p]));
    write(db, 'outside', { items: [...byId.values()], checkedAt: at, olderLeftOut: finished.leftOut } satisfies Kept);
    write(db, 'outsideProblem', '');
    write(db, 'outsideWait', 0);
  } catch (error) {
    if (read(db, 'token', '') !== token) return;
    // The last good list stays on the calendar.
    write(db, 'outsideProblem', (error as Error).message);
    write(db, 'outsideWait', error instanceof SocialError && error.status === 429 ? at + error.retryAfterMs : 0);
  }
}

const extension = (address: string) => /\.([a-z0-9]{2,5})$/i.exec(URL.parse(address)?.pathname ?? '')?.[1]?.toLowerCase() ?? '';
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const kindOf = (address: string) => TYPES[extension(address)]?.split('/')[0] as 'image' | 'video' | undefined ?? 'unknown';

function merge(db: DB, items: Item[]): OutsidePost[] {
  const rows = db.prepare(`SELECT remote_ids, replaces, state, content, scheduled_at FROM social_posts WHERE workspace_id = ${db.workspace}`).all();
  const ours = new Set(rows.flatMap((r) => JSON.parse(r.remote_ids as string) as number[]));
  // While a change is on its way, only the new version is shown. If it stalls, both are.
  for (const r of rows) if (r.replaces && ['queued', 'uploading', 'sending'].includes(r.state as string)) ours.add(Number(r.replaces));
  // Marked "It is in SmartPost" by a person, so there is no number to match on.
  const unnumbered = rows.filter((r) => r.state === 'scheduled' && r.remote_ids === '[]');
  const known = accounts(db);
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    if (ours.has(item.id)) continue;
    if (unnumbered.some((r) => r.content === item.content && Math.abs(Number(r.scheduled_at) - item.at) < MINUTE)) continue;
    // SmartPost may keep one post per account. The same words at the same moment are shown once.
    const key = JSON.stringify([item.at, item.content, item.media?.length ?? 0]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((group): OutsidePost => {
    const destinations = group.flatMap((p) => p.destinations.map((d) => ({ ...d, postId: p.id }))).map((d) => {
      const account = known.find((a) => a.id === d.accountId);
      return {
        postId: d.postId, accountId: d.accountId, name: d.name || account?.name || '', platform: account?.platform ?? platformOf(d.accountType),
        status: d.status, url: d.url, error: d.error,
      };
    });
    const count = (status: string) => destinations.filter((d) => d.status === status).length;
    const [published, failed] = [count('published'), count('failed')];
    const finished = destinations.length > 0 && published + failed === destinations.length;
    return {
      ids: group.map((p) => p.id).sort((a, b) => a - b), content: group[0]!.content, scheduledAt: group[0]!.at,
      media: (group[0]!.media ?? []).map((address, n) => ({ kind: kindOf(address), path: `/api/social/outside/${group[0]!.id}/media/${n}` })),
      destinations,
      state: !finished ? 'scheduled' : !failed ? 'published' : published ? 'partial' : 'failed',
    };
  }).sort((a, b) => a.scheduledAt - b.scheduledAt || a.ids[0]! - b.ids[0]!);
}

export async function outsidePosts(db: DB, box: SecretBox, config: Config, at: number, force = false): Promise<OutsidePosts> {
  const connected = Boolean(read(db, 'token', ''));
  if (connected) {
    const tried = read(db, 'outsideTried', 0);
    // A list saved by an older version has no file addresses, so it is read again at once.
    const old = read<Kept | null>(db, 'outside', null)?.items.some((p) => !p.media || p.destinations.some((d) => !d.settings)) ?? false;
    const due = (old || at - tried >= (force ? FORCED_GAP_MS : smartpostQuiet(db) ? QUIET_MS : FRESH_MS)) && at >= read(db, 'outsideWait', 0);
    let current = running.get(db);
    if (!current && due) {
      current = look(db, box, config, at).finally(() => running.delete(db));
      running.set(db, current);
    }
    await current;
  }
  const kept = read<Kept | null>(db, 'outside', null);
  return {
    posts: kept && connected ? merge(db, kept.items) : [], checkedAt: kept?.checkedAt ?? null,
    olderLeftOut: kept?.olderLeftOut ?? false, problem: connected ? read(db, 'outsideProblem', '') : '',
  };
}

const kept = (db: DB) => read<Kept | null>(db, 'outside', null);

/** A post from the last list read, if Shoutfetti did not make it. */
export const outsideItem = (db: DB, id: number) => kept(db)?.items.find((p) => p.id === id);

/** Takes a post out of the saved list once it has been changed or cancelled. */
export function dropOutsideItem(db: DB, id: number): void {
  const list = kept(db);
  if (list) write(db, 'outside', { ...list, items: list.items.filter((p) => p.id !== id) });
}

/** Fetches one post again, for fresh file addresses and its status right now. */
async function readAgain(db: DB, box: SecretBox, config: Config, id: number): Promise<Item> {
  const client = smartpost(db, box, config);
  if (!client) throw new UserError(msg('Connect SmartPost first.'), 409);
  let item: Item | undefined;
  try {
    item = keep(await client.get(id))[0];
  } catch (error) {
    if ((error as SocialError).status !== 404) throw new UserError((error as Error).message, 409);
    dropOutsideItem(db, id);
  }
  if (!item) throw new UserError(msg('That post is no longer in SmartPost.'), 404);
  const list = kept(db);
  if (list) write(db, 'outside', { ...list, items: list.items.map((p) => (p.id === id ? item : p)) });
  return item;
}

/** Streams one of a post's files. SmartPost's addresses can expire, so a refusal is tried once more. */
export async function outsideFile(db: DB, box: SecretBox, config: Config, id: number, index: number, range?: string) {
  let address = outsideItem(db, id)?.media?.[index];
  const client = smartpost(db, box, config);
  if (!address || !client) throw new UserError(msg('This file is not available.'), 404);
  const wanted = range && /^bytes=\d*-\d*$/.test(range) ? range : undefined;
  let response = await client.file(address, wanted);
  if ([400, 401, 403, 404, 410].includes(response.status)) {
    void response.body?.cancel();
    address = (await readAgain(db, box, config, id)).media[index];
    if (!address) throw new UserError(msg('This file is not available.'), 404);
    response = await client.file(address, wanted);
  }
  const claimed = response.headers.get('content-type')?.split(';')[0]!.trim().toLowerCase() ?? '';
  // Only pictures and video are passed on, so nothing from there can run as part of this app.
  const type = Object.values(TYPES).includes(claimed) ? claimed : TYPES[extension(address)];
  if ((response.status !== 200 && response.status !== 206) || !type || !response.body) {
    void response.body?.cancel();
    throw new UserError(msg('This file is not available.'), 404);
  }
  const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' };
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  return { status: response.status as 200 | 206, headers, body: response.body };
}

/** One post, checked with SmartPost to be still waiting for its time. */
async function stillScheduled(db: DB, box: SecretBox, config: Config, id: number): Promise<Item> {
  if (!outsideItem(db, id)) throw new UserError(msg('That post is no longer in SmartPost.'), 404);
  const item = await readAgain(db, box, config, id);
  if (!item.destinations.every((d) => d.status === 'scheduled')) {
    throw new UserError(msg('SmartPost has started publishing this post, so it can no longer be changed.'), 409);
  }
  return item;
}

/**
 * Gets a post ready to edit: its files are copied into the library. SmartPost does not say what
 * each account's settings are, so only the words, files, accounts and time come across.
 */
export async function prepareEdit(db: DB, box: SecretBox, config: Config, id: number, actor: string): Promise<SocialDraft> {
  const item = await stillScheduled(db, box, config, id);
  const media: number[] = [];
  for (let n = 0; n < item.media.length; n++) {
    const file = await outsideFile(db, box, config, id, n);
    const saved = await addSocialMedia(db, config.dataDir, `smartpost-${id}-${n + 1}`, Readable.fromWeb(file.body as Parameters<typeof Readable.fromWeb>[0]), actor);
    media.push(saved.id);
  }
  return { content: item.content, media, destinations: item.destinations.map((d) => ({ accountId: d.accountId })), scheduledAt: item.at, replaces: id };
}

export async function cancelOutside(db: DB, box: SecretBox, config: Config, id: number, actor: string): Promise<void> {
  await stillScheduled(db, box, config, id);
  try {
    await smartpost(db, box, config)!.cancel(id);
  } catch (error) {
    if ((error as SocialError).status !== 404) throw new UserError((error as Error).message, 409);
  }
  dropOutsideItem(db, id);
  audit(db, actor, 'social.cancel.outside', `smartpost ${id}`);
}
