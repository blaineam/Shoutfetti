// The Worker's sender: it sends texts the owner's computer has ALREADY approved, so the
// computer can be asleep or off. Nothing here decides who may be texted.
//
//   - The computer checks consent, limits and wording when the owner approves a send, then hands
//     over only that batch: each person's number and finished message. The Worker never receives
//     the address book.
//   - A Cron Trigger sends the batch at its pace, inside sending hours, through the owner's own
//     Twilio account. The Twilio sign-in is stored sealed (AES-GCM, with a key made from
//     EDGE_KEY), so a leaked database alone reveals neither it nor any number or message.
//   - STOP is honored at once. A signed STOP from Twilio puts the number on a stop list (kept as
//     a keyed hash), and every queued message is checked against it right before sending.
//   - Results wait here until the computer next connects and collects them. A message's text and
//     number are wiped the moment it is sent, skipped or cancelled.
//
// Sending is opt-in: until the computer sends its setup (PUT /_edge/sender/setup) this file does
// nothing, and the Worker holds no Twilio secret.
import { keywordOf } from '../src/shared/keywords.ts';
import { msg } from '../src/shared/i18n/core.ts';
import { finalDelivery, type Hours, isOpen, nextOpen, outcomeFor, type Outcome } from '../src/shared/sending.ts';
import type { Database, Env, Statement } from './worker.ts';

export const SENDER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS batches (ref INTEGER PRIMARY KEY, state TEXT NOT NULL, next_at INTEGER NOT NULL,
    wave_size INTEGER NOT NULL DEFAULT 0, wave_gap_minutes INTEGER NOT NULL DEFAULT 0, wave_sent INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS sends (id INTEGER PRIMARY KEY AUTOINCREMENT, batch INTEGER NOT NULL, ref INTEGER NOT NULL,
    payload TEXT NOT NULL, addr TEXT NOT NULL, status TEXT NOT NULL, sid TEXT, error_code INTEGER, reason TEXT NOT NULL DEFAULT '',
    not_before INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER, done_at INTEGER, dirty INTEGER NOT NULL DEFAULT 0, UNIQUE (batch, ref))`,
  'CREATE INDEX IF NOT EXISTS sends_next ON sends (batch, status, not_before)',
  'CREATE INDEX IF NOT EXISTS sends_sid ON sends (sid)',
  'CREATE TABLE IF NOT EXISTS stops (addr TEXT PRIMARY KEY, at INTEGER NOT NULL)',
];

export interface SenderRules extends Hours {
  dailyCap: number;
  secondsBetween: number;
}
export interface SenderSetup {
  accountSid: string;
  authToken: string;
  /** A phone number in +1... form, or a Messaging Service SID (MG...). */
  sender: string;
  /** The Worker's own public address, for Twilio's delivery reports. */
  origin: string;
  rules: SenderRules;
}
export interface HandedSend {
  ref: number;
  to: string;
  body: string;
  media: string[];
}
interface Payload {
  to: string;
  body: string;
  media: string[];
}

const MAX_BODY = 256 * 1024;
const MAX_SENDS_PER_REQUEST = 100;
const DEFAULT_BUDGET = 40;
const TICK_MS = 50_000;
const KEEP_DONE_DAYS = 14;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const bad = (text = 'Bad request') => new Response(text, { status: 400, headers: { 'content-type': 'text/plain' } });

// ---- Sealing -----------------------------------------------------------------------------

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

interface Keys {
  seal: CryptoKey;
  mac: CryptoKey;
}

/** Two keys made from EDGE_KEY: one seals text, one makes the keyed hashes of phone numbers. */
async function keysFor(env: Env): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(env.EDGE_KEY ?? ''), 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('shoutfetti-sender'), info: encoder.encode(info) }, base, algorithm, false, usages);
  return {
    seal: await derive('seal-v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    mac: await derive('address-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
  };
}

async function seal(keys: Keys, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.seal, encoder.encode(JSON.stringify(value))));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return `v1.${toBase64(out)}`;
}

async function open<T>(keys: Keys, sealed: string): Promise<T> {
  const bytes = fromBase64(sealed.replace(/^v1\./, ''));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, keys.seal, bytes.slice(12));
  return JSON.parse(decoder.decode(plain)) as T;
}

/** The stop list keeps no numbers, only this keyed hash of each. */
async function addressOf(keys: Keys, phone: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', keys.mac, encoder.encode(phone.trim())));
  return [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- Small database helpers -----------------------------------------------------------------

type Row = Record<string, any>;
const first = (db: Database, sql: string, ...values: Array<string | number | null>) => db.prepare(sql).bind(...values).first<Row>();
const run = (db: Database, sql: string, ...values: Array<string | number | null>) => db.prepare(sql).bind(...values).run();

async function metaGet(db: Database, key: string): Promise<string | null> {
  return (await first(db, 'SELECT value FROM meta WHERE key = ?', key))?.value ?? null;
}
const metaSet = (db: Database, key: string, value: string) =>
  run(db, 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);

async function setupOf(env: Env, keys: Keys): Promise<SenderSetup | null> {
  const sealed = await metaGet(env.DB, 'sender');
  if (!sealed) return null;
  try {
    return await open<SenderSetup>(keys, sealed);
  } catch {
    // EDGE_KEY changed: what was sealed with the old one cannot be opened. The computer sends it again.
    return null;
  }
}

const wipe = "payload = '', done_at = ?";

// ---- Twilio's signature, as the Worker checks it -------------------------------------------

/** https://www.twilio.com/docs/usage/security */
export async function twilioSignatureOk(authToken: string, url: string, params: Record<string, string>, given: string): Promise<boolean> {
  const text = Object.keys(params).sort().reduce((out, key) => out + key + params[key], url);
  const key = await crypto.subtle.importKey('raw', encoder.encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const expected = toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text))));
  if (expected.length !== given.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// ---- Twilio's messages API ---------------------------------------------------------------

class SendFailure extends Error {
  outcome: Outcome;
  code: number | null;
  constructor(message: string, outcome: Outcome, code: number | null) {
    super(message);
    this.outcome = outcome;
    this.code = code;
  }
}

async function twilioSend(setup: SenderSetup, base: string, message: Payload, fetchImpl: typeof fetch): Promise<string> {
  const form = new URLSearchParams({ To: message.to, Body: message.body });
  form.set(setup.sender.startsWith('MG') ? 'MessagingServiceSid' : 'From', setup.sender);
  for (const url of message.media) form.append('MediaUrl', url);
  form.set('StatusCallback', `${setup.origin}/hooks/twilio/status`);
  let response: Response;
  let data: Row | null;
  try {
    response = await fetchImpl(`${base}/2010-04-01/Accounts/${encodeURIComponent(setup.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${setup.accountSid}:${setup.authToken}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      // Workers do not accept redirect: 'error'. A redirect is simply not a success below.
      body: form, redirect: 'manual', signal: AbortSignal.timeout(20_000),
    });
    data = (await response.json().catch(() => null)) as Row | null;
  } catch {
    throw new SendFailure(msg('Twilio could not be reached.'), 'unknown', null);
  }
  if (response.ok && typeof data?.sid === 'string') return data.sid;
  if (response.ok) throw new SendFailure(msg('Twilio sent an unexpected answer.'), 'unknown', null);
  const { outcome, code, message: text } = outcomeFor(response.status, data);
  throw new SendFailure(text, outcome, code);
}

// ---- The sending loop (a Cron Trigger calls this every minute) ------------------------------

export interface SenderOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

/** The same protections the computer's sender has: many failures, or many opt-outs, pause a batch. */
async function checkHealth(env: Env, batch: number): Promise<void> {
  const recent = (await env.DB.prepare(
    `SELECT status FROM sends WHERE batch = ? AND status IN ('sent','delivered','undelivered','failed') ORDER BY attempted_at DESC, id DESC LIMIT 10`,
  ).bind(batch).all<{ status: string }>()).results;
  if (recent.filter((r) => r.status === 'failed' || r.status === 'undelivered').length >= 5) {
    await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
      msg('Paused: many recent messages failed. Check why before continuing.'), batch);
    return;
  }
  const counts = await first(env.DB,
    `SELECT count(*) AS sent, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stops WHERE addr = s.addr)) AS left_list
       FROM sends s WHERE batch = ? AND status IN ('sent','delivered','undelivered')`, batch);
  const limit = Math.max(3, Math.ceil(Number(counts?.sent ?? 0) * 0.05));
  const flagged = `optouts-ok-${batch}`;
  if (Number(counts?.left_list ?? 0) >= limit && !await metaGet(env.DB, flagged)) {
    await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
      msg('Paused: {left_list} people opted out after this message.', { left_list: Number(counts?.left_list ?? 0) }), batch);
    await metaSet(env.DB, flagged, '1');
  }
}

export async function runSender(env: Env, options: SenderOptions = {}): Promise<{ attempted: number }> {
  if (!env.EDGE_KEY) return { attempted: 0 };
  const clock = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fetchImpl = options.fetch ?? fetch;
  const keys = await keysFor(env);
  let used = 1;
  const setup = await setupOf(env, keys);
  if (!setup) return { attempted: 0 };
  const base = env.TWILIO_API ?? 'https://api.twilio.com';
  // Cloudflare's free plan allows about fifty database calls and fetches per run, so stop short of it.
  const budget = Number(env.SENDER_BUDGET) || DEFAULT_BUDGET;
  const deadline = clock() + TICK_MS;
  let attempted = 0;
  used++;
  let today = Number((await first(env.DB, 'SELECT count(*) AS n FROM sends WHERE attempted_at > ?', clock() - 24 * 3600 * 1000))?.n ?? 0);

  while (used + 4 <= budget && clock() < deadline) {
    const now = clock();
    used++;
    const batch = await first(env.DB, "SELECT * FROM batches WHERE state IN ('scheduled','sending') AND next_at <= ? ORDER BY next_at, ref LIMIT 1", now);
    if (!batch) break;
    const later = (at: number, note: string) => { used++; return run(env.DB, 'UPDATE batches SET next_at = ?, note = ?, dirty = 1 WHERE ref = ?', at, note, batch.ref); };
    if (!isOpen(setup.rules, now)) {
      await later(nextOpen(setup.rules, now) ?? now + 3600 * 1000, msg('Waiting for sending hours.'));
      continue;
    }
    if (today >= setup.rules.dailyCap) {
      await later(now + 15 * 60 * 1000, msg('Waiting: today’s sending limit is reached.'));
      continue;
    }
    used++;
    const row = await first(env.DB,
      `SELECT s.id, s.ref, s.payload, s.addr, EXISTS (SELECT 1 FROM stops WHERE addr = s.addr) AS stopped
         FROM sends s WHERE s.batch = ? AND s.status = 'queued' AND s.not_before <= ? ORDER BY s.id LIMIT 1`, batch.ref, now);
    if (!row) {
      used++;
      const waiting = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE batch = ? AND status IN ('queued','sending')", batch.ref);
      if (Number(waiting?.n ?? 0) === 0) await run(env.DB, "UPDATE batches SET state = 'done', note = '', dirty = 1 WHERE ref = ?", batch.ref);
      else await run(env.DB, 'UPDATE batches SET next_at = ? WHERE ref = ?', now + 30_000, batch.ref);
      continue;
    }
    if (row.stopped) {
      used++;
      await run(env.DB, `UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE id = ? AND status = 'queued'`, msg('Opted out'), now, row.id);
      continue;
    }
    used++;
    const claimed = await first(env.DB, "UPDATE sends SET status = 'sending', attempted_at = ? WHERE id = ? AND status = 'queued' RETURNING id", now, row.id);
    if (!claimed) continue;
    let payload: Payload;
    try {
      payload = await open<Payload>(keys, row.payload);
    } catch {
      used++;
      await run(env.DB, `UPDATE sends SET status = 'failed', reason = ?, dirty = 1, ${wipe} WHERE id = ?`, msg('Unexpected problem'), now, row.id);
      continue;
    }
    used++;
    attempted++;
    today++;
    let sid: string | null = null;
    let failure: SendFailure | null = null;
    try {
      sid = await twilioSend(setup, base, payload, fetchImpl);
    } catch (error) {
      failure = error instanceof SendFailure ? error : new SendFailure(msg('Unexpected problem'), 'unknown', null);
    }
    const done = clock();
    const statements: Statement[] = [];
    let advance = true;
    if (sid) {
      statements.push(env.DB.prepare(`UPDATE sends SET status = 'sent', sid = ?, reason = '', dirty = 1, ${wipe} WHERE id = ?`).bind(sid, done, row.id));
    } else if (failure!.outcome === 'busy') {
      statements.push(env.DB.prepare("UPDATE sends SET status = 'queued', not_before = ?, reason = ?, dirty = 1 WHERE id = ?").bind(done + 60_000, failure!.message, row.id));
      advance = false;
    } else if (failure!.outcome === 'auth') {
      statements.push(env.DB.prepare("UPDATE sends SET status = 'queued', not_before = ?, reason = ?, dirty = 1 WHERE id = ?").bind(done + 15 * 60_000, failure!.message, row.id));
      statements.push(env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ?").bind(failure!.message, batch.ref));
      advance = false;
    } else if (failure!.outcome === 'rejected') {
      statements.push(env.DB.prepare(`UPDATE sends SET status = 'failed', reason = ?, error_code = ?, dirty = 1, ${wipe} WHERE id = ?`).bind(failure!.message, failure!.code, done, row.id));
      if (failure!.code === 21610) statements.push(env.DB.prepare('INSERT OR IGNORE INTO stops (addr, at) VALUES (?, ?)').bind(row.addr, done));
    } else {
      statements.push(env.DB.prepare('UPDATE sends SET status = ?, reason = ?, dirty = 1 WHERE id = ?')
        .bind('unknown', msg('{message} It may or may not have been sent.', { message: failure!.message }), row.id));
      statements.push(env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ?")
        .bind(msg('Paused: a send had no clear answer. Check it before continuing.'), batch.ref));
      advance = false;
    }
    if (advance) {
      // Waves, as on the computer: after a wave the batch waits before the next.
      const inWave = Number(batch.wave_sent) + 1;
      const waveDone = Number(batch.wave_size) > 0 && inWave >= Number(batch.wave_size);
      statements.push(env.DB.prepare("UPDATE batches SET state = 'sending', wave_sent = ?, next_at = ?, note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')")
        .bind(waveDone ? 0 : inWave, waveDone ? done + Number(batch.wave_gap_minutes) * 60_000 : done, waveDone ? msg('Waiting for the next wave.') : '', batch.ref));
    }
    await env.DB.batch(statements);
    used++;
    if (!sid) {
      used++;
      await checkHealth(env, batch.ref);
    }
    if (setup.rules.secondsBetween > 0 && clock() < deadline) await sleep(setup.rules.secondsBetween * 1000);
  }
  // Old finished batches and their results go after two weeks.
  const cutoff = clock() - KEEP_DONE_DAYS * 24 * 3600 * 1000;
  if (used + 3 <= budget) {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM sends WHERE done_at IS NOT NULL AND done_at < ? AND dirty = 0`).bind(cutoff),
      env.DB.prepare(`DELETE FROM batches WHERE state IN ('done','cancelled') AND created_at < ? AND dirty = 0 AND NOT EXISTS (SELECT 1 FROM sends WHERE batch = batches.ref)`).bind(cutoff),
      env.DB.prepare('DELETE FROM stops WHERE at < ?').bind(clock() - 400 * 24 * 3600 * 1000),
    ]);
  }
  return { attempted };
}

// ---- What Twilio tells the public address (called after the app's own queue is filled) -------

/**
 * Acts on Twilio's own reports, but only when their signature is right: a STOP puts the number on
 * the stop list and cancels what is queued for it, and a delivery report is kept for the computer.
 * Never throws: the report is already safely queued.
 */
export async function actOnTwilio(env: Env, request: Request, body: Uint8Array, path: string, now: number): Promise<void> {
  try {
    if (!env.EDGE_KEY) return;
    const keys = await keysFor(env);
    const setup = await setupOf(env, keys);
    if (!setup) return;
    const params = Object.fromEntries(new URLSearchParams(decoder.decode(body)));
    // Twilio signs the address it was told to call, which is the one the computer gave it: the same
    // address the computer checks against. Not whatever address this request happened to arrive on.
    const url = new URL(request.url);
    if (!await twilioSignatureOk(setup.authToken, `${setup.origin}${url.pathname}${url.search}`, params, request.headers.get('x-twilio-signature') ?? '')) return;
    if (path === '/hooks/twilio/inbound') {
      const stop = params.OptOutType === 'STOP' || keywordOf(params.Body ?? '') === 'stop';
      if (!stop || !params.From) return;
      const addr = await addressOf(keys, params.From);
      await env.DB.batch([
        env.DB.prepare('INSERT INTO stops (addr, at) VALUES (?, ?) ON CONFLICT (addr) DO UPDATE SET at = excluded.at').bind(addr, now),
        env.DB.prepare(`UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE addr = ? AND status = 'queued'`).bind(msg('Opted out'), now, addr),
      ]);
    } else if (path === '/hooks/twilio/status' && params.MessageSid) {
      const status = finalDelivery(params.MessageStatus ?? '');
      if (!status) return;
      const code = params.ErrorCode ? Number(params.ErrorCode) : null;
      const row = await first(env.DB, 'SELECT id, batch, addr, status FROM sends WHERE sid = ?', params.MessageSid);
      // Reports arrive out of order; a final one is never replaced by an earlier stage.
      if (!row || row.status !== 'sent') return;
      const statements = [env.DB.prepare('UPDATE sends SET status = ?, error_code = ?, dirty = 1 WHERE id = ?').bind(status, code, row.id)];
      if (code === 21610) statements.push(env.DB.prepare('INSERT OR IGNORE INTO stops (addr, at) VALUES (?, ?)').bind(row.addr, now));
      await env.DB.batch(statements);
      await checkHealth(env, Number(row.batch));
    }
  } catch (error) {
    console.error(`SENDER: ${(error as Error).stack ?? String(error)}`);
  }
}

// ---- What the computer may do ---------------------------------------------------------------

const validRules = (value: unknown): value is SenderRules => {
  const r = value as SenderRules | null;
  if (!r || !Array.isArray(r.timeZones) || r.timeZones.length === 0 || r.timeZones.length > 8) return false;
  try {
    for (const zone of r.timeZones) new Intl.DateTimeFormat('en-US', { timeZone: String(zone) });
  } catch {
    return false;
  }
  const whole = (n: unknown, low: number, high: number) => Number.isInteger(n) && (n as number) >= low && (n as number) <= high;
  return whole(r.startHour, 0, 23) && whole(r.endHour, 1, 24) && r.startHour < r.endHour && whole(r.dailyCap, 1, 100_000) && whole(r.secondsBetween, 0, 3600);
};

async function readJson(request: Request): Promise<Row | null> {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? value as Row : null;
  } catch {
    return null;
  }
}

const isRef = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
const isPhone = (s: unknown): s is string => typeof s === 'string' && /^\+[1-9]\d{6,14}$/.test(s);

export async function senderRequest(env: Env, request: Request, path: string, now: number): Promise<Response | null> {
  if (!path.startsWith('/_edge/sender')) return null;
  const keys = await keysFor(env);

  if (path === '/_edge/sender/setup' && request.method === 'PUT') {
    const body = await readJson(request);
    const rules = body?.rules;
    if (!body || typeof body.accountSid !== 'string' || !/^AC[0-9a-fA-F]{32}$/.test(body.accountSid) || typeof body.authToken !== 'string' || !body.authToken
      || typeof body.sender !== 'string' || !/^(\+[1-9]\d{6,14}|MG[0-9a-fA-F]{32})$/.test(body.sender)
      || typeof body.origin !== 'string' || !/^https:\/\/[^/\s]+$/.test(body.origin) || !validRules(rules)) return bad();
    const setup: SenderSetup = {
      accountSid: body.accountSid, authToken: body.authToken, sender: body.sender, origin: body.origin,
      rules: { timeZones: rules.timeZones.map(String), startHour: rules.startHour, endHour: rules.endHour, dailyCap: rules.dailyCap, secondsBetween: rules.secondsBetween },
    };
    await metaSet(env.DB, 'sender', await seal(keys, setup));
    return json({ ok: true });
  }

  if (path === '/_edge/sender' && request.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM meta WHERE key = 'sender'"),
      env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE state IN ('scheduled','sending')").bind(msg('Paused: sending from the Cloudflare Worker was switched off.')),
    ]);
    return json({ ok: true });
  }

  if (path === '/_edge/sender/batch' && request.method === 'POST') {
    const body = await readJson(request);
    const sends = body?.sends;
    if (!body || !isRef(body.ref) || !Array.isArray(sends) || sends.length === 0 || sends.length > MAX_SENDS_PER_REQUEST
      || !Number.isInteger(body.nextAt) || !Number.isInteger(body.waveSize) || !Number.isInteger(body.waveGapMinutes)
      || !Number.isInteger(body.knownThrough)) return bad();
    const items: HandedSend[] = [];
    for (const s of sends as Row[]) {
      if (!isRef(s.ref) || !isPhone(s.to) || typeof s.body !== 'string' || !s.body || s.body.length > 4000
        || !Array.isArray(s.media) || s.media.length > 10 || !s.media.every((u: unknown) => typeof u === 'string' && /^https:\/\//.test(u))) return bad();
      items.push({ ref: s.ref, to: s.to, body: s.body, media: s.media as string[] });
    }
    const existing = await first(env.DB, 'SELECT state FROM batches WHERE ref = ?', body.ref);
    if (existing && existing.state !== 'staging') return json({ error: 'That batch was already handed over.' }, 409);
    const statements = [
      env.DB.prepare("INSERT OR IGNORE INTO batches (ref, state, next_at, wave_size, wave_gap_minutes, created_at) VALUES (?, 'staging', ?, ?, ?, ?)")
        .bind(body.ref, body.nextAt, body.waveSize, body.waveGapMinutes, now),
    ];
    for (const item of items) {
      const addr = await addressOf(keys, item.to);
      const payload: Payload = { to: item.to, body: item.body, media: item.media };
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO sends (batch, ref, payload, addr, status) VALUES (?, ?, ?, ?, 'queued')").bind(body.ref, item.ref, await seal(keys, payload), addr));
      // The computer approved this person after reading everything up to knownThrough, so an older STOP is out of date.
      statements.push(env.DB.prepare('DELETE FROM stops WHERE addr = ? AND at <= ?').bind(addr, body.knownThrough));
    }
    await env.DB.batch(statements);
    return json({ ok: true, accepted: items.length });
  }

  const control = path.match(/^\/_edge\/sender\/batch\/(\d+)\/(commit|state)$/);
  if (control && request.method === 'POST') {
    const ref = Number(control[1]);
    const batch = await first(env.DB, 'SELECT state FROM batches WHERE ref = ?', ref);
    if (!batch) return json({ error: 'No such batch.' }, 404);
    if (control[2] === 'commit') {
      if (batch.state !== 'staging') return json({ ok: true });
      const queued = await first(env.DB, 'SELECT count(*) AS n FROM sends WHERE batch = ?', ref);
      await run(env.DB, "UPDATE batches SET state = 'scheduled', dirty = 1 WHERE ref = ?", ref);
      return json({ ok: true, queued: Number(queued?.n ?? 0) });
    }
    const body = await readJson(request);
    const want = body?.state;
    if (!body || !['paused', 'sending', 'cancelled'].includes(want)) return bad();
    if (batch.state === 'done' || batch.state === 'cancelled') return json({ ok: true, state: batch.state });
    if (want === 'cancelled') {
      await env.DB.batch([
        env.DB.prepare("UPDATE batches SET state = 'cancelled', note = '', dirty = 1 WHERE ref = ?").bind(ref),
        env.DB.prepare(`UPDATE sends SET status = 'cancelled', reason = ?, dirty = 1, ${wipe} WHERE batch = ? AND status = 'queued'`).bind(msg('You cancelled the send'), now, ref),
      ]);
    } else if (want === 'paused') {
      await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending','held')", msg('Paused by you.'), ref);
    } else {
      const at = Number.isInteger(body.nextAt) ? body.nextAt as number : now;
      await run(env.DB, "UPDATE batches SET state = 'sending', note = '', next_at = ?, dirty = 1 WHERE ref = ? AND state IN ('paused','held')", at, ref);
    }
    return json({ ok: true });
  }

  if (path === '/_edge/sender/skip' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body || !isRef(body.batch) || !Array.isArray(body.refs) || body.refs.length > 500 || !body.refs.every(isRef) || typeof body.reason !== 'string') return bad();
    await env.DB.batch((body.refs as number[]).map((ref) =>
      env.DB.prepare(`UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE batch = ? AND ref = ? AND status = 'queued'`).bind(body.reason.slice(0, 300), now, body.batch, ref)));
    return json({ ok: true });
  }

  if (path === '/_edge/sender/results' && request.method === 'GET') {
    const batches = await env.DB.prepare('SELECT ref, state, next_at AS nextAt, note FROM batches WHERE dirty = 1 AND state != ? ORDER BY ref LIMIT 50').bind('staging').all();
    const sends = await env.DB.prepare('SELECT id, batch, ref, status, sid, error_code AS errorCode, reason, attempted_at AS attemptedAt FROM sends WHERE dirty = 1 ORDER BY id LIMIT 200').all();
    return json({ batches: batches.results, sends: sends.results });
  }

  if (path === '/_edge/sender/ack' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body || !Array.isArray(body.sends) || !Array.isArray(body.batches) || body.sends.length > 400 || body.batches.length > 100
      || !body.sends.every(isRef) || !body.batches.every(isRef)) return bad();
    await env.DB.batch([
      ...(body.sends as number[]).map((id) => env.DB.prepare('UPDATE sends SET dirty = 0 WHERE id = ?').bind(id)),
      ...(body.batches as number[]).map((ref) => env.DB.prepare('UPDATE batches SET dirty = 0 WHERE ref = ?').bind(ref)),
    ]);
    return json({ ok: true });
  }

  if (path === '/_edge/sender/status' && request.method === 'GET') {
    const setup = await setupOf(env, keys);
    const active = await first(env.DB, "SELECT count(*) AS n FROM batches WHERE state IN ('scheduled','sending','paused','held')");
    const queued = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE status = 'queued'");
    return json({ ready: setup !== null, batches: Number(active?.n ?? 0), queued: Number(queued?.n ?? 0) });
  }

  return new Response('Not found', { status: 404 });
}
