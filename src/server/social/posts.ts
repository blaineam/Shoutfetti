// Planning, scheduling and managing social posts.
import { msg } from '../../shared/i18n/core.ts';
import { type Destination, isDirectAccount, type PostCheck, type SocialDraft, type SocialMedia, type SocialPost } from '../../shared/social.ts';
import { audit, type DB, now, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { applyPlan, digestOf, savePlan } from '../plans.ts';
import type { Config } from '../config.ts';
import type { SecretBox } from '../secrets.ts';
import { settlePost, withdraw } from './direct.ts';
import { getSocialMedia } from './media.ts';
import { dropOutsideItem, outsideItem } from './outside.ts';
import { retarget } from './retarget.ts';
import { checkPost, SOONEST_MS, toRemoteDestination } from './rules.ts';
import { accounts, socialIsLive } from './settings.ts';
import type { SmartPost } from './smartpost.ts';

const MAX_TEXT = 5000;

const whole = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new UserError(msg('A category or privacy number must be a whole number.'));
  return n;
};

/** Rebuilds a draft from known fields only. */
export function cleanDraft(input: Partial<SocialDraft>): SocialDraft {
  const text = (value: unknown, max: number) => String(value ?? '').replace(/\r\n/g, '\n').slice(0, max);
  const media = [...new Set((Array.isArray(input.media) ? input.media : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 10);
  const seen = new Set<number>();
  const destinations = (Array.isArray(input.destinations) ? input.destinations : []).slice(0, 30).flatMap((d): Destination[] => {
    const accountId = Number(d?.accountId);
    if (!Number.isInteger(accountId) || seen.has(accountId)) return [];
    seen.add(accountId);
    const pinterestUrl = text(d.pinterestUrl, 500).trim();
    if (pinterestUrl && !/^https:\/\/\S+$/.test(pinterestUrl)) throw new UserError(msg('A Pinterest link must start with https://'));
    return [{
      accountId, caption: text(d.caption, MAX_TEXT), isStory: Boolean(d.isStory), youTubeTitle: text(d.youTubeTitle, 100),
      youTubeCategory: whole(d.youTubeCategory), youTubePrivacy: whole(d.youTubePrivacy),
      youTubeShort: Boolean(d.youTubeShort), youTubeMadeForKids: typeof d.youTubeMadeForKids === 'boolean' ? d.youTubeMadeForKids : null, tikTokPrivacy: whole(d.tikTokPrivacy), pinterestUrl,
      tikTokMode: d.tikTokMode === 'direct' ? 'direct' : d.tikTokMode === 'draft' ? 'draft' : undefined, tikTokVisibility: text(d.tikTokVisibility, 40).trim(),
      tikTokComments: Boolean(d.tikTokComments), tikTokDuet: Boolean(d.tikTokDuet), tikTokStitch: Boolean(d.tikTokStitch), tikTokOwnBrand: Boolean(d.tikTokOwnBrand),
    }];
  });
  const scheduledAt = Number(input.scheduledAt) || 0;
  const replaces = Number(input.replaces);
  return {
    content: text(input.content, MAX_TEXT), media, destinations, scheduledAt,
    ...(Number.isInteger(replaces) && replaces > 0 ? { replaces } : {}),
  };
}

function mediaOf(db: DB, ids: number[]): Array<SocialMedia & { file: string }> {
  return ids.flatMap((id) => {
    try {
      return [getSocialMedia(db, id)];
    } catch {
      return [];
    }
  });
}

export const check = (db: DB, draft: SocialDraft, at: number): PostCheck => checkPost(draft, accounts(db), mediaOf(db, draft.media), at);

/** The identity of a post, so the same one cannot be scheduled twice. */
export function rowKey(db: DB, draft: SocialDraft): string {
  return digestOf([
    draft.content, Math.round(draft.scheduledAt / 60_000),
    draft.media.map((id) => db.prepare('SELECT sha FROM social_media WHERE id = ?').get(id)?.sha ?? id),
    draft.destinations.map((d) => [d.accountId, Boolean(d.isStory)]).sort(),
    // In a change, any setting may be the only thing that is different.
    ...(draft.replaces ? [draft.replaces, draft.destinations] : []),
  ]);
}

const waiting = (db: DB, key: string) =>
  Boolean(db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND row_key = ? AND state NOT IN ('draft','failed','cancelled')`).get(key));

type Row = Record<string, any>;

const fromRow = (r: Row): SocialPost => {
  const results = JSON.parse(r.results);
  const remote: number[] = JSON.parse(r.remote_ids);
  return {
    id: r.id, content: r.content, media: JSON.parse(r.media), destinations: JSON.parse(r.destinations), scheduledAt: r.scheduled_at,
    state: r.state, note: r.note, results: results.destinations ?? [], processing: results.processing ?? [],
    remoteId: remote.length === 1 ? remote[0]! : null, ...(r.replaces ? { replaces: Number(r.replaces) } : {}),
  };
};

export const listPosts = (db: DB, from = 0, to = Number.MAX_SAFE_INTEGER): SocialPost[] =>
  db.prepare('SELECT * FROM social_posts WHERE workspace_id = ? AND scheduled_at BETWEEN ? AND ? ORDER BY scheduled_at, id LIMIT 1000')
    .all(db.workspace, from, to).map(fromRow);

export function getPost(db: DB, id: number): SocialPost {
  const row = db.prepare('SELECT * FROM social_posts WHERE id = ? AND workspace_id = ?').get(id, db.workspace);
  if (!row) throw new UserError(msg('That post no longer exists.'), 404);
  return fromRow(row);
}

function insert(db: DB, draft: SocialDraft, state: 'draft' | 'queued', actor: string): number {
  return Number(db.prepare(
    `INSERT INTO social_posts (workspace_id, content, media, destinations, scheduled_at, state, row_key, actor, created_at, replaces, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(db.workspace, draft.content, JSON.stringify(draft.media), JSON.stringify(draft.destinations), draft.scheduledAt, state,
    rowKey(db, draft), actor, now(), draft.replaces ?? null, draft.destinations.some((d) => isDirectAccount(d.accountId)) ? 'direct' : 'smartpost').lastInsertRowid);
}

/** Ideas on the calendar. A draft is never sent anywhere. */
export function saveDraft(db: DB, input: Partial<SocialDraft>, actor: string, id?: number): SocialPost {
  const draft = cleanDraft(input);
  // A copy kept as a draft could be scheduled beside the original, and both would go out.
  if (draft.replaces) throw new UserError(msg('A change to a scheduled post cannot be saved as a draft.'), 409);
  if (!draft.scheduledAt) throw new UserError(msg('Choose a day and time.'));
  if (id) {
    if (getPost(db, id).state !== 'draft') throw new UserError(msg('Only a draft can be edited.'), 409);
    db.prepare(`UPDATE social_posts SET content = ?, media = ?, destinations = ?, scheduled_at = ?, row_key = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
      .run(draft.content, JSON.stringify(draft.media), JSON.stringify(draft.destinations), draft.scheduledAt, rowKey(db, draft), id);
    return getPost(db, id);
  }
  const saved = insert(db, draft, 'draft', actor);
  audit(db, actor, 'social.draft', `id ${saved}`);
  return getPost(db, saved);
}

const requireLive = (db: DB) => {
  if (!socialIsLive(db)) throw new UserError(msg('Social posting is off. Connect SmartPost and switch it on under Social, or save a draft.'), 409);
};

/** Schedules one already-approved post at once, through the same checks as a person's would get. Returns its number. */
export function scheduleCopy(db: DB, draft: SocialDraft, actor: string, at: number, detail = 'moved from SmartPost'): number {
  requireLive(db);
  const found = check(db, draft, at);
  if (found.problems.length) throw new UserError(found.problems.map((p) => p.message).join('; '), 409);
  if (waiting(db, rowKey(db, draft))) throw new UserError(msg('Already scheduled'), 409);
  const id = insert(db, draft, 'queued', actor);
  audit(db, actor, 'social.schedule', detail);
  return id;
}

export interface BulkRow {
  row: number;
  draft: SocialDraft;
  /** The saved draft this row came from. It is replaced when the row is scheduled. */
  draftId?: number;
}

const saved = (db: DB, key: string) =>
  Boolean(db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND row_key = ? AND state NOT IN ('failed','cancelled')`).get(key));

/** Saves many drafts at once, or with apply off only says what it would do. Nothing is sent. */
export function saveDrafts(db: DB, rows: BulkRow[], actor: string, at: number, apply: boolean) {
  if (!rows.length || rows.length > 500) throw new UserError(msg('Choose between 1 and 500 posts.'));
  const keys = new Set<string>();
  return transaction(db, () => rows.map(({ row, draft }) => {
    const key = rowKey(db, draft);
    const found = check(db, draft, at);
    // A draft may be unfinished, so what would stop it being scheduled is only a note here.
    const warnings = [...found.problems, ...found.warnings].map((w) => w.message);
    const already = keys.has(key) || saved(db, key);
    keys.add(key);
    if (already) return { row, action: 'skip' as const, reason: msg('Already saved'), warnings, postId: null };
    if (!draft.scheduledAt) return { row, action: 'fail' as const, reason: msg('Choose a day and time.'), warnings, postId: null };
    if (!apply) return { row, action: 'save' as const, reason: '', warnings, postId: null };
    return { row, action: 'done' as const, reason: '', warnings, postId: saveDraft(db, draft, actor).id };
  }));
}

/** Plans every draft whose time is still ahead. Each row is numbered with its draft. */
export function planDrafts(db: DB, actor: string, at: number) {
  const rows = listPosts(db, at + SOONEST_MS).filter((p) => p.state === 'draft').map((p): BulkRow => ({
    row: p.id, draftId: p.id, draft: cleanDraft(p),
  }));
  if (!rows.length) throw new UserError(msg('There are no drafts with a time still ahead.'), 409);
  return planPosts(db, rows, actor, at);
}

const YEAR = 360 * 24 * 3600 * 1000;
/** Drafts with a time ahead, which are still waiting to be made into posts. */
const waitingDrafts = (db: DB, at: number) => listPosts(db, at + SOONEST_MS).filter((p) => p.state === 'draft' && p.scheduledAt <= at + YEAR);

/** Drafts that can only go through SmartPost: none of their accounts has a direct stand-in. */
export function smartpostDrafts(db: DB, at: number): SocialPost[] {
  const known = accounts(db);
  return waitingDrafts(db, at).filter((p) => p.destinations.length > 0 && !p.destinations.some((d) => isDirectAccount(d.accountId)) && 'problem' in retarget(known, p.destinations));
}

/** How far ahead drafts are scheduled by themselves when they go straight out. They are held here, so there is no queue to keep short. */
const DIRECT_WINDOW = 45 * 24 * 3600 * 1000;

/**
 * Schedules the earliest drafts that go straight to the person's own accounts (their own, or a SmartPost account's direct stand-in),
 * with no SmartPost involved and no limit on how many. Returns how many it made. A draft that fails a check is left with the reason on it.
 */
export function fillDirect(db: DB, actor: string, at: number, most = 25): number {
  const known = accounts(db);
  let made = 0;
  for (const d of waitingDrafts(db, at)) {
    if (made >= most || d.scheduledAt > at + DIRECT_WINDOW) break;
    if (!d.destinations.length) continue;
    const mapped = retarget(known, d.destinations);
    if ('problem' in mapped) continue;
    const draft: SocialDraft = { content: d.content, media: d.media, destinations: mapped.destinations, scheduledAt: d.scheduledAt };
    try {
      transaction(db, () => {
        scheduleCopy(db, draft, actor, at);
        db.prepare(`DELETE FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).run(d.id);
      });
      made++;
    } catch (error) {
      const note = msg('Not scheduled automatically: {why}', { why: (error as Error).message });
      if (d.note !== note) db.prepare(`UPDATE social_posts SET note = ? WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).run(note, d.id);
    }
  }
  if (made) audit(db, actor, 'social.autofill', `${made} posts, direct`);
  return made;
}

/**
 * Schedules the earliest draft that fits in `room` posts, through the same preview and checks as a person would.
 * Returns how many posts it used, or 0 when nothing more fits. Drafts that fail a check are left alone, with the reason noted on them.
 * A draft that is too big for the room stops the pass, so a later, smaller one cannot take its place.
 */
export function fillNext(db: DB, actor: string, at: number, room: number): number {
  // Room is SmartPost's, so only drafts that have to go through SmartPost are filled here. The rest go straight out: see fillDirect.
  const drafts = smartpostDrafts(db, at);
  for (const d of drafts) {
    const row: BulkRow = { row: d.id, draftId: d.id, draft: cleanDraft(d) };
    const result = evaluateRows(db, [row], at).results[0]!;
    if (result.action !== 'schedule') {
      // Fails a check, or is a duplicate: say why on the draft and move on.
      const note = result.reason ? msg('Not scheduled automatically: {why}', { why: result.reason }) : '';
      if (d.note !== note) db.prepare(`UPDATE social_posts SET note = ? WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).run(note, d.id);
      continue;
    }
    const needed = d.destinations.length;
    if (needed > room) return 0;
    const plan = planPosts(db, [row], actor, at);
    const done = applyPosts(db, plan.planId, actor, at, d.id);
    return done.some((r) => r.postId) ? needed : 0;
  }
  return 0;
}

/** True when the draft a row came from has since been edited or removed. */
function draftMoved(db: DB, { draft, draftId }: BulkRow): boolean {
  if (!draftId) return false;
  const row = db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).get(draftId);
  return !row || JSON.stringify(cleanDraft(fromRow(row))) !== JSON.stringify(draft);
}

/** Shows what each post would do. One plan covers one post or a whole file of them. */
export function planPosts(db: DB, rows: BulkRow[], actor: string, at: number) {
  requireLive(db);
  if (!rows.length || rows.length > 500) throw new UserError(msg('Choose between 1 and 500 posts.'));
  const evaluate = evaluateRows(db, rows, at);
  return { ...savePlan(db, 'social', rows, evaluate.outcome, actor), rows: evaluate.results };
}

/** Why a change cannot be sent, or nothing if it can. */
function changeProblem(db: DB, remote: number): string {
  if (db.prepare(`SELECT 1 FROM social_posts WHERE workspace_id = ${db.workspace} AND replaces = ? AND state IN ('queued','uploading','sending','unknown','held')`).get(remote)) {
    return msg('A change to this post is not finished. Wait for it, or cancel it first.');
  }
  const own = db.prepare(`SELECT state FROM social_posts WHERE workspace_id = ${db.workspace} AND EXISTS (SELECT 1 FROM json_each(remote_ids) WHERE value = ?)`).get(remote);
  if (own) return own.state === 'scheduled' ? '' : msg('This post can no longer be changed.');
  const theirs = outsideItem(db, remote);
  return theirs?.destinations.every((d) => d.status === 'scheduled') ? '' : msg('This post can no longer be changed.');
}

function evaluateRows(db: DB, rows: BulkRow[], at: number) {
  const keys = new Set<string>();
  const results = rows.map((each) => {
    const { row, draft } = each;
    const found = check(db, draft, at);
    const key = rowKey(db, draft);
    const already = waiting(db, key) || keys.has(key);
    keys.add(key);
    const moved = draftMoved(db, each);
    const locked = draft.replaces ? changeProblem(db, draft.replaces) : '';
    const problems = [...(locked ? [locked] : []), ...found.problems.map((p) => p.message)];
    const action = already || moved ? ('skip' as const) : problems.length ? ('fail' as const) : ('schedule' as const);
    const reason = moved ? msg('This draft changed after the preview') : already ? msg('Already scheduled') : problems.join('; ');
    return { row, action, reason, warnings: found.warnings.map((w) => w.message) };
  });
  // The time the check ran is left out, so a plan stays valid while it is being read.
  return { results, outcome: { accounts: accounts(db), rows: rows.map((r, i) => [r.draft, results[i]!.action, results[i]!.reason]) } };
}

export function applyPosts(db: DB, planId: string, actor: string, at: number, draftId?: number) {
  requireLive(db);
  const done = applyPlan(
    db, planId, (k) => k === 'social', actor,
    (rows: BulkRow[]) => {
      const evaluate = evaluateRows(db, rows, at);
      return { outcome: evaluate.outcome, data: { rows, results: evaluate.results } };
    },
    ({ rows, results }) => {
      const out = results.map((result, i) => {
        if (result.action !== 'schedule') return { ...result, postId: null as number | null };
        const postId = insert(db, rows[i]!.draft, 'queued', actor) as number | null;
        if (rows[i]!.draftId) db.prepare(`DELETE FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).run(rows[i]!.draftId!);
        return { ...result, action: 'done' as const, postId };
      });
      if (draftId && out.some((r) => r.postId)) db.prepare(`DELETE FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ? AND state = 'draft'`).run(draftId);
      return out;
    },
  );
  audit(db, actor, 'social.schedule', `${done.filter((r) => r.postId).length} posts`);
  return done;
}

const remoteIds = (db: DB, id: number): number[] => JSON.parse(db.prepare(`SELECT remote_ids FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)!.remote_ids as string);

/** SmartPost has a change: this row now stands for the post, and the old version is retired. */
export function finishChange(db: DB, id: number, remote: number, ids: number[]): void {
  transaction(db, () => {
    db.prepare(
      `UPDATE social_posts SET state = 'cancelled', note = ?, remote_ids = '[]' WHERE workspace_id = ${db.workspace} AND id != ? AND EXISTS (SELECT 1 FROM json_each(remote_ids) WHERE value = ?)`,
    ).run(msg('Replaced by a change'), id, remote);
    dropOutsideItem(db, remote);
    const post = getPost(db, id);
    const { content, media, destinations, scheduledAt } = post;
    db.prepare(`UPDATE social_posts SET remote_ids = ?, replaces = NULL, row_key = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
      // From here it is an ordinary post, so the same one still cannot be scheduled twice.
      .run(JSON.stringify(ids), rowKey(db, { content, media, destinations, scheduledAt }), id);
  });
}

/** Takes a post that has not reached SmartPost back to a draft, so it can be edited. */
export function unschedule(db: DB, id: number, actor: string): SocialPost {
  const post = getPost(db, id);
  if ((post.state !== 'queued' && post.state !== 'held') || post.replaces) {
    throw new UserError(msg('This post can no longer be changed.'), 409);
  }
  db.prepare(`UPDATE social_posts SET state = 'draft', note = '', tries = 0, not_before = 0, references_ = '[]' WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, 'social.unschedule', `id ${id}`);
  return getPost(db, id);
}

/** Removes a post here, and in SmartPost first if it is already there. */
const isDirectPost = (db: DB, id: number) => db.prepare(`SELECT source FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)?.source === 'direct';

export async function cancelPost(db: DB, id: number, client: SmartPost | null, actor: string, direct?: { box: SecretBox; config: Config }): Promise<void> {
  const post = getPost(db, id);
  if (post.state === 'draft') {
    db.prepare(`DELETE FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
    return;
  }
  if (post.state === 'uploading' || post.state === 'sending') throw new UserError(msg('It is being sent right now. Try again in a moment.'), 409);
  if (post.state === 'unknown') throw new UserError(msg('First decide what happened to this post.'), 409);
  if (post.state === 'published' || post.state === 'partial') throw new UserError(msg('It has been published. Remove it on the network itself.'), 409);
  if (post.state === 'scheduled' && isDirectPost(db, id)) {
    // Facebook may be holding it for its time: take it back first.
    await withdraw(db, direct!.box, direct!.config, id);
  } else if (post.state === 'scheduled') {
    if (!client) throw new UserError(msg('Connect SmartPost to cancel a post that is scheduled there.'), 409);
    for (const remote of remoteIds(db, id)) {
      try {
        await client.cancel(remote);
      } catch (error) {
        // Already gone is as good as cancelled.
        if ((error as { status?: number }).status !== 404) throw new UserError((error as Error).message, 409);
      }
    }
  }
  db.prepare(`UPDATE social_posts SET state = 'cancelled', note = '' WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, 'social.cancel', `id ${id}`);
}

export async function reschedule(db: DB, id: number, when: number, client: SmartPost | null, actor: string, at: number, direct?: { box: SecretBox; config: Config }): Promise<SocialPost> {
  const post = getPost(db, id);
  if (when < at + SOONEST_MS) throw new UserError(msg('Choose a time at least 5 minutes from now.'));
  const draft: SocialDraft = { content: post.content, media: post.media, destinations: post.destinations, scheduledAt: when };
  const key = rowKey(db, draft);
  if (post.state === 'scheduled' && isDirectPost(db, id)) {
    requireLive(db);
    // Take it back from Facebook if it is held there, then it waits again for the new time.
    await withdraw(db, direct!.box, direct!.config, id);
    db.prepare(`UPDATE social_posts SET scheduled_at = ?, row_key = ?, state = 'queued', note = '', tries = 0, not_before = 0, results = '{}' WHERE workspace_id = ${db.workspace} AND id = ?`).run(when, key, id);
  } else if (post.state === 'scheduled') {
    requireLive(db);
    const [remote, ...more] = remoteIds(db, id);
    if (!client || !remote || more.length) throw new UserError(msg('Change the time in SmartPost, or cancel and schedule again.'), 409);
    const refs = JSON.parse(db.prepare(`SELECT references_ FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id)!.references_ as string);
    let ids: number[];
    try {
      ids = await client.replace(remote, remoteBody(draft, refs));
    } catch (error) {
      throw new UserError((error as Error).message, 409);
    }
    db.prepare(`UPDATE social_posts SET scheduled_at = ?, row_key = ?, note = '', check_at = 0, remote_ids = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
      .run(when, key, JSON.stringify(ids), id);
  } else if (post.state === 'held' || post.state === 'queued' || post.state === 'draft') {
    if (post.state === 'held') requireLive(db);
    db.prepare(`UPDATE social_posts SET scheduled_at = ?, row_key = ?, state = ?, note = '', tries = 0, not_before = 0 WHERE workspace_id = ${db.workspace} AND id = ?`)
      .run(when, key, post.state === 'draft' ? 'draft' : 'queued', id);
  } else throw new UserError(msg('This post can no longer be moved.'), 409);
  audit(db, actor, 'social.reschedule', `id ${id}`);
  return getPost(db, id);
}

export const remoteBody = (draft: SocialDraft, references: string[]) => ({
  content: draft.content, state: 'scheduled', scheduledAt: new Date(draft.scheduledAt).toISOString(),
  media: references, destinations: draft.destinations.map(toRemoteDestination),
});

/** A person's decision when it is unclear whether SmartPost has a post. */
export function resolvePost(db: DB, id: number, action: 'found' | 'retry' | 'drop', actor: string): void {
  const post = getPost(db, id);
  if (post.state !== 'unknown') throw new UserError(msg('That post no longer needs a decision.'), 409);
  if (action === 'found' && post.replaces) {
    db.prepare(`UPDATE social_posts SET state = 'scheduled', note = '', check_at = 0 WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
    finishChange(db, id, post.replaces, [post.replaces]);
  } else if (action === 'found') {
    db.prepare(`UPDATE social_posts SET state = 'scheduled', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(msg('Marked as in SmartPost by you. Its status is not tracked here.'), id);
  } else if (action === 'retry') {
    requireLive(db);
    db.prepare(`UPDATE social_posts SET state = 'queued', note = '', tries = 0, not_before = 0 WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  } else if (action === 'drop') {
    db.prepare(`UPDATE social_posts SET state = 'cancelled', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(msg('You chose not to resend'), id);
  } else throw new UserError(msg('Unknown choice.'));
  audit(db, actor, `social.resolve.${action}`, `id ${id}`);
}

/**
 * A post that failed or is on hold because it was routed through SmartPost is sent again through the person's own accounts.
 * It keeps its time when that is still ahead, otherwise it takes the next open one. If X would refuse the words it is saved as a
 * draft instead, with the real length, so the person can shorten them.
 */
/** Asks again for the accounts of a direct post that failed, leaving the ones that went out alone. */
export function retryFailed(db: DB, id: number, actor: string, at: number): SocialPost {
  const post = getPost(db, id);
  if (!['failed', 'partial'].includes(post.state)) throw new UserError(msg('Only a post with accounts that failed can be tried again.'), 409);
  const failed = db.prepare("SELECT account_id FROM social_direct WHERE post_id = ? AND state = 'failed'").all(id);
  if (!failed.length) throw new UserError(msg('Only a post with accounts that failed can be tried again.'), 409);
  transaction(db, () => {
    // Nothing is live for a failed account, so it starts over. A time long past would be refused as too late, so it moves to now.
    db.prepare("UPDATE social_direct SET state = 'pending', error = '', tries = 0, due_at = ?, remote_id = '', container = '' WHERE post_id = ? AND state = 'failed'").run(at, id);
    db.prepare(`UPDATE social_posts SET state = 'scheduled', note = '', scheduled_at = MAX(scheduled_at, ?) WHERE workspace_id = ${db.workspace} AND id = ?`).run(at, id);
  });
  settlePost(db, id);
  audit(db, actor, 'social.retry', `id ${id}`);
  return getPost(db, id);
}

export function sendThroughOwn(db: DB, id: number, actor: string, at: number): { action: 'scheduled' | 'draft'; postId: number; note: string } {
  const post = getPost(db, id);
  const row = db.prepare(`SELECT source FROM social_posts WHERE workspace_id = ${db.workspace} AND id = ?`).get(id);
  if (row?.source !== 'smartpost' || !['failed', 'held', 'partial'].includes(post.state)) throw new UserError(msg('Only a failed or held post that was routed through SmartPost can be sent this way.'), 409);
  if (remoteIds(db, id).length) throw new UserError(msg('This post has a number in SmartPost. Check it there first.'), 409);
  const known = accounts(db);
  const mapped = retarget(known, post.destinations);
  if ('problem' in mapped) throw new UserError(mapped.problem, 409);
  if (mapped.destinations.some((d) => isDirectAccount(d.accountId) === false)) throw new UserError(msg('No account connected directly stands in for one of this post\'s accounts.'), 409);
  const draft: SocialDraft = { content: post.content, media: post.media, destinations: mapped.destinations, scheduledAt: post.scheduledAt };
  if (draft.scheduledAt < at + 10 * 60_000) draft.scheduledAt = Math.ceil((at + 10 * 60_000) / (5 * 60_000)) * (5 * 60_000);
  const xLength = [...(mapped.destinations.find((d) => known.find((a) => a.id === d.accountId)?.platform === 'x')?.caption?.trim() || post.content)].length;
  const hasX = mapped.destinations.some((d) => known.find((a) => a.id === d.accountId)?.platform === 'x');
  let result: { action: 'scheduled' | 'draft'; postId: number; note: string };
  if (hasX && xLength > 280) {
    const note = msg('This is {length} characters long and X takes {limit}. Shorten the words, then schedule it.', { length: xLength, limit: 280 });
    const draftId = insert(db, draft, 'draft', actor);
    db.prepare(`UPDATE social_posts SET note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(note, draftId);
    result = { action: 'draft', postId: draftId, note };
  } else {
    result = { action: 'scheduled', postId: scheduleCopy(db, draft, actor, at), note: '' };
  }
  db.prepare(`UPDATE social_posts SET state = 'cancelled', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(msg('Sent through your own accounts instead'), id);
  audit(db, actor, 'social.own', `id ${id}`);
  return result;
}
