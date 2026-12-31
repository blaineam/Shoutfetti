// The only pages and addresses anyone can reach without signing in: the sign-up form, the
// policies, pictures Twilio fetches, and Twilio's webhooks (which must be signed by Twilio).
import { randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Config } from '../config.ts';
import { isSuppressed } from '../contacts.ts';
import { type DB, transaction } from '../db.ts';
import { normalizeEmail, normalizePhone, parseBirthday, UserError } from '../normalize.ts';
import { getSettings, languageFor } from '../settings.ts';
import { disclosure, requestOptIn } from './inbound.ts';
import type { EmailContext } from '../email/context.ts';
import { unsubscribeNow } from '../email/events.ts';
import { emailIsLive } from '../email/sender.ts';
import { emailSettings } from '../email/settings.ts';
import { confirmEmail, pendingConfirmation, requestEmailOptIn } from '../email/signup.ts';
import { openToken } from '../email/tokens.ts';
import { handleSendgrid, handleSes } from '../email/webhooks.ts';
import { escape, page, visitorLanguage } from '../public-page.ts';
import { type Language, LANGUAGES, msg } from '../../shared/i18n/core.ts';
import { tr } from '../i18n.ts';
import { fetchPublic, FILE_POLICY } from './public-media.ts';
import { applyDelivery, isLive, type TextingContext } from './sender.ts';
import { credentials, savedCredentials, savedTelnyx, textingSettings } from './settings.ts';
import { validTelnyxSignature } from './telnyx.ts';
import { validSignature } from './twilio.ts';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** Limits on texts the web form can cause, so it cannot be used to pester a stranger. */
export const FORM_LIMITS = { perNumberPerDay: 1, perNumberPerMonth: 3, everyonePerDay: 50 } as const;

export const signupsOpen = (db: DB) => isLive(db) && textingSettings(db).signupOpen;
export const emailSignupsOpen = (db: DB) => emailIsLive(db) && emailSettings(db).signupOpen;

/** Which kinds of sign-up this business has set up at all. */
const offered = (db: DB) => ({
  text: Boolean(textingSettings(db).contactEmail),
  email: Boolean(emailSettings(db).fromAddress && emailSettings(db).postalAddress),
});

export const emailWording = (db: DB, language: Language) =>
  tr(language, 'Also email me news and offers from {business}. I can unsubscribe at any time.', { business: getSettings(db).businessName });

function joinForm(db: DB, language: Language): string {
  const settings = textingSettings(db);
  const text = signupsOpen(db);
  const mail = emailSignupsOpen(db);
  const open = text || mail;
  // Before anything is open, the whole form is shown so it can be reviewed.
  const showText = open ? text : offered(db).text;
  const showEmail = open ? mail || text : true;
  const number = savedCredentials(db)?.number ?? '';
  const say = (key: string, params?: Record<string, string | number>) => escape(tr(language, key, params));
  const months = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(language, { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, i, 15)));
  const optional = `<small>${say('(optional)')}</small>`;
  return `${open ? '' : `<p class="note">${say('Sign-ups are not open yet. This is what the form will look like.')}</p>`}
<form method="post" action="/join?lang=${language}">
<label>${say('First name')} ${optional}<input name="firstName" autocomplete="given-name" maxlength="60"></label>
<label>${say('Last name')} ${optional}<input name="lastName" autocomplete="family-name" maxlength="60"></label>
<div class="row"><label>${say('Birthday month')} ${optional}<select name="month"><option value=""></option>${months.map((m, i) => `<option value="${i + 1}">${escape(m)}</option>`).join('')}</select></label>
<label>${say('Day')}<input name="day" inputmode="numeric" maxlength="2"></label></div>
${showText ? `<h2>${say('Texts')}</h2><label>${say('Mobile number')}<input name="phone" type="tel" autocomplete="tel"></label>
<label class="check"><input type="checkbox" name="sms" value="yes"><span>${escape(disclosure(db, settings, language))} <a href="/terms?lang=${language}">${say('Terms')}</a> · <a href="/privacy?lang=${language}">${say('Privacy Policy')}</a></span></label>` : ''}
${showEmail ? `<h2>${say('Email')}</h2><label>${say('Email address')}<input name="email" type="email" autocomplete="email" maxlength="200"></label>
<label class="check"><input type="checkbox" name="emailConsent" value="yes"><span>${escape(emailWording(db, language))}</span></label>` : ''}
<div class="hp" aria-hidden="true"><label>${say('Leave this empty')}<input name="website" tabindex="-1" autocomplete="off"></label></div>
<button${open ? '' : ' disabled'}>${say('Yes, sign me up!')}</button></form>
${showText && number ? `<p><small>${say('You can also text JOIN to {number}. By doing so you ask to receive these marketing texts, up to {count} per month. Consent is not a condition of purchase. Message and data rates may apply. Reply STOP to cancel, HELP for help.', { number, count: settings.messagesPerMonth })}</small></p>` : ''}`;
}

function policies(db: DB, language: Language): { terms: string; privacy: string } {
  const settings = textingSettings(db);
  const business = getSettings(db).businessName || tr(language, 'This business');
  const contact = settings.contactEmail || emailSettings(db).replyTo || '';
  const postal = emailSettings(db).postalAddress;
  const params = { business, count: settings.messagesPerMonth, contact, address: postal };
  const p = (key: string) => `<p>${escape(tr(language, key, params))}</p>`;
  const h = (key: string) => `<h2>${escape(tr(language, key))}</h2>`;
  const reach = contact ? p('To reach us, email {contact}.') : '';
  const mail = offered(db).email
    ? `${h('Email')}${p('{business} sends news and offers by email to people who ask for it, after they confirm their address. Every marketing email has an unsubscribe link, which works at once.')}${postal ? p('Postal address: {address}') : ''}`
    : '';
  return {
    terms: [
      h('SMS Terms'),
      p('{business} sends recurring marketing text messages, including promotions, event invitations and birthday greetings, to people who sign up and confirm by replying YES. Up to {count} marketing messages per month. You may also get replies to messages you send.'),
      p('Consent is not a condition of any purchase. Message and data rates may apply.'),
      p('To stop, reply STOP to any message. You may get one message confirming it. To rejoin, text JOIN. For help, reply HELP.'),
      reach,
      p('Carriers are not liable for delayed or undelivered messages.'),
      mail,
    ].join(''),
    privacy: [
      p('This Privacy Policy explains how {business} collects and uses your information.'),
      h('What is collected'),
      p('The mobile number or email address you give, and anything else you choose to add, such as your name or birthday; the record of your consent; messages you send to the business; and whether messages to you could not be delivered.'),
      h('How it is used'), p('To send the messages you asked for, to answer you, and to keep proof of your choices.'),
      h('Sharing'),
      `<p><strong>${escape(tr(language, 'We do not sell or share your SMS opt-in data or personal information with third parties for marketing purposes.'))}</strong></p>`,
      p('They are shared only with the services needed to deliver messages, such as the text messaging provider, phone carriers and email provider, or when the law requires it.'),
      h('Your choices'),
      p('Reply STOP to stop texts. Use the unsubscribe link to stop email. To see, correct or delete your information, contact {business}. A record of an opt-out is kept so that you are not contacted again.'),
      reach,
    ].join(''),
  };
}

const button = (language: Language, label: string) => `<form method="post"><button>${escape(tr(language, label))}</button></form>`;
const line = (language: Language, key: string, params: Record<string, string>) => `<p>${escape(tr(language, key, params))}</p>`;
const isReady = (db: DB) => Boolean(getSettings(db).businessName && (offered(db).text || offered(db).email));

/** What a visitor reads after the form: the same whatever happens, so it cannot reveal who is on the list. */
function thanksBody(db: DB, language: Language, wantsText: boolean, wantsEmail: boolean): string {
  const number = savedCredentials(db)?.number ?? '';
  const contact = textingSettings(db).contactEmail || emailSettings(db).replyTo || emailSettings(db).fromAddress;
  const paragraph = (key: string, params?: Record<string, string>) => `<p>${escape(tr(language, key, params))}</p>`;
  return [
    wantsText ? paragraph('If that number can receive it, you will get a text asking you to reply YES. No text? If you have opted out before, or have tried recently, text JOIN to {number} instead.', { number }) : '',
    wantsEmail ? paragraph('If we can send to that address, you will get an email with a link to confirm. No email? Check your spam folder. If you unsubscribed before, write to {contact}.', { contact }) : '',
    paragraph('Nothing else is sent until you confirm.'),
  ].join('');
}

/** Call inside a transaction. */
function requestTextFromForm(ctx: TextingContext, phone: string, details: Record<string, string>, now: number): void {
  const { db } = ctx;
  const count = (sql: string, ...args: Array<string | number>) => Number(db.prepare(sql).get(...args)!.n);
  // Someone who opted out is never texted because of a form that anyone can fill in.
  if (isSuppressed(db, 'sms', phone)) return;
  const attempts = 'SELECT count(*) AS n FROM signup_attempts WHERE';
  if (count(`${attempts} phone = ? AND at > ?`, phone, now - DAY) >= FORM_LIMITS.perNumberPerDay) return;
  if (count(`${attempts} phone = ? AND at > ?`, phone, now - 30 * DAY) >= FORM_LIMITS.perNumberPerMonth) return;
  if (count(`${attempts} at > ?`, now - DAY) >= FORM_LIMITS.everyonePerDay) return;
  if (count(`SELECT count(*) AS n FROM contacts WHERE workspace_id = ${db.workspace} AND phone = ? AND sms_status = 'opted_in'`, phone)) return;
  db.prepare('INSERT INTO signup_attempts (phone, at) VALUES (?, ?)').run(phone, now);
  requestOptIn(ctx, phone, msg('web sign-up'), details, now);
}

export function publicRoutes(ctx: TextingContext, emailCtx: EmailContext, config: Config, clientOf: (c: Context) => string) {
  const { db, clock } = ctx;
  const app = new Hono();
  const visits = new Map<string, number[]>();
  const limited = (key: string, max: number) => {
    if (visits.size > 5000) visits.clear();
    const recent = (visits.get(key) ?? []).filter((t) => t > clock() - HOUR);
    recent.push(clock());
    visits.set(key, recent);
    return recent.length > max;
  };
  const small = bodyLimit({ maxSize: 64 * 1024 });
  const ready = () => isReady(db);
  const notReady = (c: Context) => c.text('This page is not set up yet.', 404);

  app.get('/healthz', (c) => c.text('ok'));
  const speak = (c: Context) => visitorLanguage(c, languageFor(db));
  const show = (c: Context, title: string, body: (language: Language) => string, status: 200 | 400 | 429 = 200, switchable = '') => {
    const language = speak(c);
    return page(c, language, tr(language, title, { business: getSettings(db).businessName }), body(language), status, switchable);
  };
  app.get('/terms', (c) => (ready() ? show(c, 'Terms & Conditions', (l) => policies(db, l).terms, 200, '/terms') : notReady(c)));
  app.get('/privacy', (c) => (ready() ? show(c, 'Privacy Policy', (l) => policies(db, l).privacy, 200, '/privacy') : notReady(c)));
  app.get('/join', (c) => (ready() ? show(c, 'News from {business}', (l) => joinForm(db, l), 200, '/join') : notReady(c)));

  app.post('/join', small, async (c) => {
    const textOpen = signupsOpen(db);
    const mailOpen = emailSignupsOpen(db);
    const language = speak(c);
    const paragraph = (key: string, params?: Record<string, string>) => `<p>${escape(tr(language, key, params))}</p>`;
    if (!ready() || !(textOpen || mailOpen)) return show(c, 'Sign-ups are not open', () => paragraph('Please try again later.'), 400);
    const origin = c.req.header('origin');
    if (origin !== undefined && origin !== config.publicOrigin) return c.text('This form came from another site.', 403);
    if (limited(clientOf(c), 6)) return show(c, 'Too many tries', () => paragraph('Please wait an hour.'), 429);
    const form = await c.req.parseBody();
    const field = (name: string) => String(form[name] ?? '').trim();
    const again = (problem: string) =>
      show(c, 'Please check the form', () => `<p class="note">${escape(tr(language, problem))}</p>${joinForm(db, language)}`, 400);
    const wantsText = textOpen && field('sms') === 'yes';
    const wantsEmail = field('emailConsent') === 'yes';
    let phone = '';
    let address = '';
    const details: Record<string, string> = { submission: randomBytes(12).toString('hex'), language };
    try {
      if (!wantsText && !(wantsEmail && mailOpen)) return again('Tick a box to say what you would like.');
      if (wantsText) {
        phone = normalizePhone(field('phone')) ?? '';
        if (!phone) return again('Enter your mobile number.');
      }
      if (wantsEmail) {
        address = normalizeEmail(field('email')) ?? '';
        if (!address) return again('Enter your email address.');
        Object.assign(details, { email: address, emailConsent: emailWording(db, language) });
      }
      for (const key of ['firstName', 'lastName']) {
        const value = field(key).replace(/[{}<>[\]%\u0000-\u001f]/g, '').slice(0, 60);
        if (value) details[key] = value;
      }
      if (field('month') && field('day')) {
        const birthday = `${field('month')}/${field('day')}`;
        parseBirthday(birthday);
        details.birthday = birthday;
      }
    } catch (error) {
      // The reasons (a number, address or birthday that cannot be read) have one public wording.
      if (error instanceof UserError) return again('Please check your number, email address and birthday.');
      throw error;
    }
    const thanks = () => show(c, 'One more step', (l) => thanksBody(db, l, wantsText, wantsEmail && mailOpen));
    // A robot filled in the hidden box.
    if (field('website')) return thanks();
    transaction(db, () => {
      const now = clock();
      if (wantsText) requestTextFromForm(ctx, phone, details, now);
      if (wantsEmail) requestEmailOptIn(emailCtx, address, details, emailWording(db, language));
    });
    return thanks();
  });

  const masked = (address: string) => address.replace(/^(.)[^@]*/, '$1•••');
  const badLink = (c: Context) =>
    show(c, 'This link does not work', (l) => line(l, 'It may be incomplete or too old.', {}), 400);

  // Opening a link changes nothing: mail scanners open links. The button, or a mail app's
  // one-click POST (RFC 8058), does it. No sign-in, cookie or redirect is involved.
  app.get('/u/:token', (c) => {
    const token = openToken(db, c.req.param('token'), 'unsubscribe');
    return token
      ? show(c, 'Unsubscribe', (l) => line(l, 'Stop email to {address}?', { address: masked(token.address) }) + button(l, 'Unsubscribe'))
      : badLink(c);
  });
  app.post('/u/:token', small, (c) => {
    const token = openToken(db, c.req.param('token'), 'unsubscribe');
    if (!token) return badLink(c);
    unsubscribeNow(db, token.address, msg('unsubscribe link'), clock());
    return show(c, 'You are unsubscribed', (l) => line(l, 'No more email will go to {address}.', { address: masked(token.address) }));
  });
  app.get('/c/:token', (c) => {
    const found = pendingConfirmation(db, c.req.param('token'), clock());
    return found
      ? show(c, 'Confirm your email', (l) =>
          line(l, 'Get news and offers from {business} at {address}?', { business: getSettings(db).businessName, address: masked(found.address) }) + button(l, 'Confirm'))
      : badLink(c);
  });
  app.post('/c/:token', small, (c) =>
    confirmEmail(db, c.req.param('token'), clock())
      ? show(c, 'You are signed up', (l) => line(l, 'Thank you. You can unsubscribe from any email we send.', {}))
      : badLink(c));

  const reports = bodyLimit({ maxSize: 1024 * 1024 });
  app.post('/hooks/ses', reports, async (c) => {
    try {
      await handleSes(emailCtx, await c.req.text());
    } catch (error) {
      return c.text('Not accepted', error instanceof UserError || error instanceof SyntaxError ? 403 : 500);
    }
    return c.text('ok');
  });
  app.post('/hooks/sendgrid', reports, async (c) => {
    try {
      handleSendgrid(emailCtx, Buffer.from(await c.req.arrayBuffer()),
        c.req.header('x-twilio-email-event-webhook-signature') ?? '', c.req.header('x-twilio-email-event-webhook-timestamp') ?? '');
    } catch (error) {
      return c.text('Not accepted', error instanceof UserError || error instanceof SyntaxError ? 403 : 500);
    }
    return c.body(null, 204);
  });

  app.on(['GET'], '/m/:name', (c) => {
    const found = fetchPublic(db, c.req.param('name'), clock());
    if (!found) return c.text('Not found', 404);
    c.header('Content-Type', found.type);
    c.header('Content-Disposition', `inline; filename="${c.req.param('name').replace(/[^A-Za-z0-9._-]/g, '')}"`);
    c.header('Cache-Control', 'private, max-age=3600');
    c.header('X-Robots-Tag', 'noindex');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', FILE_POLICY);
    return c.body(new Uint8Array(found.data));
  });

  /** Twilio signs the exact address it was given, with every form field. */
  const fromTwilio = async (c: Context): Promise<Record<string, string> | null> => {
    const found = credentials(db, ctx.box);
    if (!found) return null;
    const params: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(await c.req.text())) params[key] = value;
    const requested = new URL(c.req.url);
    const url = `${config.publicOrigin}${requested.pathname}${requested.search}`;
    const given = c.req.header('x-twilio-signature') ?? '';
    return validSignature(found.authToken, url, params, given) && params.AccountSid === found.accountSid ? params : null;
  };
  const twiml = (c: Context) => c.body('<?xml version="1.0" encoding="UTF-8"?><Response/>', 200, { 'Content-Type': 'text/xml' });

  app.post('/hooks/twilio/inbound', small, async (c) => {
    const params = await fromTwilio(c);
    if (!params) return c.text('Not from Twilio', 403);
    if (params.To !== savedCredentials(db)?.number || !params.MessageSid) return twiml(c);
    const pictures = Math.min(10, Number(params.NumMedia ?? 0) || 0);
    await ctx.receive(ctx, {
      sid: params.MessageSid, from: params.From ?? '', body: params.Body ?? '', at: clock(), pictures,
      mediaUrls: Array.from({ length: pictures }, (_, i) => params[`MediaUrl${i}`] ?? '').filter(Boolean),
      optOutType: params.OptOutType,
    });
    return twiml(c);
  });

  app.post('/hooks/twilio/status', small, async (c) => {
    const params = await fromTwilio(c);
    if (!params) return c.text('Not from Twilio', 403);
    applyDelivery(db, params.MessageSid ?? '', params.MessageStatus ?? '', params.ErrorCode ? Number(params.ErrorCode) : null);
    return c.body(null, 204);
  });

  /**
   * Telnyx sends every event for the number to one address, signed with its Ed25519 key: replies to
   * this number, and what happened to each text sent. Anything not signed by that key is refused.
   */
  app.post('/hooks/telnyx', small, async (c) => {
    const saved = savedTelnyx(db);
    if (!saved || textingSettings(db).sendVia !== 'telnyx') return c.text('Not accepted', 403);
    const raw = await c.req.text();
    if (!validTelnyxSignature(saved.publicKey, c.req.header('telnyx-timestamp') ?? '', raw, c.req.header('telnyx-signature-ed25519') ?? '', clock())) {
      return c.text('Not from Telnyx', 403);
    }
    let event: any;
    try {
      event = JSON.parse(raw)?.data;
    } catch {
      return c.text('Not accepted', 400);
    }
    const payload = event?.payload ?? {};
    if (event?.event_type === 'message.received' && payload.direction === 'inbound') {
      const to = Array.isArray(payload.to) ? String(payload.to[0]?.phone_number ?? '') : '';
      const media = (Array.isArray(payload.media) ? payload.media : []).map((m: any) => String(m?.url ?? '')).filter((u: string) => u.startsWith('https://'));
      if (to === saved.number && typeof payload.id === 'string' && payload.id) {
        await ctx.receive(ctx, {
          sid: `telnyx-${payload.id}`, from: String(payload.from?.phone_number ?? ''), body: String(payload.text ?? ''), at: clock(),
          pictures: Math.min(10, media.length), mediaUrls: media.slice(0, 5),
        });
      }
    } else if (event?.event_type === 'message.finalized' && typeof payload.id === 'string') {
      const status = String(Array.isArray(payload.to) ? payload.to[0]?.status ?? '' : '');
      const code = Array.isArray(payload.errors) && payload.errors[0]?.code ? Number(payload.errors[0].code) : null;
      // Telnyx's words, in Twilio's: delivered, undelivered (the carrier refused it), failed (it never left).
      const mapped = status === 'delivered' ? 'delivered' : status === 'delivery_failed' ? 'undelivered' : status === 'sending_failed' ? 'failed' : '';
      if (mapped) applyDelivery(db, payload.id, mapped, code);
    }
    return c.body(null, 200);
  });

  return app;
}

export interface Snapshot {
  key: string;
  status: number;
  html: string;
  csp: string;
}

export interface EdgePages {
  ready: boolean;
  openText: boolean;
  openEmail: boolean;
  language: Language;
  pages: Snapshot[];
}

/**
 * Every public page, drawn once per language, for the Cloudflare Worker to show while this
 * computer is off. The Worker cannot look anything up, so each page is complete. A link
 * that needs a lookup (an email's unsubscribe or confirm link) gets a page that does not
 * name the address; the Worker passes the click to this computer, which checks the link.
 */
export async function edgePages(ctx: TextingContext): Promise<EdgePages> {
  const { db } = ctx;
  const ready = isReady(db);
  const out: EdgePages = { ready, openText: signupsOpen(db), openEmail: emailSignupsOpen(db), language: languageFor(db), pages: [] };
  if (!ready) return out;
  const business = getSettings(db).businessName;
  const app = new Hono();
  app.get('/:name/:lang', (c) => {
    const language = c.req.param('lang') as Language;
    const name = c.req.param('name');
    const show = (title: string, body: string, status: 200 | 400 | 429 = 200, switchable = '') =>
      page(c, language, tr(language, title, { business }), body, status, switchable);
    const note = (key: string) => `<p class="note">${escape(tr(language, key))}</p>${joinForm(db, language)}`;
    switch (name) {
      case 'join': return show('News from {business}', joinForm(db, language), 200, '/join');
      case 'terms': return show('Terms & Conditions', policies(db, language).terms, 200, '/terms');
      case 'privacy': return show('Privacy Policy', policies(db, language).privacy, 200, '/privacy');
      case 'closed': return show('Sign-ups are not open', line(language, 'Please try again later.', {}), 400);
      case 'many': return show('Too many tries', line(language, 'Please wait an hour.', {}), 429);
      case 'tick': return show('Please check the form', note('Tick a box to say what you would like.'), 400);
      case 'bad': return show('Please check the form', note('Please check your number, email address and birthday.'), 400);
      case 'thanks-text': return show('One more step', thanksBody(db, language, true, false));
      case 'thanks-email': return show('One more step', thanksBody(db, language, false, true));
      case 'thanks-both': return show('One more step', thanksBody(db, language, true, true));
      case 'unsub': return show('Unsubscribe', line(language, 'Stop email from {business}?', { business }) + button(language, 'Unsubscribe'));
      case 'unsub-done': return show('You are unsubscribed', line(language, 'No more email will go to this address.', {}));
      case 'confirm': return show('Confirm your email', line(language, 'Get news and offers from {business} by email?', { business }) + button(language, 'Confirm'));
      case 'confirm-done': return show('You are signed up', line(language, 'Thank you. You can unsubscribe from any email we send.', {}));
      default: return c.text('Not found', 404);
    }
  });
  const names = ['join', 'terms', 'privacy', 'closed', 'many', 'tick', 'bad', 'thanks-text', 'thanks-email', 'thanks-both', 'unsub', 'unsub-done', 'confirm', 'confirm-done'];
  for (const language of Object.keys(LANGUAGES) as Language[]) {
    for (const name of names) {
      const response = await app.request(`/${name}/${language}`);
      out.pages.push({
        key: `${name}:${language}`, status: response.status, html: await response.text(),
        csp: response.headers.get('content-security-policy') ?? '',
      });
    }
  }
  return out;
}
