// The few parts of Telnyx's messaging API that Shoutfetti uses. It is a cheaper way to send than Twilio,
// with the same US registration rules. Written from Telnyx's documentation, not yet tried on a real account.
// https://developers.telnyx.com/api/messaging/send-message
import { createPublicKey, verify } from 'node:crypto';
import { msg } from '../../shared/i18n/core.ts';
import { fetchNamed } from '../outbound.ts';
import type { Carrier } from './carrier.ts';
import { type RemoteMessage, TwilioError } from './twilio.ts';

export interface TelnyxCredentials {
  apiKey: string;
  /** The number customers see and text, in +1... form. */
  number: string;
}

const TIMEOUT_MS = 20_000;
type Json = Record<string, any>;

/** The same error class as Twilio's: what matters is whether the message was refused, busy, or may have gone. */
export const TelnyxError = TwilioError;

function outcome(status: number, data: Json | null): { outcome: TwilioError['outcome']; code: number | null; message: string } {
  const first = Array.isArray(data?.errors) ? (data!.errors as Json[])[0] : undefined;
  const code = first?.code ? Number(first.code) : null;
  const detail = msg('Telnyx answered {status}{value}', { status, value: code ? msg(' (error {code})', { code }) : '' });
  if (status === 401 || status === 403) return { outcome: 'auth', code, message: msg('{detail}. Check the account sign-in.', { detail }) };
  if (status === 429) return { outcome: 'busy', code, message: detail };
  if (status >= 400 && status < 500 && status !== 408) {
    const why = String(first?.detail ?? first?.title ?? '').slice(0, 200);
    return { outcome: 'rejected', code, message: why ? `${detail}: ${why}` : detail };
  }
  return { outcome: 'unknown', code, message: detail };
}

export class Telnyx implements Carrier {
  credentials: TelnyxCredentials;
  base: string;
  /** Telnyx has no way to list past messages, so a missed STOP cannot be caught up. Telnyx blocks sending to anyone who texted STOP, and retries its webhooks. */
  readonly history = false;

  constructor(credentials: TelnyxCredentials, base = 'https://api.telnyx.com') {
    this.credentials = credentials;
    this.base = base;
  }

  get number() {
    return this.credentials.number;
  }

  async #request(path: string, body?: Json): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      response = await fetch(new URL(path, this.base), {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${this.credentials.apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new TwilioError(msg('Telnyx could not be reached.'), 'unknown');
    }
    if (response.ok && data) return data;
    const found = outcome(response.status, data);
    throw new TwilioError(found.message, found.outcome, found.code);
  }

  /** The key works and the number is on the account. */
  async check(): Promise<void> {
    const data = await this.#request(`/v2/phone_numbers?${new URLSearchParams({ 'filter[phone_number]': this.credentials.number, 'page[size]': '1' })}`);
    if (!Array.isArray(data.data)) throw new TwilioError(msg('Telnyx sent an unexpected answer.'), 'unknown');
    if (!data.data.some((n: Json) => n.phone_number === this.credentials.number)) {
      throw new TwilioError(msg('That number is not on this Telnyx account.'), 'rejected');
    }
  }

  async send(message: { to: string; body: string; mediaUrls?: string[]; statusCallback?: string }): Promise<string> {
    const request: Json = { from: this.credentials.number, to: message.to, text: message.body };
    if (message.mediaUrls?.length) request.media_urls = message.mediaUrls;
    if (message.statusCallback) {
      request.webhook_url = message.statusCallback;
      request.use_profile_webhooks = false;
    }
    const data = await this.#request('/v2/messages', request);
    const id = data.data?.id;
    if (typeof id !== 'string' || !id) throw new TwilioError(msg('Telnyx sent an unexpected answer.'), 'unknown');
    return id;
  }

  async list(): Promise<RemoteMessage[]> {
    return [];
  }

  /** A picture a customer sent: Telnyx gives a temporary public address, so no sign-in is sent. */
  async media(url: string, maxBytes: number): Promise<{ type: string; data: Buffer } | null> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return null;
    }
    if (target.protocol !== 'https:' && target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') return null;
    try {
      const response = await fetchNamed(target, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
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

/** A webhook older or newer than this is refused, so a captured one cannot be replayed later. */
export const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Telnyx signs `timestamp|body` with an Ed25519 key. The public key is shown in the Telnyx portal as base64.
 * https://developers.telnyx.com/docs/messaging/messages/receiving-webhooks
 */
export function validTelnyxSignature(publicKey: string, timestamp: string, rawBody: string, given: string, now: number): boolean {
  try {
    const key = Buffer.from(publicKey, 'base64');
    const seconds = Number(timestamp);
    if (key.length !== 32 || !Number.isFinite(seconds) || Math.abs(now - seconds * 1000) > WEBHOOK_TOLERANCE_MS) return false;
    const signature = Buffer.from(given, 'base64');
    if (signature.length !== 64) return false;
    const pub = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, key]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(`${timestamp}|${rawBody}`, 'utf8'), pub, signature);
  } catch {
    return false;
  }
}
