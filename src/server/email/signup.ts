import { msg } from '../../shared/i18n/core.ts';
// Email sign-ups are confirmed by a link, which proves the person can read that address.
import { addTags, confirmEmailOptIn, emptyFields, insertContact, isSuppressed, markPending } from '../contacts.ts';
import { audit, type DB, transaction } from '../db.ts';
import { normalizeFields } from '../contacts.ts';
import { fillBlanks, linkedContact, remember } from '../signup-details.ts';
import { newRef } from './ref.ts';
import type { EmailContext } from './context.ts';
import { isBounced } from './events.ts';
import { emailIsLive } from './sender.ts';
import { makeToken, openToken } from './tokens.ts';

const DAY = 24 * 3600 * 1000;
export const CONFIRM_WINDOW_MS = 7 * DAY;
export const EMAIL_FORM_LIMITS = { perAddressPerDay: 1, perAddressPerMonth: 3, everyonePerDay: 50 } as const;

/** Records a request from the web form and, if allowed, queues the confirmation. Call in a transaction. */
export type OptInRequest = 'asked' | 'stopped' | 'already' | 'limited' | 'not_sending' | 'bounced';

export function requestEmailOptIn(
  ctx: EmailContext, address: string, details: Record<string, string>, wording: string, everyonePerDay: number = EMAIL_FORM_LIMITS.everyonePerDay,
): OptInRequest {
  const { db, config, clock } = ctx;
  const now = clock();
  // Someone who unsubscribed is never emailed because of a form that anyone can fill in.
  if (isSuppressed(db, 'email', address)) return 'stopped';
  const count = (sql: string, ...args: Array<string | number>) => Number(db.prepare(sql).get(...args)!.n);
  if (count(`SELECT count(*) AS n FROM contacts WHERE workspace_id = ${db.workspace} AND email = ? AND email_status = 'opted_in'`, address)) return 'already';
  const live = emailIsLive(db);
  if (live) {
    const attempts = 'SELECT count(*) AS n FROM email_signup_attempts WHERE';
    if (count(`${attempts} email = ? AND at > ?`, address, now - DAY) >= EMAIL_FORM_LIMITS.perAddressPerDay) return 'limited';
    if (count(`${attempts} email = ? AND at > ?`, address, now - 30 * DAY) >= EMAIL_FORM_LIMITS.perAddressPerMonth) return 'limited';
    if (count(`${attempts} at > ?`, now - DAY) >= everyonePerDay) return 'limited';
  }
  db.prepare(
    `INSERT INTO email_signups (email, wording, details, at) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET wording = excluded.wording, details = excluded.details, at = excluded.at`,
  ).run(address, wording, JSON.stringify(details), now);
  for (const row of db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND email = ?').all(db.workspace, address)) {
    markPending(db, Number(row.id), 'email', msg('web sign-up'), wording);
  }
  // A bouncing address gets no more mail until someone fixes it.
  if (!live) return 'not_sending';
  if (isBounced(db, address)) return 'bounced';
  db.prepare('INSERT INTO email_signup_attempts (email, at) VALUES (?, ?)').run(address, now);
  const url = `${config.publicOrigin}/c/${makeToken(db, { purpose: 'confirm', address, at: now })}`;
  db.prepare("INSERT INTO email_outbox (kind, to_email, ref, subject, body, status, queued_at) VALUES ('confirm', ?, ?, ?, ?, 'queued', ?)")
    .run(address, newRef(), 'Please confirm your email', url, now);
  return 'asked';
}

/** What a confirmation link is about, or null if it can no longer be used. */
export function pendingConfirmation(db: DB, text: string, now: number) {
  const token = openToken(db, text, 'confirm');
  if (!token || now - token.at > CONFIRM_WINDOW_MS) return null;
  const request = db.prepare('SELECT * FROM email_signups WHERE email = ?').get(token.address);
  if (!request) return null;
  const stopped = db.prepare(`SELECT at FROM suppressions WHERE workspace_id = ${db.workspace} AND channel = 'email' AND address = ?`).get(token.address);
  // An unsubscribe after the request wins over an older link.
  if (stopped && Date.parse(stopped.at as string) >= token.at) return null;
  return { address: token.address, request };
}

export function confirmEmail(db: DB, text: string, now: number): boolean {
  const done = transaction(db, () => {
    const found = pendingConfirmation(db, text, now);
    if (!found) return false;
    const { address, request } = found;
    const details = JSON.parse(request.details as string) as Record<string, string>;
    let ids = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND email = ?').all(db.workspace, address).map((r) => Number(r.id));
    if (!ids.length) {
      const linked = linkedContact(db, details.submission);
      if (linked && !linked.email) {
        fillBlanks(db, linked.id, { email: address });
        ids = [linked.id];
      } else ids = [insertContact(db, normalizeFields(db, { ...emptyFields(), email: address }), 'customer')];
    }
    for (const id of ids) {
      fillBlanks(db, id, { firstName: details.firstName, lastName: details.lastName, birthday: details.birthday, language: details.language });
      // A sign-up that came through the public API or the chat says where, and when the person was shown the wording.
      const from = details.source ? ` Asked on ${details.askedAt || 'an unknown date'} at ${details.source}.${details.proof ? ` ${details.proof}.` : ''}` : '';
      confirmEmailOptIn(db, id, details.source ? msg('website sign-up + confirmation link') : msg('web sign-up + confirmation link'), request.wording as string,
        `Confirm button pressed ${new Date(now).toISOString()} from the link sent to ${address}.${from}`);
      if (details.tags) addTags(db, id, details.tags.split('\n'));
    }
    remember(db, details.submission, ids[0]!);
    db.prepare('DELETE FROM email_signups WHERE email = ?').run(address);
    return true;
  });
  if (done) audit(db, 'customer', 'consent.email.opted_in');
  return done;
}
