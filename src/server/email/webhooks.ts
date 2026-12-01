// Bounce, spam and unsubscribe reports pushed by Amazon SES (through SNS) and SendGrid.
// Each is believed only if its signature checks out.
import { createVerify, verify, X509Certificate } from 'node:crypto';
import { type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { EmailContext } from './context.ts';
import { bounce, firstTime, unsubscribe } from './events.ts';
import { emailSettings, sendgridPublicKey } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

const refuse = () => new UserError(msg('Not a valid report.'), 403);
const address = (value: unknown) => String(value ?? '').match(/[^\s<>,;"]+@[^\s<>,;"]+/)?.[0]?.toLowerCase() ?? '';

/** Only Amazon's own SNS hosts may supply a certificate or be called to confirm. */
export function isSnsUrl(value: unknown): boolean {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.port && !url.username && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname);
  } catch {
    return false;
  }
}

type Sns = Record<string, string>;

export function snsStringToSign(message: Sns): string {
  const fields = message.Type === 'Notification'
    ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
    : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return fields.filter((f) => message[f] !== undefined).map((f) => `${f}\n${message[f]}\n`).join('');
}

const certificates = new Map<string, string>();

export async function handleSes(ctx: EmailContext, body: string): Promise<void> {
  const { db, clock } = ctx;
  const message = JSON.parse(body) as Sns;
  const topic = emailSettings(db).sesTopicArn;
  if (!topic || message.TopicArn !== topic) throw refuse();
  const certUrl = message.SigningCertURL ?? '';
  if (!isSnsUrl(certUrl) || !new URL(certUrl).pathname.endsWith('.pem')) throw refuse();
  let pem = certificates.get(certUrl);
  if (!pem) {
    pem = await ctx.fetchText(certUrl);
    if (certificates.size > 20) certificates.clear();
    certificates.set(certUrl, pem);
  }
  const algorithm = message.SignatureVersion === '2' ? 'RSA-SHA256' : message.SignatureVersion === '1' ? 'RSA-SHA1' : '';
  if (!algorithm) throw refuse();
  const key = pem.includes('BEGIN CERTIFICATE') ? new X509Certificate(pem).publicKey : pem;
  if (!createVerify(algorithm).update(snsStringToSign(message)).verify(key, message.Signature ?? '', 'base64')) throw refuse();

  if (message.Type === 'SubscriptionConfirmation') {
    if (!isSnsUrl(message.SubscribeURL)) throw refuse();
    await ctx.fetchText(message.SubscribeURL!);
    return;
  }
  if (message.Type !== 'Notification') return;
  const report = JSON.parse(message.Message!);
  const kind = report.notificationType ?? report.eventType;
  transaction(db, () => {
    if (!firstTime(db, `sns:${message.MessageId}`, clock())) return;
    if (kind === 'Bounce') {
      const permanent = report.bounce?.bounceType === 'Permanent';
      for (const r of report.bounce?.bouncedRecipients ?? []) {
        const to = address(r.emailAddress);
        if (to) bounce(db, to, permanent, msg('Amazon SES: {bounceType} bounce ({bounceSubType})', { bounceType: report.bounce.bounceType, bounceSubType: report.bounce.bounceSubType }), clock());
      }
    } else if (kind === 'Complaint' && report.complaint?.complaintFeedbackType !== 'not-spam') {
      for (const r of report.complaint?.complainedRecipients ?? []) {
        const to = address(r.emailAddress);
        if (to) unsubscribe(db, to, msg('reported as spam (Amazon SES)'), clock(), 'complaint');
      }
    }
  });
}

export function validSendgrid(db: DB, raw: Buffer, signature: string, timestamp: string): boolean {
  const key = emailSettings(db).sendgridKey;
  if (!key || !signature || !timestamp) return false;
  try {
    return verify('sha256', Buffer.concat([Buffer.from(timestamp), raw]), { key: sendgridPublicKey(key), dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

export function handleSendgrid(ctx: EmailContext, raw: Buffer, signature: string, timestamp: string): void {
  const { db, clock } = ctx;
  if (!validSendgrid(db, raw, signature, timestamp)) throw refuse();
  const events = JSON.parse(raw.toString('utf8'));
  if (!Array.isArray(events)) throw refuse();
  transaction(db, () => {
    for (const event of events) {
      const to = address(event.email);
      if (!to || !firstTime(db, `sg:${event.sg_event_id ?? `${event.event}:${to}:${event.timestamp}`}`, clock())) continue;
      // An event keeps its own time, so a delayed one cannot undo a later sign-up.
      const at = Number(event.timestamp) ? Math.min(clock(), Number(event.timestamp) * 1000) : clock();
      const name = String(event.event);
      const reason = String(event.reason ?? '');
      if (name === 'bounce') {
        bounce(db, to, event.type !== 'blocked', `SendGrid: ${reason || msg('bounced')}`, at);
      } else if (name === 'spamreport' || name === 'spam report' || (name === 'dropped' && /spam/i.test(reason))) {
        unsubscribe(db, to, msg('reported as spam (SendGrid)'), at, 'complaint');
      } else if (name === 'unsubscribe' || name === 'group_unsubscribe' || (name === 'dropped' && /unsubscribed/i.test(reason))) {
        unsubscribe(db, to, msg('unsubscribed through SendGrid'), at);
      } else if (name === 'dropped' && /bounced|invalid/i.test(reason)) {
        bounce(db, to, true, msg('SendGrid dropped it: {reason}', { reason: reason }), at);
      }
    }
  });
}
