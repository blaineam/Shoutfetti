import type { EmailStatus } from '../../shared/email.ts';
import type { Config } from '../config.ts';
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import type { EmailContext } from './context.ts';
import { emailFooterProblem } from './eligibility.ts';
import { imapSource, type MailSource } from './mailbox.ts';
import { emailIsLive } from './sender.ts';
import { emailSettings, isLocalHost, read, savedServer, serverLogin, type ServerLogin, write } from './settings.ts';
import { checkServer } from './transport.ts';
import { msg } from '../../shared/i18n/core.ts';

/** Fetches a small text file, refusing redirects. */
async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(msg('Amazon answered {status}', { status: response.status }));
  return (await response.text()).slice(0, 100_000);
}

export const makeEmailContext = (
  db: DB, config: Config, box: SecretBox, clock: () => number = Date.now,
  mailSource: (login: ServerLogin) => MailSource = imapSource, fetcher = fetchText,
): EmailContext => ({ db, config, box, clock, mailSource, fetchText: fetcher });

/** A mail server on this computer is a stand-in used for testing. */
export const emailSimulated = (db: DB) => {
  const smtp = savedServer(db, 'smtp');
  return Boolean(smtp && isLocalHost(smtp.host));
};

export function emailBlockers(db: DB, config: Config): string[] {
  const settings = emailSettings(db);
  const out: string[] = [];
  const footer = emailFooterProblem(db);
  if (footer) out.push(footer);
  if (!savedServer(db, 'smtp')) out.push(msg('Enter your mail server details.'));
  else if (!read(db, 'verified', false)) out.push(msg('Test the mail connection.'));
  if (!config.publicOrigin.startsWith('https://') && !emailSimulated(db)) {
    out.push(msg('Set up the public https address (your tunnel), so unsubscribe links work for the people you email.'));
  }
  if (settings.unsubscribeAddress && !savedServer(db, 'imap')) {
    out.push(msg('Add the mailbox that receives your unsubscribe address, or clear that address. Unread unsubscribe mail would be missed.'));
  }
  return out;
}

export function emailStatus(db: DB, config: Config): EmailStatus {
  const settings = emailSettings(db);
  const server = (which: 'smtp' | 'imap') => {
    const saved = savedServer(db, which);
    if (!saved) return null;
    const { sealedPassword, ...rest } = saved;
    return { ...rest, folder: rest.folder ?? 'INBOX', hasPassword: Boolean(sealedPassword) };
  };
  const warnings: string[] = [];
  if (!savedServer(db, 'imap') && !settings.sesTopicArn && !settings.sendgridKey) {
    warnings.push(msg('Nothing is set up to hear about bounces or spam reports. Connect a mailbox, or add your SES topic or SendGrid key.'));
  }
  const unknown = Number(db.prepare("SELECT count(*) AS n FROM email_outbox WHERE status = 'unknown'").get()!.n);
  if (unknown) warnings.push(msg('{unknown} email(s) may or may not have been sent. Check them under History.', { unknown: unknown }));
  const cloudRuns = Number(db.prepare("SELECT count(*) AS n FROM runs WHERE kind = 'email' AND cloud = 'active' AND state IN ('scheduled','sending','paused','held')").get()!.n);
  return {
    settings,
    cloud: { available: read(db, 'cloudAvailable', false), ready: read(db, 'cloudReady', false), problem: read(db, 'cloudProblem', ''), runs: cloudRuns },
    smtp: server('smtp'), imap: server('imap'), live: emailIsLive(db), simulated: emailSimulated(db),
    blockers: emailBlockers(db, config), warnings, problem: read(db, 'problem', ''),
    mailboxCheckedAt: read<number | null>(db, 'mailboxCheckedAt', null),
    sesWebhookUrl: `${config.publicOrigin}/hooks/ses`, sendgridWebhookUrl: `${config.publicOrigin}/hooks/sendgrid`,
    unread: Number(db.prepare('SELECT count(*) AS n FROM email_notices WHERE read = 0').get()!.n),
  };
}

export async function testMailConnection(ctx: EmailContext, actor: string): Promise<void> {
  const smtp = serverLogin(ctx.db, ctx.box, 'smtp');
  if (!smtp) throw new UserError(msg('Enter your mail server details first.'));
  write(ctx.db, 'verified', false);
  try {
    await checkServer(smtp);
  } catch (error) {
    throw new UserError(`Sending: ${(error as Error).message}`, 409);
  }
  const imap = serverLogin(ctx.db, ctx.box, 'imap');
  if (imap) {
    try {
      // Reading from the saved place, without moving it, proves the mailbox can be read.
      await ctx.mailSource(imap).fetch(read(ctx.db, 'mailboxCursor', null), ctx.clock());
    } catch (error) {
      throw new UserError(`Mailbox: ${(error as Error).message}`, 409);
    }
  }
  write(ctx.db, 'verified', true);
  audit(ctx.db, actor, 'email.verified');
}

export function switchEmailOff(db: DB, reason: string): void {
  write(db, 'live', false);
  db.exec("UPDATE runs SET state = 'paused', note = 'Real email was switched off.' WHERE kind = 'email' AND state IN ('scheduled','sending','held')");
  db.prepare("UPDATE email_outbox SET status = 'cancelled', reason = ? WHERE kind != 'campaign' AND status = 'queued'").run(reason);
}

export function setEmailLive(db: DB, config: Config, on: boolean, approved: boolean, actor: string, at = Date.now()): void {
  transaction(db, () => {
    if (!on) {
      switchEmailOff(db, msg('Email was switched off'));
      return;
    }
    const waiting = emailBlockers(db, config);
    if (waiting.length) throw new UserError(waiting.join(' '), 409);
    if (!approved) throw new UserError(msg('Confirm that your sending domain and provider account are ready.'), 409);
    write(db, 'live', true);
    write(db, 'heartbeat', at);
  });
  audit(db, actor, on ? 'email.live.on' : 'email.live.off');
}

export const markNoticesRead = (db: DB) => db.exec('UPDATE email_notices SET read = 1');

export function purgeOldEmail(db: DB, at: number): void {
  const day = 24 * 3600 * 1000;
  db.prepare('DELETE FROM email_signups WHERE at < ?').run(at - 30 * day);
  db.prepare('DELETE FROM email_signup_attempts WHERE at < ?').run(at - 31 * day);
  db.prepare('DELETE FROM email_notices WHERE at < ?').run(at - 365 * day);
}
