// Several accounts on one platform (X, YouTube, TikTok). The developer app (its keys) is shared; each account has its own sign-in.
import { msg } from '../../shared/i18n/core.ts';
import type { DB } from '../db.ts';
import { read, write } from './settings.ts';

/** Every account saved under `key`. The first version kept one account under `key` alone, so that is read once and moved. */
export function accountsOf<A extends { id: number }>(db: DB, key: string): A[] {
  const list = read<A[] | null>(db, `${key}s`, null);
  if (list) return list;
  const legacy = read<A | null>(db, key, null);
  const moved = legacy ? [legacy] : [];
  if (legacy) {
    write(db, `${key}s`, moved);
    db.prepare('DELETE FROM social WHERE key = ?').run(key);
  }
  return moved;
}

export const putAccounts = <A extends { id: number }>(db: DB, key: string, list: A[]): void => write(db, `${key}s`, list);

/** Adds the account, or replaces it when this person is already connected (signing in again). */
export function upsertAccount<A extends { id: number }>(db: DB, key: string, account: A): void {
  const list = accountsOf<A>(db, key);
  const at = list.findIndex((a) => a.id === account.id);
  if (at >= 0) list[at] = account;
  else list.push(account);
  putAccounts(db, key, list);
}

/** One account found by id, else the first. */
export const pickAccount = <A extends { id: number }>(list: A[], id?: number): A | null => (id === undefined ? list[0] : list.find((a) => a.id === id)) ?? null;

/** Replaces one account's saved details (renewed tokens, a reconnect mark). */
export function updateAccount<A extends { id: number }>(db: DB, key: string, id: number, change: (a: A) => A): void {
  putAccounts(db, key, accountsOf<A>(db, key).map((a) => (a.id === id ? change(a) : a)));
}

/** Posts waiting for these accounts are held, so nothing is posted later without a fresh yes. */
export function holdPostsFor(db: DB, ids: number[], note: string): void {
  if (!ids.length) return;
  for (const post of db.prepare(`SELECT id, destinations FROM social_posts WHERE workspace_id = ${db.workspace} AND source = 'direct' AND state IN ('queued','uploading')`).all()) {
    if ((JSON.parse(String(post.destinations)) as Array<{ accountId: number }>).some((d) => ids.includes(d.accountId))) {
      db.prepare(`UPDATE social_posts SET state = 'held', note = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(note, post.id as number);
    }
  }
}

export { msg };
