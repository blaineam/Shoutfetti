// The few parts of Twilio's REST API that Shoutfetti uses.
// https://www.twilio.com/docs/messaging/api/message-resource
import { createHmac, timingSafeEqual } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';

export interface Credentials {
  accountSid: string;
  authToken: string;
  /** A phone number in +1... form, or a Messaging Service SID (MG...). */
  sender: string;
  /** The number customers see and text. Needed to read incoming messages. */
  number: string;
}

export interface RemoteMessage {
  sid: string;
  from: string;
  to: string;
  body: string;
  status: string;
  direction: string;
  errorCode: number | null;
  pictures: number;
  at: number;
}

export interface OwnedNumber {
  sid: string;
  number: string;
  name: string;
  sms: boolean;
  mms: boolean;
  smsUrl: string;
  smsMethod: string;
  /** A Twilio "application" that overrides the address above. */
  smsApplicationSid: string;
}

export class TwilioError extends Error {
  /**
   * rejected: Twilio refused it, so it was not sent. busy: refused for now.
   * auth: the sign-in is wrong. unknown: it may or may not have been accepted.
   */
  outcome: 'rejected' | 'busy' | 'auth' | 'unknown';
  code: number | null;
  constructor(message: string, outcome: TwilioError['outcome'], code: number | null = null) {
    super(message);
    this.outcome = outcome;
    this.code = code;
  }
}

const TIMEOUT_MS = 20_000;
const MAX_PAGES = 50;

type Json = Record<string, any>;

const toMessage = (m: Json): RemoteMessage => ({
  sid: String(m.sid), from: String(m.from ?? ''), to: String(m.to ?? ''), body: String(m.body ?? ''),
  status: String(m.status ?? ''), direction: String(m.direction ?? ''),
  errorCode: m.error_code ? Number(m.error_code) : null, pictures: Number(m.num_media ?? 0),
  at: Date.parse(m.date_sent || m.date_created) || 0,
});

export class Twilio {
  credentials: Credentials;
  base: string;

  constructor(credentials: Credentials, base = 'https://api.twilio.com') {
    this.credentials = credentials;
    this.base = base;
  }

  get #authorization() {
    return `Basic ${Buffer.from(`${this.credentials.accountSid}:${this.credentials.authToken}`).toString('base64')}`;
  }

  get #account() {
    return `/2010-04-01/Accounts/${encodeURIComponent(this.credentials.accountSid)}`;
  }

  async #request(path: string, form?: URLSearchParams): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      response = await fetch(new URL(path, this.base), {
        method: form ? 'POST' : 'GET',
        headers: { authorization: this.#authorization },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new TwilioError(msg('Twilio could not be reached.'), 'unknown');
    }
    if (response.ok && data) return data;
    const code = data?.code ? Number(data.code) : null;
    const detail = msg('Twilio answered {status}{value}', { status: response.status, value: code ? msg(' (error {code})', { code: code }) : '' });
    if (response.status === 401 || response.status === 403) throw new TwilioError(msg('{detail}. Check the account sign-in.', { detail: detail }), 'auth', code);
    if (response.status === 429) throw new TwilioError(detail, 'busy', code);
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new TwilioError(`${detail}${data?.message ? `: ${String(data.message).slice(0, 200)}` : ''}`, 'rejected', code);
    }
    throw new TwilioError(detail, 'unknown', code);
  }

  async check(): Promise<void> {
    await this.#request(`${this.#account}.json`);
  }

  /** The phone numbers on this account. */
  async numbers(): Promise<OwnedNumber[]> {
    let path: string | null = `${this.#account}/IncomingPhoneNumbers.json?PageSize=100`;
    const found: OwnedNumber[] = [];
    for (let page = 0; path && page < 10; page++) {
      const data: Json = await this.#request(path);
      if (!Array.isArray(data.incoming_phone_numbers)) throw new TwilioError(msg('Twilio sent an unexpected answer.'), 'unknown');
      for (const n of data.incoming_phone_numbers as Json[]) {
        found.push({
          sid: String(n.sid), number: String(n.phone_number), name: String(n.friendly_name ?? ''),
          sms: Boolean(n.capabilities?.sms), mms: Boolean(n.capabilities?.mms),
          smsUrl: String(n.sms_url ?? ''), smsMethod: String(n.sms_method ?? ''), smsApplicationSid: String(n.sms_application_sid ?? ''),
        });
      }
      path = data.next_page_uri ?? null;
    }
    return found;
  }

  /** Tells Twilio where to deliver this number's incoming texts. Changes nothing else. */
  async setSmsWebhook(numberSid: string, url: string): Promise<void> {
    if (!/^PN[0-9a-fA-F]{32}$/.test(numberSid)) throw new TwilioError(msg('Twilio sent an unexpected answer.'), 'unknown');
    await this.#request(`${this.#account}/IncomingPhoneNumbers/${numberSid}.json`, new URLSearchParams({ SmsUrl: url, SmsMethod: 'POST' }));
  }

  /** There is no idempotency key, so callers must never repeat a send whose outcome is unknown. */
  async send(message: { to: string; body: string; mediaUrls?: string[]; statusCallback?: string }): Promise<string> {
    const form = new URLSearchParams({ To: message.to, Body: message.body });
    form.set(this.credentials.sender.startsWith('MG') ? 'MessagingServiceSid' : 'From', this.credentials.sender);
    for (const url of message.mediaUrls ?? []) form.append('MediaUrl', url);
    if (message.statusCallback) form.set('StatusCallback', message.statusCallback);
    const data = await this.#request(`${this.#account}/Messages.json`, form);
    if (typeof data.sid !== 'string') throw new TwilioError(msg('Twilio sent an unexpected answer.'), 'unknown');
    return data.sid;
  }

  /**
   * Messages newer than `since`, newest first as Twilio lists them. Dates are checked here rather
   * than relying on a server-side filter. Throws rather than returning a partial list.
   */
  async list(filter: { To?: string; From?: string }, since: number): Promise<RemoteMessage[]> {
    let path: string | null = `${this.#account}/Messages.json?${new URLSearchParams({ ...filter, PageSize: '200' })}`;
    const found: RemoteMessage[] = [];
    for (let page = 0; path; page++) {
      if (page >= MAX_PAGES) throw new TwilioError(msg('There are too many messages to check.'), 'unknown');
      const data: Json = await this.#request(path);
      if (!Array.isArray(data.messages)) throw new TwilioError(msg('Twilio sent an unexpected answer.'), 'unknown');
      const messages: RemoteMessage[] = data.messages.map(toMessage);
      found.push(...messages.filter((m) => m.at >= since));
      // A page entirely older than the cutoff means the rest are older too.
      path = messages.length && messages.every((m) => m.at < since) ? null : (data.next_page_uri ?? null);
    }
    return found;
  }

  /** Downloads a picture a customer sent. The sign-in is only ever shown to Twilio's own address. */
  async media(url: string, maxBytes: number): Promise<{ type: string; data: Buffer } | null> {
    const target = new URL(url, this.base);
    if (target.origin !== new URL(this.base).origin) return null;
    try {
      const response = await fetch(target, { headers: { authorization: this.#authorization }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const type = response.headers.get('content-type')?.split(';')[0] ?? '';
      if (!response.ok || !['image/jpeg', 'image/png', 'image/gif'].includes(type)) return null;
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes) return null;
      const data = Buffer.from(await response.arrayBuffer());
      return data.length <= maxBytes ? { type, data } : null;
    } catch {
      return null;
    }
  }
}

/** https://www.twilio.com/docs/usage/security */
export function signature(authToken: string, url: string, params: Record<string, string>): string {
  const text = Object.keys(params).sort().reduce((out, key) => out + key + params[key], url);
  return createHmac('sha1', authToken).update(Buffer.from(text, 'utf8')).digest('base64');
}

export function validSignature(authToken: string, url: string, params: Record<string, string>, given: string): boolean {
  const expected = Buffer.from(signature(authToken, url, params));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
