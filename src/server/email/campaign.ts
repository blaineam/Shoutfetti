// Starting email campaigns, test messages and decisions about unclear sends.
import type { SendOptions } from '../../shared/texting.ts';
import { getCampaign, outcomeOf, previewCampaign, valuesOf } from '../campaigns.ts';
import { getContact } from '../contacts.ts';
import { audit, type DB, now } from '../db.ts';
import { UserError } from '../normalize.ts';
import { applyPlan } from '../plans.ts';
import { refuseCloudRetry } from '../edge/cloud.ts';
import { emailFooterProblem } from './eligibility.ts';
import { newRef } from './ref.ts';
import { emailIsLive } from './sender.ts';
import { emailSettings, read } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

export const requireEmailLive = (db: DB) => {
  if (!emailIsLive(db)) throw new UserError(msg('Real email is switched off. Turn it on under Inbox > Email setup, or record a practice send.'), 409);
};

/** True when the owner switched on sending email from the Cloudflare Worker and the Worker has the mail server's sign-in. */
const sendsFromCloud = (db: DB): boolean => emailSettings(db).cloudSending && read(db, 'cloudReady', false);

const whole = (value: unknown, max: number) => Math.min(max, Math.max(0, Math.trunc(Number(value) || 0)));

export function startEmailSend(db: DB, campaignId: number, planId: string, options: SendOptions, actor: string, at: number) {
  requireEmailLive(db);
  const sendAt = Number(options.sendAt) || 0;
  if (sendAt && (sendAt < at - 60_000 || sendAt > at + 366 * 24 * 3600 * 1000)) throw new UserError(msg('Choose a time in the future, within a year.'));
  const waveSize = whole(options.waveSize, 5000);
  const waveGap = whole(options.waveGapMinutes, 7 * 24 * 60);
  if (waveSize && !waveGap) throw new UserError(msg('Choose how long to wait between waves.'));

  const result = applyPlan(
    db, planId, (kind) => kind === `send:${campaignId}`, actor,
    () => {
      const { preview, flyer, outcome } = outcomeOf(db, getCampaign(db, campaignId));
      return { outcome, data: { preview, flyer } };
    },
    ({ preview, flyer }) => {
      const runId = Number(
        db.prepare(
          `INSERT INTO runs (campaign_id, kind, actor, at, flyer_name, flyer_doc, state, next_at, wave_size, wave_gap_minutes, cloud)
           VALUES (?, 'email', ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
        ).run(campaignId, actor, now(), flyer?.name ?? '', flyer ? JSON.stringify(flyer.doc) : '', sendAt || at, waveSize, waveGap, sendsFromCloud(db) ? 'pending' : '').lastInsertRowid,
      );
      // What was approved is what gets stored, so later edits cannot change what goes out.
      const add = db.prepare(
        `INSERT INTO email_outbox (kind, run_id, campaign_id, contact_id, to_email, ref, subject, body, flyer_values, status, reason, queued_at)
         VALUES ('campaign', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const addresses = new Set<string>();
      let queued = 0;
      let alreadySent = 0;
      for (const r of preview.recipients) {
        const contact = getContact(db, r.contactId);
        // One person per address, even when two contacts share it.
        const had = db.prepare(
          `SELECT 1 FROM email_outbox WHERE campaign_id = ? AND (contact_id = ? OR to_email = ?) AND kind = 'campaign'
             AND status NOT IN ('skipped','cancelled','failed')`,
        ).get(campaignId, r.contactId, contact.email);
        const shared = !had && !r.reason && addresses.has(contact.email);
        if (had) alreadySent++;
        const reason = had ? msg('Already has this message') : shared ? msg('Shares an address with someone above') : r.reason;
        if (!reason) addresses.add(contact.email);
        add.run(runId, campaignId, r.contactId, contact.email, newRef(), reason ? '' : r.subject!, reason ? '' : r.body,
          reason ? '{}' : JSON.stringify(valuesOf(db, contact)), reason ? 'skipped' : 'queued', reason, at);
        if (!reason) queued++;
      }
      if (!queued) {
        throw new UserError(alreadySent ? msg('Everyone eligible already has this message. Copy it into a new one to send again.') : msg('Nobody can be emailed.'), 409);
      }
      return { runId, queued, skipped: preview.recipients.length - queued };
    },
  );
  audit(db, actor, 'campaign.email_send', msg('id {campaignId}, run {runId}, {queued} queued', { campaignId: campaignId, runId: result.runId, queued: result.queued }));
  return result;
}

export const testAddress = (db: DB) => emailSettings(db).replyTo || emailSettings(db).fromAddress;

/** Sends the message to the owner's own address, as a chosen contact would see it. */
export function testEmail(db: DB, campaignId: number, contactId: number | null, actor: string, at: number): { to: string } {
  requireEmailLive(db);
  const footer = emailFooterProblem(db);
  if (footer) throw new UserError(footer);
  const campaign = getCampaign(db, campaignId);
  const recipient = previewCampaign(db, { ...campaign, audience: { tags: [], birthdayMonth: null } })
    .recipients.find((r) => r.contactId === contactId);
  if (!recipient) throw new UserError(msg('Choose which contact to test as.'));
  const recent = db.prepare("SELECT count(*) AS n FROM email_outbox WHERE kind = 'test' AND queued_at > ?").get(at - 3600_000)!;
  if (Number(recent.n) >= 20) throw new UserError(msg('That is a lot of tests. Wait an hour.'), 429);
  const flyer = campaign.flyerId ? db.prepare(`SELECT doc FROM flyers WHERE workspace_id = ${db.workspace} AND id = ?`).get(campaign.flyerId)!.doc as string : '';
  const to = testAddress(db);
  db.prepare(
    `INSERT INTO email_outbox (kind, to_email, ref, subject, body, flyer_values, flyer_doc, status, queued_at)
     VALUES ('test', ?, ?, ?, ?, ?, ?, 'queued', ?)`,
  ).run(to, newRef(), recipient.subject!, recipient.body, JSON.stringify(valuesOf(db, getContact(db, recipient.contactId))), flyer, at);
  audit(db, actor, 'campaign.email_test', `id ${campaignId}`);
  return { to };
}

/** A person's decision about an email whose outcome is unknown. */
export function resolveUnknownEmail(db: DB, outboxId: number, action: 'sent' | 'retry' | 'drop', actor: string, at: number): void {
  const row = db.prepare("SELECT run_id FROM email_outbox WHERE id = ? AND status = 'unknown'").get(outboxId);
  if (!row) throw new UserError(msg('That message no longer needs a decision.'), 409);
  const set = (sql: string, ...args: Array<string | number>) => db.prepare(`UPDATE email_outbox SET ${sql} WHERE id = ?`).run(...args, outboxId);
  if (action === 'sent') set("status = 'sent', reason = 'Marked as sent by you'");
  else if (action === 'drop') set("status = 'cancelled', reason = 'You chose not to resend'");
  else if (action === 'retry') {
    refuseCloudRetry(db, outboxId, 'email_outbox');
    requireEmailLive(db);
    set("status = 'queued', reason = '', tries = 0, not_before = 0, queued_at = ?, attempted_at = NULL", at);
    if (row.run_id) {
      db.prepare("UPDATE runs SET state = 'paused', note = 'Press Continue to send the retried message.' WHERE id = ? AND state IN ('done','paused','held')")
        .run(row.run_id as number);
    }
  } else throw new UserError(msg('Unknown choice.'));
  audit(db, actor, `email.resolve.${action}`, msg('outbox {outboxId}', { outboxId: outboxId }));
}

export const emailRunMessages = (db: DB, runId: number) =>
  db.prepare(
    `SELECT o.id, o.contact_id AS contactId, trim(coalesce(nullif(c.preferred_name,''), c.first_name) || ' ' || c.last_name) AS name,
            CASE WHEN o.subject = '' THEN '' ELSE o.subject || char(10) || char(10) || o.body END AS body, o.status, o.reason
       FROM email_outbox o LEFT JOIN contacts c ON c.id = o.contact_id AND c.workspace_id = ${db.workspace} WHERE o.run_id = ? ORDER BY o.id`,
  ).all(runId);
