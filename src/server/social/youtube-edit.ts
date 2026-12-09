// YouTube posts waiting for their time can still have their title and made-for-kids answer changed: nothing is on YouTube yet.
import { msg } from '../../shared/i18n/core.ts';
import { WORKSPACE } from '../contacts.ts';
import { audit, type DB } from '../db.ts';
import { UserError } from '../normalize.ts';
import { getPost } from './posts.ts';
import { accounts } from './settings.ts';

export interface WaitingVideo {
  postId: number;
  accountId: number;
  account: string;
  scheduledAt: number;
  content: string;
  title: string;
  madeForKids: boolean | null;
}

/** Whether the account's video has not been sent yet, so it can still be changed. */
const open = (db: DB, postId: number, accountId: number) => {
  const row = db.prepare('SELECT state FROM social_direct WHERE post_id = ? AND account_id = ?').get(postId, accountId);
  return !row || row.state === 'pending';
};

export function waitingVideos(db: DB): WaitingVideo[] {
  const known = accounts(db);
  const rows = db.prepare("SELECT id FROM social_posts WHERE workspace_id = ? AND source = 'direct' AND state IN ('queued','scheduled','held') ORDER BY scheduled_at, id").all(WORKSPACE);
  return rows.flatMap((r) => {
    const post = getPost(db, Number(r.id));
    return post.destinations.flatMap((d): WaitingVideo[] => {
      const account = known.find((a) => a.id === d.accountId);
      if (account?.platform !== 'youtube' || !open(db, post.id, d.accountId)) return [];
      return [{ postId: post.id, accountId: d.accountId, account: account.name, scheduledAt: post.scheduledAt, content: post.content.slice(0, 160), title: d.youTubeTitle ?? '', madeForKids: typeof d.youTubeMadeForKids === 'boolean' ? d.youTubeMadeForKids : null }];
    });
  });
}

export function editVideo(db: DB, postId: number, accountId: number, change: { title?: unknown; madeForKids?: unknown }, actor: string): WaitingVideo[] {
  const post = getPost(db, postId);
  const index = post.destinations.findIndex((d) => d.accountId === accountId);
  const found = waitingVideos(db).some((w) => w.postId === postId && w.accountId === accountId);
  if (index < 0 || !found) throw new UserError(msg('This video can no longer be changed here.'), 409);
  const destinations = post.destinations.map((d) => ({ ...d }));
  if (change.title !== undefined) {
    const title = String(change.title).replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!title) throw new UserError(msg('YouTube needs a title.'));
    destinations[index]!.youTubeTitle = title;
  }
  if (change.madeForKids !== undefined) {
    if (typeof change.madeForKids !== 'boolean') throw new UserError(msg('Say whether this video is made for kids.'));
    destinations[index]!.youTubeMadeForKids = change.madeForKids;
  }
  db.prepare('UPDATE social_posts SET destinations = ? WHERE id = ?').run(JSON.stringify(destinations), postId);
  audit(db, actor, 'social.youtube.edit', `id ${postId}`);
  return waitingVideos(db);
}

/** One answer for every video still waiting. */
export function setAllKids(db: DB, madeForKids: unknown, actor: string): WaitingVideo[] {
  if (typeof madeForKids !== 'boolean') throw new UserError(msg('Say whether this video is made for kids.'));
  for (const w of waitingVideos(db)) editVideo(db, w.postId, w.accountId, { madeForKids }, actor);
  return waitingVideos(db);
}
