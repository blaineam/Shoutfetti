// What happens when someone texts the business number.
import { isLanguage, type Language, msg } from '../../shared/i18n/core.ts';
import { findLeftover } from '../../shared/template.ts';
import { tr } from '../i18n.ts';
import type { TextingSettings } from '../../shared/texting.ts';
import {
  confirmTextOptIn, displayName, emptyFields, getContact, insertContact, markPending, normalizeFields, optOut,
  suppress, } from '../contacts.ts';
import { fillBlanks, linkedContact, remember } from '../signup-details.ts';
import { audit, type DB, transaction } from '../db.ts';
import { getSettings, languageFor } from '../settings.ts';
import { type Keyword, keywordOf, soundsLikeStop } from './keywords.ts';
import { publish } from './public-media.ts';
import { enqueue } from './queue.ts';
import { client, type IncomingText, isLive, type TextingContext } from './sender.ts';
import { textingSettings, write } from './settings.ts';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
export const YES_WINDOW_MS = 7 * DAY;
const AUTO_REPLY_EVERY_MS = 3 * DAY;
const MAX_CONFIRMS_PER_DAY = 3;
const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

/** The exact words a person agrees to. Stored with each consent record. */
export function disclosure(db: DB, settings: TextingSettings, language: Language = languageFor(db)): string {
  return tr(language,
    'I agree to receive recurring marketing text messages from {business} at this number, including promotions, event invitations and birthday greetings, up to {count} per month. Consent is not a condition of any purchase. Message and data rates may apply. Reply STOP to cancel or HELP for help.',
    { business: getSettings(db).businessName, count: settings.messagesPerMonth });
}

export function confirmationText(db: DB, settings: TextingSettings, origin: string, language: Language = languageFor(db)): string {
  const text = tr(language,
    '{business}: Reply YES to get recurring marketing texts, up to {count}/month. Not required to buy. Msg & data rates may apply. Reply STOP to cancel, HELP for help.',
    { business: getSettings(db).businessName, count: settings.messagesPerMonth });
  const lang = language === 'en' ? '' : `?lang=${language}`;
  return `${text} ${origin}/terms${lang} ${origin}/privacy${lang}`;
}

const contactsWith = (db: DB, phone: string): number[] =>
  db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND phone = ?').all(db.workspace, phone).map((r) => Number(r.id));

/** When this number last asked to stop, or 0. */
const stoppedAt = (db: DB, phone: string): number => {
  const row = db.prepare(`SELECT at FROM suppressions WHERE workspace_id = ${db.workspace} AND channel = 'sms' AND address = ?`).get(phone);
  return row ? Date.parse(row.at as string) : 0;
};

const queuedSince = (db: DB, phone: string, kind: string, since: number, topic?: string): number =>
  Number(db.prepare('SELECT count(*) AS n FROM outbox WHERE to_phone = ? AND kind = ? AND queued_at > ? AND (? IS NULL OR topic = ?)')
    .get(phone, kind, since, topic ?? null, topic ?? null)!.n);

/** The language to answer a number in: the contact's, else the one they signed up in. */
function languageOfNumber(db: DB, phone: string): Language {
  const contact = db.prepare("SELECT language FROM contacts WHERE workspace_id = ? AND phone = ? AND language != ''").get(db.workspace, phone);
  const request = db.prepare('SELECT details FROM signups WHERE phone = ?').get(phone);
  return languageFor(db, (contact?.language as string) || (request ? JSON.parse(request.details as string).language : ''));
}

/** Records a request to subscribe and queues the "reply YES" text. */
export function requestOptIn(
  ctx: TextingContext, phone: string, source: string, details: Record<string, string>, at: number,
): void {
  const { db, config, clock } = ctx;
  const settings = textingSettings(db);
  const language = isLanguage(details.language) ? details.language : languageOfNumber(db, phone);
  const wording = disclosure(db, settings, language);
  db.prepare(
    `INSERT INTO signups (phone, source, wording, details, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET source = excluded.source, wording = excluded.wording, details = excluded.details, at = excluded.at`,
  ).run(phone, source, wording, JSON.stringify(details), at);
  for (const id of contactsWith(db, phone)) markPending(db, id, 'sms', source, wording);
  const now = clock();
  if (isLive(db) && now - at < DAY && queuedSince(db, phone, 'confirm', now - DAY) < MAX_CONFIRMS_PER_DAY) {
    enqueue(db, { kind: 'confirm', to: phone, body: confirmationText(db, settings, config.publicOrigin, language) }, now);
  }
}

function applyStop(ctx: TextingContext, phone: string, message: IncomingText, how: string): void {
  const { db } = ctx;
  const at = new Date(message.at).toISOString();
  suppress(db, 'sms', phone, at);
  for (const id of contactsWith(db, phone)) optOut(db, id, 'sms', how, 'customer', `Message ${message.sid}`, at);
  db.prepare('DELETE FROM signups WHERE phone = ? AND at <= ?').run(phone, message.at);
  db.prepare(
    "UPDATE outbox SET status = 'cancelled', reason = 'Opted out' WHERE to_phone = ? AND status = 'queued' AND kind != 'stop_reply'",
  ).run(phone);
}

/** The customer's YES. Returns false if there was nothing to confirm. */
function confirm(ctx: TextingContext, phone: string, message: IncomingText): boolean {
  const { db } = ctx;
  const request = db.prepare('SELECT * FROM signups WHERE phone = ?').get(phone);
  if (!request) return false;
  const asked = Number(request.at);
  // The YES must answer this request, be recent, and not be overtaken by a later STOP.
  if (message.at < asked - 60_000 || message.at - asked > YES_WINDOW_MS) return false;
  const stop = stoppedAt(db, phone);
  if (stop > message.at || stop > asked) return false;

  const details = JSON.parse(request.details as string) as Record<string, string>;
  let ids = contactsWith(db, phone);
  if (!ids.length) {
    // The email half of the same form may have been confirmed first.
    const linked = linkedContact(db, details.submission);
    if (linked && !linked.phone) {
      fillBlanks(db, linked.id, { phone });
      ids = [linked.id];
    } else ids = [insertContact(db, normalizeFields(db, { ...emptyFields(), phone }), 'customer')];
  }
  for (const id of ids) {
    fillBlanks(db, id, { firstName: details.firstName, lastName: details.lastName, birthday: details.birthday, email: details.email, language: details.language });
    if (details.emailConsent) markPending(db, id, 'email', msg('web sign-up (email not yet confirmed)'), details.emailConsent);
    confirmTextOptIn(
      db, id, `${request.source} + YES`, request.wording as string,
      `YES received ${new Date(message.at).toISOString()}, message ${message.sid}, from ${phone}`,
    );
  }
  remember(db, details.submission, ids[0]!);
  db.prepare('DELETE FROM signups WHERE phone = ?').run(phone);
  audit(db, 'customer', 'consent.sms.opted_in', `contact ${ids.join(', ')}`);
  return true;
}

const oneLine = (value: string, max: number) => value.replace(/[{}\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export async function receive(ctx: TextingContext, message: IncomingText): Promise<void> {
  const { db, clock } = ctx;
  // A workspace whose policy keeps texting off never processes a text, even one a carrier delivers to a stale webhook.
  if (!db.policy.texting) return;
  if (db.prepare('SELECT 1 FROM seen_inbound WHERE sid = ?').get(message.sid)) return;
  // Short codes and malformed senders are ignored, which also prevents robot reply loops.
  if (!/^\+\d{8,15}$/.test(message.from)) return;

  const pictures: Array<{ type: string; data: Buffer }> = [];
  if (message.mediaUrls?.length) {
    const twilio = client(ctx);
    for (const url of message.mediaUrls.slice(0, 5)) {
      const picture = await twilio?.media(url, MAX_PICTURE_BYTES);
      if (picture) pictures.push(picture);
    }
  }

  transaction(db, () => handle(ctx, message, pictures, clock()));
}

function handle(ctx: TextingContext, message: IncomingText, pictures: Array<{ type: string; data: Buffer }>, now: number): void {
  const { db } = ctx;
  // Checked again: the same message may have arrived twice while pictures were downloading.
  if (db.prepare('INSERT OR IGNORE INTO seen_inbound (sid, at) VALUES (?, ?)').run(message.sid, now).changes === 0) return;
  const phone = message.from;
  const settings = textingSettings(db);
  const business = getSettings(db).businessName;
  const live = isLive(db);
  const fresh = now - message.at < HOUR;
  const fromOwner = phone === settings.forwardTo;

  // With Advanced Opt-Out, Twilio says what it matched and has already replied.
  const reported = message.optOutType?.toUpperCase();
  const keyword: Keyword | null = reported === 'STOP' ? 'stop' : reported === 'START' ? 'start' : reported === 'HELP' ? 'help'
    : keywordOf(message.body);
  const phoneMode = settings.sendVia === 'phone';
  const appAnswers = (settings.keywordReplies === 'app' || phoneMode) && !reported;
  const language = languageOfNumber(db, phone);
  const reply = (kind: 'reply' | 'stop_reply', body: string, topic: string) => {
    if (live && fresh && !findLeftover(body)) enqueue(db, { kind, to: phone, body, topic }, now);
  };

  let flagged = false;
  let ordinary = false;
  if (keyword === 'stop') {
    const already = stoppedAt(db, phone) > 0;
    applyStop(ctx, phone, message, `texted ${oneLine(message.body, 20) || 'STOP'}`);
    if (appAnswers && !already && message.workerReplied !== 'stop') reply('stop_reply', tr(language, '{business}: You are unsubscribed and will get no more messages. Text JOIN to rejoin.', { business }), 'stopped');
    if (fromOwner) write(db, 'ownerStopped', true);
  } else if (keyword === 'help') {
    const contact = settings.directNumber || settings.contactEmail;
    if (appAnswers && message.workerReplied !== 'help' && queuedSince(db, phone, 'reply', now - DAY, 'help') === 0) {
      reply('reply', tr(language, '{business}: For help, contact {contact}. Msg & data rates may apply. Reply STOP to cancel.', { business, contact }), 'help');
    }
  } else if (keyword === 'join' || keyword === 'start') {
    if (fromOwner) write(db, 'ownerStopped', false);
    const ids = contactsWith(db, phone);
    const subscribed = ids.length > 0 && !stoppedAt(db, phone) && ids.every((id) => getContact(db, id).smsStatus === 'opted_in');
    if (subscribed) {
      if (queuedSince(db, phone, 'reply', now - DAY, 'already') === 0) {
        reply('reply', tr(language, '{business}: You are already subscribed. Reply STOP to unsubscribe.', { business }), 'already');
      }
    } else if (stoppedAt(db, phone) <= message.at) {
      requestOptIn(ctx, phone, `text ${keyword === 'join' ? 'JOIN' : 'START'}`, {}, message.at);
    }
  } else if (keyword === 'yes' && confirm(ctx, phone, message)) {
    reply('reply', tr(language, '{business}: You\'re subscribed. Up to {count} msgs/month. Msg & data rates may apply. Reply STOP to cancel, HELP for help.', { business, count: settings.messagesPerMonth }), 'welcome');
  } else {
    ordinary = true;
    flagged = !fromOwner && soundsLikeStop(message.body);
    if (flagged) {
      db.prepare("UPDATE contacts SET sms_hold = 'Their message may be asking you to stop' WHERE workspace_id = ? AND phone = ?")
        .run(db.workspace, phone);
    }
  }

  const contactId = contactsWith(db, phone)[0] ?? null;
  const inboxId = Number(
    db.prepare('INSERT INTO inbox (from_phone, contact_id, body, pictures, keyword, flagged, read, at) VALUES (?,?,?,?,?,?,?,?)')
      .run(phone, contactId, message.body.slice(0, 2000), Math.max(message.pictures, pictures.length),
        ordinary ? '' : keyword!, flagged ? 1 : 0, ordinary ? 0 : 1, message.at).lastInsertRowid,
  );
  for (const picture of pictures) {
    db.prepare('INSERT INTO inbox_media (inbox_id, type, data) VALUES (?, ?, ?)').run(inboxId, picture.type, picture.data);
  }

  if (!ordinary || !live) return;
  if (fromOwner) {
    if (fresh && queuedSince(db, phone, 'reply', now - DAY, 'owner') === 0) {
      reply('reply', tr(languageFor(db), '{business}: Texts you send here do not reach customers. Tap the customer\'s number in the forwarded message and text them from your phone.', { business }), 'owner');
    }
    return;
  }

  // From the owner's own phone, customers' replies are already in her Messages: nothing to forward.
  if (settings.forwardTo && !phoneMode && now - message.at < DAY) {
    const owner = languageFor(db);
    const name = contactId ? oneLine(displayName(getContact(db, contactId)), 60) : tr(owner, 'Someone new');
    const attachments = pictures.map((p) => publish(db, p.data, p.type, now));
    const missing = Math.max(0, message.pictures - pictures.length);
    const header = tr(owner, '{name} {phone} texted your business number:', { name, phone });
    const lines = [
      `${flagged ? `${tr(owner, 'MAY WANT TO STOP.')} ` : ''}${fresh ? '' : `${tr(owner, '(Delayed)')} `}${header}`,
      // Braces are swapped so the final placeholder check cannot block a customer's own words.
      message.body.replace(/[{｛]/g, '(').replace(/[}｝]/g, ')').replace(/<</g, '‹‹').replace(/%/g, '％').replace(/\[/g, '(').replace(/\]/g, ')').slice(0, 1200),
      missing ? tr(owner, '(Attachments that could not be forwarded: {count})', { count: missing }) : '',
    ];
    enqueue(db, { kind: 'forward', to: settings.forwardTo, body: lines.filter(Boolean).join('\n'), contactId, attachments }, now);
  }

  // The automatic note is never sent to someone who may be asking to stop.
  if (!flagged && !phoneMode && settings.autoReply && settings.directNumber && fresh && !stoppedAt(db, phone) &&
      queuedSince(db, phone, 'reply', now - AUTO_REPLY_EVERY_MS, 'auto') === 0) {
    reply('reply', tr(language, '{business}: Thanks! This number is for updates only. Text or call me directly at {number}.', { business, number: settings.directNumber }), 'auto');
  }
}
