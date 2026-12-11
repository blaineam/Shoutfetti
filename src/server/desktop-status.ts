// What the desktop shell asks for: is anything waiting that needs the person, and when is the next thing due.
import type { DB } from './db.ts';
import type { DesktopStatus } from './desktop.ts';

export function desktopStatus(db: DB, at: number): DesktopStatus {
  const missed = Number(db.prepare(
    `SELECT count(*) AS n FROM social_posts p WHERE p.workspace_id = ${db.workspace} AND p.source = 'direct' AND (
       (p.state = 'held' AND p.note LIKE 'Its time passed%')
       OR (p.state IN ('failed','partial') AND EXISTS (SELECT 1 FROM social_direct d WHERE d.post_id = p.id AND d.state = 'failed' AND d.error LIKE 'Its time passed%')))`,
  ).get()!.n);
  const post = db.prepare(`SELECT min(scheduled_at) AS t FROM social_posts WHERE workspace_id = ${db.workspace} AND state IN ('queued','scheduled','uploading','sending') AND scheduled_at > ?`).get(at - 3600_000)?.t;
  const text = db.prepare("SELECT min(not_before) AS t FROM outbox WHERE status = 'queued' AND not_before > ?").get(at - 3600_000)?.t;
  const mail = db.prepare("SELECT min(not_before) AS t FROM email_outbox WHERE status = 'queued' AND not_before > ?").get(at - 3600_000)?.t;
  const times = [post, text, mail].filter((t): t is number => typeof t === 'number' || typeof t === 'bigint').map(Number);
  return { locked: false, missed, nextDue: times.length ? Math.min(...times) : null };
}
