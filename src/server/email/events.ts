// What happens when someone unsubscribes, an address bounces or someone reports spam.
import type { EmailNotice } from '../../shared/email.ts';
import { displayName, getContact, optOut, suppress } from '../contacts.ts';
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import { read, write } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

const contactsWith = (db: DB, address: string): number[] =>
  db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND email = ?').all(db.workspace, address).map((r) => Number(r.id));

export function notice(db: DB, address: string, kind: EmailNotice['kind'], detail: string, at: number): void {
  db.prepare('INSERT INTO email_notices (address, contact_id, kind, detail, at) VALUES (?, ?, ?, ?, ?)')
    .run(address, contactsWith(db, address)[0] ?? null, kind, detail.slice(0, 300), at);
}

/** True the first time a report is seen. */
export const firstTime = (db: DB, key: string, at: number): boolean =>
  db.prepare('INSERT OR IGNORE INTO seen_mail (key, at) VALUES (?, ?)').run(key.slice(0, 300), at).changes === 1;

/** Call inside a transaction, or use unsubscribeNow. */
export function unsubscribe(db: DB, address: string, how: string, at: number, kind: 'unsubscribed' | 'complaint' = 'unsubscribed'): void {
  const already = Boolean(db.prepare(`SELECT 1 FROM suppressions WHERE workspace_id = ${db.workspace} AND channel = 'email' AND address = ?`).get(address));
  const when = new Date(at).toISOString();
  suppress(db, 'email', address, when);
  for (const id of contactsWith(db, address)) optOut(db, id, 'email', how, 'customer', '', when);
  db.prepare('DELETE FROM email_signups WHERE email = ? AND at <= ?').run(address, at);
  db.prepare("UPDATE email_outbox SET status = 'cancelled', reason = 'Unsubscribed' WHERE to_email = ? AND status = 'queued'").run(address);
  if (!already || kind === 'complaint') {
    notice(db, address, kind, how, at);
    checkEmailHealth(db, address);
  }
}

export function unsubscribeNow(db: DB, address: string, how: string, at: number): void {
  transaction(db, () => unsubscribe(db, address, how, at));
  audit(db, 'customer', 'consent.email.opted_out', how);
}

/** Call inside a transaction. A temporary problem is only noted. */
export function bounce(db: DB, address: string, permanent: boolean, detail: string, at: number): void {
  if (!permanent) {
    notice(db, address, 'problem', msg('Temporary delivery problem: {detail}', { detail: detail }), at);
    return;
  }
  const known = db.prepare('SELECT 1 FROM email_bounces WHERE address = ?').get(address);
  db.prepare('INSERT OR REPLACE INTO email_bounces (address, detail, at) VALUES (?, ?, ?)').run(address, detail.slice(0, 300), at);
  db.prepare("UPDATE contacts SET email_status = 'undeliverable' WHERE workspace_id = ? AND email = ? AND email_status IN ('opted_in','pending','unknown')")
    .run(db.workspace, address);
  db.prepare("UPDATE email_outbox SET status = 'bounced', reason = ? WHERE to_email = ? AND status = 'sent' AND attempted_at > ?")
    .run(detail.slice(0, 300), address, at - 14 * 24 * 3600 * 1000);
  db.prepare("UPDATE email_outbox SET status = 'cancelled', reason = 'That address bounces' WHERE to_email = ? AND status = 'queued'").run(address);
  if (!known) {
    notice(db, address, 'bounced', detail, at);
    checkEmailHealth(db, address);
  }
}

export const isBounced = (db: DB, address: string) =>
  Boolean(db.prepare('SELECT 1 FROM email_bounces WHERE address = ?').get(address));

export function holdEmailRun(db: DB, runId: number, state: 'paused' | 'held', note: string): void {
  db.prepare("UPDATE runs SET state = ?, note = ? WHERE id = ? AND kind = 'email' AND state IN ('scheduled','sending','paused','held')")
    .run(state, note, runId);
}

/** Pauses an unfinished send that reached this address if its results are going badly. */
export function checkEmailHealth(db: DB, address: string): void {
  const runs = db.prepare(
    `SELECT DISTINCT o.run_id AS id FROM email_outbox o JOIN runs r ON r.id = o.run_id
      WHERE o.to_email = ? AND r.state IN ('scheduled','sending','done')`,
  ).all(address);
  for (const { id } of runs) checkRun(db, Number(id));
}

export function checkRun(db: DB, runId: number): void {
  const counts = db.prepare(
    `SELECT count(*) FILTER (WHERE status IN ('sent','bounced')) AS sent,
       count(*) FILTER (WHERE status = 'bounced') AS bounced,
       count(*) FILTER (WHERE status IN ('sent','bounced') AND EXISTS
         (SELECT 1 FROM email_notices n WHERE n.address = o.to_email AND n.kind = 'complaint')) AS complaints,
       count(*) FILTER (WHERE status IN ('sent','bounced') AND EXISTS
         (SELECT 1 FROM email_notices n WHERE n.address = o.to_email AND n.kind = 'unsubscribed')) AS left_list
     FROM email_outbox o WHERE run_id = ?`,
  ).get(runId)!;
  const sent = Number(counts.sent);
  const trip: Array<[boolean, string, string]> = [
    [Number(counts.complaints) >= 2, 'complaints', msg('people reported it as spam')],
    [Number(counts.bounced) >= Math.max(3, Math.ceil(sent * 0.05)), 'bounces', msg('addresses bounced')],
    [Number(counts.left_list) >= Math.max(5, Math.ceil(sent * 0.1)), 'unsubscribes', msg('people unsubscribed')],
  ];
  const recent = db.prepare(
    "SELECT status FROM email_outbox WHERE run_id = ? AND status IN ('sent','bounced','failed') ORDER BY attempted_at DESC, id DESC LIMIT 10",
  ).all(runId);
  if (recent.filter((r) => r.status === 'failed').length >= 5) {
    holdEmailRun(db, runId, 'paused', msg('Paused: many recent emails failed. Check why before continuing.'));
  }
  for (const [tripped, key, words] of trip) {
    // Each kind of warning pauses a send once; continuing after reading it is the owner's call.
    if (!tripped || read(db, `warned-${runId}-${key}`, false)) continue;
    write(db, `warned-${runId}-${key}`, true);
    holdEmailRun(db, runId, 'paused', msg('Paused: several {words}. Check before continuing.', { words: words }));
  }
}

export function listNotices(db: DB): EmailNotice[] {
  return db.prepare(
    `SELECT n.*, coalesce(c.email_hold, '') AS hold FROM email_notices n LEFT JOIN contacts c ON c.id = n.contact_id AND c.workspace_id = ${db.workspace}
      ORDER BY n.at DESC, n.id DESC LIMIT 200`,
  ).all().map((r) => ({
    id: Number(r.id), address: r.address as string, contactId: (r.contact_id as number | null) ?? null,
    name: r.contact_id ? displayName(getContact(db, Number(r.contact_id))) : '', kind: r.kind as EmailNotice['kind'],
    detail: r.detail as string, held: r.kind === 'review' && Boolean(r.hold), read: Boolean(r.read), at: Number(r.at),
  }));
}

export function reviewEmailHold(db: DB, contactId: number, decision: 'opt_out' | 'keep', actor: string): void {
  if (decision !== 'opt_out' && decision !== 'keep') throw new UserError(msg('Unknown choice.'));
  getContact(db, contactId);
  transaction(db, () => {
    if (decision === 'opt_out') optOut(db, contactId, 'email', msg('asked in an email reply'), actor);
    db.prepare(`UPDATE contacts SET email_hold = '' WHERE workspace_id = ${db.workspace} AND id = ?`).run(contactId);
  });
  audit(db, actor, `email.hold.${decision}`, msg('contact {contactId}', { contactId: contactId }));
}
