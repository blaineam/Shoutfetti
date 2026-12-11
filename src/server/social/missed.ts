// Posts whose time went by without Shoutfetti sending them: found, moved to the next open time, and the owner told.
import { msg } from '../../shared/i18n/core.ts';
import type { MissedPost, SocialDraft } from '../../shared/social.ts';
import { audit, type DB } from '../db.ts';
import { emailSettings, serverLogin } from '../email/settings.ts';
import { sendMail, type Outgoing } from '../email/transport.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { wakeConfig } from '../texting/phone-wake.ts';
import { dueFor, MISSED_LIKE, settlePost } from './direct.ts';
import { getPost, rowKey, check } from './posts.ts';
import { accounts, read, write } from './settings.ts';

const MINUTE = 60_000;
const STEP = 5 * MINUTE;
/** The soonest a moved post may go, and the space kept around another post on the same account. */
const LEAD = 10 * MINUTE;
const GAP = 30 * MINUTE;
const LOOK_AHEAD = 30 * 24 * 60 * MINUTE;

const IDS = `SELECT p.id FROM social_posts p WHERE p.workspace_id = ? AND p.source = 'direct' AND (
  (p.state = 'held' AND p.note LIKE 'Its time passed%')
  OR (p.state IN ('failed','partial') AND EXISTS (SELECT 1 FROM social_direct d WHERE d.post_id = p.id AND d.state = 'failed' AND d.error LIKE 'Its time passed%'))
) ORDER BY p.scheduled_at, p.id`;

/** The soonest time after `at` that is far enough ahead, passes the post's own checks, and is not close to another post on its accounts. */
export function nextSlot(db: DB, postId: number, at: number): number {
  const post = getPost(db, postId);
  const mine = new Set(post.destinations.map((d) => d.accountId));
  const busy = db.prepare("SELECT scheduled_at, destinations FROM social_posts WHERE id != ? AND workspace_id = ? AND state IN ('queued','scheduled','held')").all(postId, db.workspace)
    .filter((r) => (JSON.parse(r.destinations as string) as Array<{ accountId: number }>).some((d) => mine.has(d.accountId)))
    .map((r) => Number(r.scheduled_at));
  const draft = (scheduledAt: number): SocialDraft => ({ content: post.content, media: post.media, destinations: post.destinations, scheduledAt });
  for (let slot = Math.ceil((at + LEAD) / STEP) * STEP; slot < at + LOOK_AHEAD; slot += STEP) {
    if (busy.some((t) => Math.abs(t - slot) < GAP)) continue;
    // Only the time rules can differ between slots, so a post that is wrong in another way is not held up here.
    const problems = check(db, draft(slot), at).problems.filter((p) => /minutes from now|within a year/.test(p.message));
    if (!problems.length) return slot;
  }
  throw new UserError(msg('No open time was found in the next 30 days.'), 409);
}

export function missedPosts(db: DB, at: number): MissedPost[] {
  return db.prepare(IDS).all(db.workspace).flatMap((r): MissedPost[] => {
    const post = getPost(db, Number(r.id));
    const reason = post.state === 'held' ? post.note
      : String(db.prepare("SELECT error FROM social_direct WHERE post_id = ? AND state = 'failed' AND error LIKE ? LIMIT 1").get(post.id, MISSED_LIKE)?.error ?? '');
    try {
      return [{ id: post.id, scheduledAt: post.scheduledAt, reason, accountIds: post.destinations.map((d) => d.accountId), suggestedAt: nextSlot(db, post.id, at) }];
    } catch {
      return [];
    }
  });
}

/** Moves one missed post to the next open time. Accounts that already published stay as they are. */
export function rescheduleMissed(db: DB, id: number, actor: string, at: number): MissedPost[] {
  if (!db.prepare(IDS).all(db.workspace).some((r) => Number(r.id) === id)) throw new UserError(msg('This post was not missed, or has already been moved.'), 409);
  const post = getPost(db, id);
  const slot = nextSlot(db, id, at);
  const key = rowKey(db, { content: post.content, media: post.media, destinations: post.destinations, scheduledAt: slot });
  if (post.state === 'held') {
    db.prepare(`UPDATE social_posts SET scheduled_at = ?, row_key = ?, state = 'queued', note = '', tries = 0, not_before = 0 WHERE workspace_id = ${db.workspace} AND id = ?`).run(slot, key, id);
  } else {
    const known = accounts(db);
    for (const d of post.destinations) {
      const row = db.prepare("SELECT 1 FROM social_direct WHERE post_id = ? AND account_id = ? AND state = 'failed' AND error LIKE ?").get(id, d.accountId, MISSED_LIKE);
      if (!row) continue;
      db.prepare("UPDATE social_direct SET state = 'pending', error = '', tries = 0, container = '', due_at = ? WHERE post_id = ? AND account_id = ?")
        .run(dueFor(known.find((a) => a.id === d.accountId)?.platform ?? '', d, slot, at), id, d.accountId);
    }
    db.prepare(`UPDATE social_posts SET scheduled_at = ?, row_key = ?, state = 'scheduled', note = '' WHERE workspace_id = ${db.workspace} AND id = ?`).run(slot, key, id);
    settlePost(db, id);
  }
  audit(db, actor, 'social.missed.reschedule', `id ${id}`);
  return missedPosts(db, at);
}

export function rescheduleAllMissed(db: DB, actor: string, at: number): number {
  let moved = 0;
  for (const r of db.prepare(IDS).all(db.workspace)) {
    try {
      rescheduleMissed(db, Number(r.id), actor, at);
      moved++;
    } catch {
      // One that cannot be moved is left for a person; the rest still go.
    }
  }
  return moved;
}

export interface MissedMail {
  db: DB;
  box: SecretBox;
  clock: () => number;
  send?: (server: NonNullable<ReturnType<typeof serverLogin>>, message: Outgoing) => Promise<void>;
}

/** Tells the owner, once for each missed post, through the mail server and address already set up for the iPhone wake-up. */
const looked = new WeakMap<DB, number>();

export async function notifyMissed(ctx: MissedMail): Promise<number> {
  const { db, box, clock } = ctx;
  // Looking costs a little, so once a minute is plenty.
  if (clock() - (looked.get(db) ?? 0) < MINUTE) return 0;
  looked.set(db, clock());
  const told = new Set(read<number[]>(db, 'missedTold', []));
  const fresh = missedPosts(db, clock()).filter((m) => !told.has(m.id));
  if (!fresh.length) return 0;
  const to = wakeConfig(db);
  const server = serverLogin(db, box, 'smtp');
  if (!to || !server || !emailSettings(db)) return 0;
  const text = msg('{count} post(s) missed their time because Shoutfetti could not send them. Open Social to move them to the next open time.', { count: fresh.length });
  await (ctx.send ?? sendMail)(server, { from: { name: 'Shoutfetti', address: to.from }, to: to.address, subject: msg('Shoutfetti: posts were missed'), text, html: `<p>${text}</p>`, headers: { 'Auto-Submitted': 'auto-generated' } });
  write(db, 'missedTold', [...told, ...fresh.map((m) => m.id)].slice(-500));
  return fresh.length;
}

export interface Downtime { from: number; to: number }
/** A gap this long between one look and the next means Shoutfetti was not running. */
const GAP_MS = 10 * MINUTE;

/** Remembers that Shoutfetti is running, at most once a minute. */
export function noteBeat(db: DB, at: number): void {
  if (at - read<number>(db, 'beat', 0) >= MINUTE) write(db, 'beat', at);
}

/** Called when Shoutfetti starts: if it was last seen long ago, the gap is kept so the person can be told. */
export function noteStart(db: DB, at: number): void {
  const last = read<number>(db, 'beat', 0);
  if (last && at - last > GAP_MS) write(db, 'downtimes', [...read<Downtime[]>(db, 'downtimes', []), { from: last, to: at }].slice(-20));
  write(db, 'beat', at);
}

/** Times Shoutfetti was off in the last few days, newest last. */
export const recentDowntime = (db: DB, at: number, days = 3): Downtime[] =>
  read<Downtime[]>(db, 'downtimes', []).filter((d) => d.to > at - days * 24 * 60 * MINUTE);
