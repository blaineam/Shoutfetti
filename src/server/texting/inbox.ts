import type { InboxMessage } from '../../shared/texting.ts';
import { displayName, getContact, optOut } from '../contacts.ts';
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { msg } from '../../shared/i18n/core.ts';
import { isShown } from './public-media.ts';

const KEEP_PICTURES_MS = 90 * 24 * 3600 * 1000;

export function listInbox(db: DB): InboxMessage[] {
  const media = db.prepare('SELECT id FROM inbox_media WHERE inbox_id = ?');
  return db.prepare(
    `SELECT i.*, coalesce(c.sms_hold, '') AS hold FROM inbox i LEFT JOIN contacts c ON c.id = i.contact_id AND c.workspace_id = ${db.workspace}
      ORDER BY i.at DESC, i.id DESC LIMIT 200`,
  ).all().map((r) => ({
    id: Number(r.id), fromPhone: r.from_phone as string, contactId: (r.contact_id as number | null) ?? null,
    name: r.contact_id ? displayName(getContact(db, Number(r.contact_id))) : '', body: r.body as string,
    pictures: Number(r.pictures), mediaIds: media.all(r.id as number).map((m) => Number(m.id)),
    keyword: r.keyword as string, flagged: Boolean(r.flagged), held: Boolean(r.hold), read: Boolean(r.read), at: Number(r.at),
  }));
}

export const markRead = (db: DB) => db.exec('UPDATE inbox SET read = 1');

/** The owner's review of a message that sounded like a request to stop. */
export function reviewHold(db: DB, contactId: number, decision: 'opt_out' | 'keep', actor: string): void {
  if (decision !== 'opt_out' && decision !== 'keep') throw new UserError(msg('Unknown choice.'));
  getContact(db, contactId);
  transaction(db, () => {
    if (decision === 'opt_out') optOut(db, contactId, 'sms', msg('asked in a text message'), actor);
    db.prepare("UPDATE contacts SET sms_hold = '' WHERE id = ? AND workspace_id = ?").run(contactId, db.workspace);
  });
  audit(db, actor, `hold.${decision}`, `contact ${contactId}`);
}

export function inboxPicture(db: DB, id: number): { type: string; data: Uint8Array } {
  const row = db.prepare('SELECT type, data FROM inbox_media WHERE id = ?').get(id);
  if (!row) throw new UserError(msg('That picture is no longer kept.'), 404);
  return { type: isShown(row.type) ? row.type : 'application/octet-stream', data: row.data as Uint8Array };
}

export function purgeOld(db: DB, at: number): void {
  db.prepare('DELETE FROM inbox_media WHERE inbox_id IN (SELECT id FROM inbox WHERE at < ?)').run(at - KEEP_PICTURES_MS);
  db.prepare('DELETE FROM public_media WHERE expires_at < ?').run(at);
  db.prepare('DELETE FROM signups WHERE at < ?').run(at - 30 * 24 * 3600 * 1000);
  db.prepare('DELETE FROM signup_attempts WHERE at < ?').run(at - 31 * 24 * 3600 * 1000);
}
