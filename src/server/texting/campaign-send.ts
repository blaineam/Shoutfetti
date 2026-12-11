// Starting, controlling and reviewing real campaign sends.
import type { SendOptions } from '../../shared/texting.ts';
import { outcomeOf, getCampaign, previewCampaign, valuesOf } from '../campaigns.ts';
import { getContact } from '../contacts.ts';
import { audit, type DB, now } from '../db.ts';
import { drawFlyer, prepareFlyer } from '../render.ts';
import { requireEmailLive, startEmailSend } from '../email/campaign.ts';
import { UserError } from '../normalize.ts';
import { applyPlan } from '../plans.ts';
import { refuseCloudRetry } from '../edge/cloud.ts';
import { publish } from './public-media.ts';
import { enqueue } from './queue.ts';
import { isLive } from './sender.ts';
import { read, textingSettings } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

const requireLive = (db: DB) => {
  if (!isLive(db)) throw new UserError(msg('Real texting is switched off. Turn it on under Inbox > Texting setup, or record a practice send.'), 409);
};

/**
 * True when the owner switched on sending from the Cloudflare Worker and the Worker has the
 * sign-in and rules (the app records that after it sends them). Otherwise this computer sends.
 */
const sendsFromCloud = (db: DB): boolean => textingSettings(db).cloudSending && read(db, 'cloudReady', false);

const whole = (value: unknown, max: number) => Math.min(max, Math.max(0, Math.trunc(Number(value) || 0)));

export function startSend(db: DB, campaignId: number, planId: string, options: SendOptions, actor: string, at: number) {
  if (getCampaign(db, campaignId).channel === 'email') return startEmailSend(db, campaignId, planId, options, actor, at);
  requireLive(db);
  const sendAt = Number(options.sendAt) || 0;
  if (sendAt && (sendAt < at - 60_000 || sendAt > at + 366 * 24 * 3600 * 1000)) {
    throw new UserError(msg('Choose a time in the future, within a year.'));
  }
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
           VALUES (?, 'live', ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
        ).run(campaignId, actor, now(), flyer?.name ?? '', flyer ? JSON.stringify(flyer.doc) : '',
          sendAt || at, waveSize, waveGap, sendsFromCloud(db) ? 'pending' : '').lastInsertRowid,
      );
      // What was approved is what gets stored, so later edits cannot change what goes out.
      const add = db.prepare(
        `INSERT OR IGNORE INTO outbox (kind, run_id, campaign_id, contact_id, to_phone, body, flyer_values, status, reason, queued_at)
         VALUES ('campaign', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let queued = 0;
      let alreadySent = 0;
      for (const r of preview.recipients) {
        const contact = getContact(db, r.contactId);
        const had = db.prepare(
          "SELECT 1 FROM outbox WHERE campaign_id = ? AND contact_id = ? AND kind = 'campaign' AND status NOT IN ('skipped','cancelled','failed')",
        ).get(campaignId, r.contactId);
        if (had) alreadySent++;
        const reason = had ? msg('Already has this message') : r.reason;
        add.run(runId, campaignId, r.contactId, contact.phone, reason ? '' : r.body,
          reason ? '{}' : JSON.stringify(valuesOf(db, contact)), reason ? 'skipped' : 'queued', reason, at);
        if (!reason) queued++;
      }
      if (!queued) {
        throw new UserError(alreadySent ? msg('Everyone eligible already has this message. Copy it into a new one to send again.') : msg('Nobody can be texted.'), 409);
      }
      return { runId, queued, skipped: preview.recipients.length - queued };
    },
  );
  audit(db, actor, 'campaign.send', `id ${campaignId}, run ${result.runId}, ${result.queued} queued`);
  return result;
}

const liveRun = (db: DB, runId: number) => {
  const run = db.prepare("SELECT * FROM runs WHERE id = ? AND kind IN ('live','email')").get(runId);
  if (!run) throw new UserError(msg('That send does not exist.'), 404);
  return run;
};

export function controlRun(db: DB, runId: number, action: 'pause' | 'resume' | 'cancel', actor: string, at: number): void {
  const run = liveRun(db, runId);
  if (run.state === 'done' || run.state === 'cancelled') throw new UserError(msg('That send has already finished.'), 409);
  if (action === 'pause') {
    db.prepare("UPDATE runs SET state = 'paused', note = 'Paused by you.' WHERE id = ?").run(runId);
  } else if (action === 'resume') {
    if (run.kind === 'email') requireEmailLive(db);
    else requireLive(db);
    db.prepare("UPDATE runs SET state = 'sending', note = '', next_at = ? WHERE id = ?").run(at, runId);
  } else {
    db.prepare("UPDATE runs SET state = 'cancelled', note = '' WHERE id = ?").run(runId);
    for (const table of ['outbox', 'email_outbox']) {
      db.prepare(`UPDATE ${table} SET status = 'cancelled', reason = 'You cancelled the send' WHERE run_id = ? AND status = 'queued'`).run(runId);
    }
  }
  audit(db, actor, `run.${action}`, `id ${runId}`);
}

/** A person's decision about a send whose outcome is unknown. */
export function resolveUnknown(db: DB, outboxId: number, action: 'sent' | 'retry' | 'drop', actor: string, at: number): void {
  const row = db.prepare("SELECT id, run_id FROM outbox WHERE id = ? AND status = 'unknown'").get(outboxId);
  if (!row) throw new UserError(msg('That message no longer needs a decision.'), 409);
  if (action === 'sent') {
    db.prepare("UPDATE outbox SET status = 'sent', reason = 'Marked as sent by you' WHERE id = ?").run(outboxId);
  } else if (action === 'retry') {
    refuseCloudRetry(db, outboxId);
    requireLive(db);
    db.prepare("UPDATE outbox SET status = 'queued', reason = '', queued_at = ?, attempted_at = NULL WHERE id = ?").run(at, outboxId);
    // A finished campaign has to be opened again to send it.
    if (row.run_id) {
      db.prepare("UPDATE runs SET state = 'paused', note = 'Press Continue to send the retried message.' WHERE id = ? AND state IN ('done','paused','held')")
        .run(row.run_id as number);
    }
  } else if (action === 'drop') {
    db.prepare("UPDATE outbox SET status = 'cancelled', reason = 'You chose not to resend' WHERE id = ?").run(outboxId);
  } else {
    throw new UserError(msg('Unknown choice.'));
  }
  audit(db, actor, `send.resolve.${action}`, `outbox ${outboxId}`);
}

/** Sends the message to the owner's own phone, as a chosen contact would see it. */
export async function testSend(db: DB, campaignId: number, contactId: number | null, actor: string, at: number): Promise<void> {
  const campaign = getCampaign(db, campaignId);
  if (campaign.channel === 'email') throw new UserError(msg('That is an email.'));
  requireLive(db);
  const settings = textingSettings(db);
  const recipient = previewCampaign(db, { ...campaign, audience: { tags: [], birthdayMonth: null } })
    .recipients.find((r) => r.contactId === contactId);
  if (!recipient) throw new UserError(msg('Choose which contact to test as.'));
  let attachments: string[] = [];
  if (campaign.flyerId) {
    const flyer = db.prepare(`SELECT doc FROM flyers WHERE workspace_id = ${db.workspace} AND id = ?`).get(campaign.flyerId)!;
    const doc = JSON.parse(flyer.doc as string);
    const prepared = prepareFlyer(db, doc, valuesOf(db, getContact(db, recipient.contactId)));
    if (prepared.problems.length) throw new UserError(msg('The flyer is not ready: {join}', { join: prepared.problems.map((p) => p.message).join('; ') }));
    attachments = [publish(db, await drawFlyer(db, doc, prepared, 'mms'), 'image/jpeg', at)];
  }
  const recent = db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'test' AND queued_at > ?").get(at - 3600_000)!;
  if (Number(recent.n) >= 20) throw new UserError(msg('That is a lot of tests. Wait an hour.'), 429);
  // A test goes to the owner's own phone: the cell that customers' replies are forwarded to, or, when texts are sent from the owner's
  // iPhone (which forwards nothing, because the replies already arrive there), that iPhone's own number.
  const to = settings.forwardTo || (settings.sendVia === 'phone' ? settings.directNumber : '');
  if (!to) throw new UserError(msg('Enter the number of your own phone in Settings first, so the test knows where to send it.'));
  enqueue(db, { kind: 'test', to, body: recipient.body, attachments }, at);
  audit(db, actor, 'campaign.test', `id ${campaignId}`);
}

export const liveRunMessages = (db: DB, runId: number) =>
  db.prepare(
    `SELECT o.id, o.contact_id AS contactId, trim(coalesce(nullif(c.preferred_name,''), c.first_name) || ' ' || c.last_name) AS name,
            o.body, o.status, o.reason FROM outbox o LEFT JOIN contacts c ON c.id = o.contact_id AND c.workspace_id = ${db.workspace}
      WHERE o.run_id = ? ORDER BY o.id`,
  ).all(runId);
