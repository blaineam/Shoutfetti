// The only code that sends email. Every rule is checked again right before sending.
import type { FlyerDoc } from '../../shared/flyer.ts';
import { findLeftover } from '../../shared/template.ts';
import { getContact, isSuppressed } from '../contacts.ts';
import { audit, type DB } from '../db.ts';
import { drawFlyer, prepareFlyer } from '../render.ts';
import { getSettings, languageFor } from '../settings.ts';
import { type Composed, composeCampaign, composeConfirmation } from './compose.ts';
import type { EmailContext } from './context.ts';
import { emailBlocker, emailFooterProblem } from './eligibility.ts';
import { checkRun, holdEmailRun } from './events.ts';
import { type MailCursor, processMail } from './mailbox.ts';
import { emailSettings, read, serverLogin, type ServerLogin, write } from './settings.ts';
import { makeToken } from './tokens.ts';
import { MailError, type Outgoing, sendMail } from './transport.ts';
import { msg } from '../../shared/i18n/core.ts';

export const MISSED_AFTER_MS = 60 * 60 * 1000;
export const RECHECK_MS = 10 * 60 * 1000;
const SHORT_LIVED_MS = 24 * 3600 * 1000;
const MAX_TRIES = 8;
const PICTURE_ID = 'flyer@shoutfetti';

export const emailIsLive = (db: DB) => read(db, 'live', false);

type Row = Record<string, any>;

export const unsubscribeUrl = (ctx: Pick<EmailContext, 'db' | 'config' | 'clock'>, address: string) =>
  `${ctx.config.publicOrigin}/u/${makeToken(ctx.db, { purpose: 'unsubscribe', address, at: ctx.clock() })}`;

/** Why this message must not go out now, or ''. Shared with the hand-over to the Cloudflare Worker. */
export function emailRowBlocker(db: DB, row: Row, now: number): string {
  if (findLeftover(row.subject) || findLeftover(row.body)) return msg('Contains something that looks like a placeholder');
  if (row.kind === 'campaign') {
    if (!row.contact_id) return msg('The contact was deleted');
    const c = getContact(db, row.contact_id);
    if (c.email !== row.to_email) return msg('Their email address changed');
    return emailFooterProblem(db) ?? emailBlocker(db, c);
  }
  if (now - Number(row.queued_at) > SHORT_LIVED_MS) return msg('Too old to send');
  if (row.kind === 'confirm') {
    return db.prepare('SELECT 1 FROM email_signups WHERE email = ?').get(row.to_email) && !isSuppressed(db, 'email', row.to_email)
      ? '' : msg('No longer waiting for confirmation');
  }
  return isSuppressed(db, 'email', row.to_email) ? msg('That address has unsubscribed') : '';
}

/** One person's finished message: also what the Worker is handed, so both senders send the same words. */
export async function buildOutgoing(ctx: EmailContext, row: Row, run: Row | undefined): Promise<Outgoing> {
  const { db, config } = ctx;
  const settings = emailSettings(db);
  const message: Outgoing = {
    from: { name: settings.fromName || getSettings(db).businessName, address: settings.fromAddress },
    replyTo: settings.replyTo || undefined,
    to: row.to_email, subject: row.subject, text: '', html: '',
    headers: { 'X-Shoutfetti-Id': row.ref },
  };
  let composed: Composed;
  if (row.kind === 'confirm') {
    const request = db.prepare('SELECT details FROM email_signups WHERE email = ?').get(row.to_email);
    composed = composeConfirmation(db, row.body, languageFor(db, request ? JSON.parse(request.details as string).language : ''));
  } else {
    const flyerDoc: string = run?.flyer_doc || row.flyer_doc;
    let picture: { src: string; alt: string } | undefined;
    if (flyerDoc) {
      const doc = JSON.parse(flyerDoc) as FlyerDoc;
      const prepared = prepareFlyer(db, doc, JSON.parse(row.flyer_values), languageFor(db, row.contact_id ? getContact(db, row.contact_id).language : ''));
      if (prepared.problems.length) throw new Error(`Flyer: ${prepared.problems.map((p) => p.message).join('; ')}`);
      message.inline = { cid: PICTURE_ID, data: await drawFlyer(db, doc, prepared, 'mms') };
      picture = { src: `cid:${PICTURE_ID}`, alt: prepared.wording.filter(Boolean).join('. ') || 'Flyer' };
    }
    const url = unsubscribeUrl(ctx, row.to_email);
    const own = row.contact_id ? getContact(db, row.contact_id).language : '';
    composed = composeCampaign(db, { subject: row.subject, body: row.body }, url, picture, undefined, languageFor(db, own));
    // One-click unsubscribe, RFC 8058. A mail address is offered only if its mail gets read.
    const links = [`<${url}>`];
    if (settings.unsubscribeAddress && serverLogin(db, ctx.box, 'imap')) {
      links.push(`<mailto:${settings.unsubscribeAddress}?subject=unsubscribe%20${url.slice(`${config.publicOrigin}/u/`.length)}>`);
    }
    message.headers['List-Unsubscribe'] = links.join(', ');
    message.headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  return Object.assign(message, composed);
}

export class EmailSender {
  ctx: EmailContext;
  #busy = false;
  #lastSend = 0;
  #checkedAt = 0;

  constructor(ctx: EmailContext) {
    this.ctx = ctx;
    // Anything caught mid-send by a crash may already be on its way.
    ctx.db.exec(`UPDATE runs SET state = 'paused', note = 'Paused: Shoutfetti stopped in the middle of a send. Check it before continuing.'
      WHERE state IN ('scheduled','sending') AND id IN (SELECT run_id FROM email_outbox WHERE status = 'sending');
      UPDATE email_outbox SET status = 'unknown', reason = 'Shoutfetti stopped while sending this' WHERE status = 'sending';`);
  }

  recheck(): void {
    this.#checkedAt = 0;
  }

  /** Applies unsubscribes, bounces and replies waiting in the mailbox. */
  async catchUp(login: ServerLogin): Promise<void> {
    const { db, clock } = this.ctx;
    const started = clock();
    const source = this.ctx.mailSource(login);
    for (let round = 0; ; round++) {
      const fetched = await source.fetch(read<MailCursor | null>(db, 'mailboxCursor', null), clock());
      for (const message of fetched.messages) await processMail(db, message.key, message.raw, message.at);
      write(db, 'mailboxCursor', fetched.cursor);
      if (!fetched.more) break;
      if (round >= 20) throw new Error(msg('There is too much unread mail to check.'));
    }
    write(db, 'mailboxCheckedAt', started);
    this.#checkedAt = started;
  }

  /** Called every second or so. Sends at most one message. */
  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#work();
    } finally {
      this.#busy = false;
    }
  }

  async #work(): Promise<void> {
    const { db, box, clock } = this.ctx;
    const live = emailIsLive(db);
    const now = clock();
    let smtp: ServerLogin | null;
    try {
      const imap = serverLogin(db, box, 'imap');
      // The mailbox is read even with sending off, so unsubscribes are never left waiting.
      if (imap && now - this.#checkedAt >= RECHECK_MS) await this.catchUp(imap);
      smtp = serverLogin(db, box, 'smtp');
    } catch (error) {
      const why = msg('The mailbox could not be checked: {message}', { message: (error as Error).message });
      write(db, 'problem', (live ? `${msg('No email is being sent.')} ${why}` : why).slice(0, 300));
      this.#checkedAt = 0;
      return;
    }
    write(db, 'problem', '');
    if (!live || !smtp) return;
    this.#holdMissed(now);
    write(db, 'heartbeat', now);

    const settings = emailSettings(db);
    if (now - this.#lastSend < settings.secondsBetween * 1000) return;
    const single = db.prepare("SELECT * FROM email_outbox WHERE kind != 'campaign' AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1").get(now);
    if (single) {
      await this.#deliver(smtp, single);
      return;
    }
    await this.#campaignStep(smtp, now);
    db.exec(`UPDATE runs SET state = 'done', note = '' WHERE kind = 'email' AND cloud = '' AND state IN ('scheduled','sending')
      AND NOT EXISTS (SELECT 1 FROM email_outbox WHERE run_id = runs.id AND status IN ('queued','sending'))`);
  }

  #holdMissed(now: number): void {
    const heartbeat = read<number | null>(this.ctx.db, 'heartbeat', null);
    if (heartbeat !== null && now - heartbeat <= MISSED_AFTER_MS) return;
    this.ctx.db.prepare(
      `UPDATE runs SET state = 'held', note = 'Missed its time while Shoutfetti was off or offline. Send it now, or cancel.'
        WHERE kind = 'email' AND cloud = '' AND state IN ('scheduled','sending') AND next_at < ?`,
    ).run(now - MISSED_AFTER_MS);
  }

  async #campaignStep(smtp: ServerLogin, now: number): Promise<void> {
    const { db } = this.ctx;
    const run = db.prepare("SELECT * FROM runs WHERE kind = 'email' AND cloud = '' AND state IN ('scheduled','sending') AND next_at <= ? ORDER BY next_at, id LIMIT 1").get(now);
    if (!run) return;
    const later = (at: number, note: string) =>
      db.prepare('UPDATE runs SET next_at = ?, note = ? WHERE id = ?').run(at, note, run.id as number);
    const today = Number(db.prepare('SELECT count(*) AS n FROM email_outbox WHERE attempted_at > ?').get(now - SHORT_LIVED_MS)!.n);
    if (today >= emailSettings(db).dailyCap) {
      later(now + 15 * 60 * 1000, msg('Waiting: today’s sending limit is reached.'));
      return;
    }
    const row = db.prepare("SELECT * FROM email_outbox WHERE run_id = ? AND status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1").get(run.id as number, now);
    if (!row) {
      later(now + 30_000, '');
      return;
    }
    db.prepare("UPDATE runs SET state = 'sending', note = '' WHERE id = ?").run(run.id as number);
    if (!(await this.#deliver(smtp, row, run))) return;
    const inWave = Number(run.wave_sent) + 1;
    const waveDone = Number(run.wave_size) > 0 && inWave >= Number(run.wave_size);
    db.prepare("UPDATE runs SET wave_sent = ?, next_at = ?, note = CASE WHEN state = 'sending' THEN ? ELSE note END WHERE id = ?")
      .run(waveDone ? 0 : inWave, this.ctx.clock() + (waveDone ? Number(run.wave_gap_minutes) * 60_000 : 0),
        waveDone ? msg('Waiting for the next wave.') : '', run.id as number);
  }

  #build(row: Row, run: Row | undefined): Promise<Outgoing> {
    return buildOutgoing(this.ctx, row, run);
  }

  /** Returns true if the mail server was contacted. */
  async #deliver(smtp: ServerLogin, row: Row, run?: Row): Promise<boolean> {
    const { db, clock } = this.ctx;
    const id = Number(row.id);
    const set = (status: string, reason: string, notBefore = 0) =>
      db.prepare('UPDATE email_outbox SET status = ?, reason = ?, not_before = ? WHERE id = ?').run(status, reason, notBefore, id);
    let message: Outgoing;
    try {
      message = await this.#build(row, run);
    } catch (error) {
      set('failed', (error as Error).message);
      return false;
    }
    // No waiting between this check and marking it as sending, so an unsubscribe cannot slip in between.
    const now = clock();
    const current = db.prepare('SELECT * FROM email_outbox WHERE id = ?').get(id);
    if (!current || current.status !== 'queued' || !emailIsLive(db)) return false;
    if (run && db.prepare('SELECT state FROM runs WHERE id = ?').get(run.id as number)?.state !== 'sending') return false;
    const blocked = emailRowBlocker(db, current, now);
    if (blocked) {
      set(row.kind === 'campaign' ? 'skipped' : 'cancelled', blocked);
      return false;
    }
    db.prepare("UPDATE email_outbox SET status = 'sending', attempted_at = ?, tries = tries + 1 WHERE id = ?").run(now, id);
    this.#lastSend = now;
    const runId = row.run_id ? Number(row.run_id) : 0;
    try {
      await sendMail(smtp, message);
      set('sent', '');
    } catch (error) {
      const problem = error instanceof MailError ? error : new MailError(msg('Unexpected problem'), 'unknown');
      if (problem.outcome === 'busy') {
        const tries = Number(current.tries) + 1;
        if (tries < MAX_TRIES) set('queued', problem.message, clock() + Math.min(60, 2 ** tries) * 60_000);
        else {
          set('failed', msg('Gave up after {tries} tries. {message}', { tries: tries, message: problem.message }));
        }
        // A server that is down or limiting would refuse the next one too.
        if (run && tries >= 3) holdEmailRun(db, runId, 'paused', msg('Paused: the mail server keeps putting messages off. {message}', { message: problem.message }));
      } else if (problem.outcome === 'auth') {
        set('queued', problem.message, clock() + 15 * 60_000);
        if (runId) holdEmailRun(db, runId, 'paused', problem.message);
      } else if (problem.outcome === 'rejected') {
        set('failed', problem.message);
      } else {
        set('unknown', msg('{message} It may or may not have been sent.', { message: problem.message }));
        if (runId) holdEmailRun(db, runId, 'paused', msg('Paused: a send had no clear answer. Check it before continuing.'));
        audit(db, 'sender', 'email.unknown', msg('outbox {id}', { id: id }));
      }
    }
    if (runId) checkRun(db, runId);
    return true;
  }
}
