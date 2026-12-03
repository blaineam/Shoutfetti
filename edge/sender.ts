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
import { finalDelivery, isOpen, nextOpen, outcomeFor, type Outcome } from '../src/shared/sending.ts';
import type { Env, Statement } from './worker.ts';
import { addressOf, bad, checkHealth, decoder, encoder, first, isRef, json, type Keys, keysFor, metaGet, metaSet, open, readJson, type Row, run, seal, type SenderRules, toBase64, validRules, waveUpdate, wipe } from './common.ts';
import { expirePhone, phoneOwnerRequest, wakeIfDue } from './phone.ts';
import { emailBatch, emailStep, type MailerSetup, mailerOf, mailerRequest, MAIL_SCHEMA, workersConnect } from './mailer.ts';
import type { Connect, SmtpSession } from './smtp.ts';


export const SENDER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS batches (ref INTEGER PRIMARY KEY, state TEXT NOT NULL, next_at INTEGER NOT NULL, channel TEXT NOT NULL DEFAULT 'sms',
    wave_size INTEGER NOT NULL DEFAULT 0, wave_gap_minutes INTEGER NOT NULL DEFAULT 0, wave_sent INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS sends (id INTEGER PRIMARY KEY AUTOINCREMENT, batch INTEGER NOT NULL, ref INTEGER NOT NULL,
    payload TEXT NOT NULL, addr TEXT NOT NULL, status TEXT NOT NULL, sid TEXT, error_code INTEGER, reason TEXT NOT NULL DEFAULT '',
    not_before INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER, done_at INTEGER, tries INTEGER NOT NULL DEFAULT 0, dirty INTEGER NOT NULL DEFAULT 0, UNIQUE (batch, ref))`,
  'CREATE INDEX IF NOT EXISTS sends_next ON sends (batch, status, not_before)',
  'CREATE INDEX IF NOT EXISTS sends_sid ON sends (sid)',
  'CREATE TABLE IF NOT EXISTS stops (addr TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  ...MAIL_SCHEMA,
];

/** For a database made before these columns existed. Each is tried on its own, and "already there" is fine. */
export const SENDER_UPGRADES = [
  "ALTER TABLE batches ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms'",
  'ALTER TABLE sends ADD COLUMN tries INTEGER NOT NULL DEFAULT 0',
];

export type { SenderRules };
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

const MAX_SENDS_PER_REQUEST = 100;
const DEFAULT_BUDGET = 40;
const TICK_MS = 50_000;
const KEEP_DONE_DAYS = 14;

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
  /** How to open a connection to the mail server. On a Worker this is cloudflare:sockets. */
  connect?: Connect;
}

/** What one run of the sender shares between its steps, so texts and email use one budget and one clock. */
export interface RunState {
  env: Env;
  keys: Keys;
  clock: () => number;
  sleep: (ms: number) => Promise<void>;
  connect: () => Promise<Connect>;
  /** Database calls and fetches made so far, against the budget. */
  used: number;
  budget: number;
  deadline: number;
  emailToday: number;
  mail: MailerSetup | null;
  session: SmtpSession | null;
}

export async function runSender(env: Env, options: SenderOptions = {}): Promise<{ attempted: number }> {
  if (!env.EDGE_KEY) return { attempted: 0 };
  const clock = options.now ?? Date.now;
  // Texts handed to an iPhone that it never reported on, and replies nobody collected in a day, are dealt with here.
  await expirePhone(env, clock());
  const fetchImpl = options.fetch ?? fetch;
  const keys = await keysFor(env);
  const setup = await setupOf(env, keys);
  const mail = await mailerOf(env, keys);
  // The phone is woken by email when texts are due and it has not come for them.
  if (mail) await wakeIfDue(env, keys, mail, async () => options.connect ?? await workersConnect(), clock());
  if (!setup && !mail) return { attempted: 0 };
  const base = env.TWILIO_API ?? 'https://api.twilio.com';
  const c: RunState = {
    env, keys, clock, mail, session: null, emailToday: 0,
    sleep: options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    connect: async () => options.connect ?? await workersConnect(),
    // Cloudflare's free plan allows about fifty database calls and fetches per run, so stop short of it.
    used: 3 + 2 + (mail ? 6 : 0), budget: Number(env.SENDER_BUDGET) || DEFAULT_BUDGET, deadline: clock() + TICK_MS,
  };
  let attempted = 0;
  c.used++;
  const counts = await first(env.DB,
    `SELECT count(*) FILTER (WHERE b.channel = 'sms') AS sms, count(*) FILTER (WHERE b.channel = 'email') AS email
       FROM sends s JOIN batches b ON b.ref = s.batch WHERE s.attempted_at > ?`, clock() - 24 * 3600 * 1000);
  let today = Number(counts?.sms ?? 0);
  c.emailToday = Number(counts?.email ?? 0);

  try {
    while (c.used + 5 <= c.budget && clock() < c.deadline) {
      const now = clock();
      c.used++;
      const batch = await first(env.DB, "SELECT * FROM batches WHERE state IN ('scheduled','sending') AND channel != 'phone' AND next_at <= ? ORDER BY next_at, ref LIMIT 1", now);
      if (!batch) break;
      if (batch.channel === 'email') {
        attempted += await emailStep(c, batch);
        continue;
      }
      const later = (at: number, note: string) => { c.used++; return run(env.DB, 'UPDATE batches SET next_at = ?, note = ?, dirty = 1 WHERE ref = ?', at, note, batch.ref); };
      if (!setup) {
        await later(now + 15 * 60 * 1000, msg('Waiting for the Cloudflare Worker to be set up.'));
        continue;
      }
      if (!isOpen(setup.rules, now)) {
        await later(nextOpen(setup.rules, now) ?? now + 3600 * 1000, msg('Waiting for sending hours.'));
        continue;
      }
      if (today >= setup.rules.dailyCap) {
        await later(now + 15 * 60 * 1000, msg('Waiting: today’s sending limit is reached.'));
        continue;
      }
      c.used++;
      const row = await first(env.DB,
        `SELECT s.id, s.ref, s.payload, s.addr, EXISTS (SELECT 1 FROM stops WHERE addr = s.addr) AS stopped
           FROM sends s WHERE s.batch = ? AND s.status = 'queued' AND s.not_before <= ? ORDER BY s.id LIMIT 1`, batch.ref, now);
      if (!row) {
        c.used++;
        const waiting = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE batch = ? AND status IN ('queued','sending')", batch.ref);
        if (Number(waiting?.n ?? 0) === 0) await run(env.DB, "UPDATE batches SET state = 'done', note = '', dirty = 1 WHERE ref = ?", batch.ref);
        else await run(env.DB, 'UPDATE batches SET next_at = ? WHERE ref = ?', now + 30_000, batch.ref);
        continue;
      }
      if (row.stopped) {
        c.used++;
        await run(env.DB, `UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE id = ? AND status = 'queued'`, msg('Opted out'), now, row.id);
        continue;
      }
      c.used++;
      const claimed = await first(env.DB, "UPDATE sends SET status = 'sending', attempted_at = ? WHERE id = ? AND status = 'queued' RETURNING id", now, row.id);
      if (!claimed) continue;
      let payload: Payload;
      try {
        payload = await open<Payload>(keys, row.payload);
      } catch {
        c.used++;
        await run(env.DB, `UPDATE sends SET status = 'failed', reason = ?, dirty = 1, ${wipe} WHERE id = ?`, msg('Unexpected problem'), now, row.id);
        continue;
      }
      c.used++;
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
      if (advance) statements.push(waveUpdate(env, batch, done));
      await env.DB.batch(statements);
      c.used++;
      if (!sid) {
        c.used++;
        await checkHealth(env, batch.ref);
      }
      if (setup.rules.secondsBetween > 0 && clock() < c.deadline) await c.sleep(setup.rules.secondsBetween * 1000);
    }
    // Old finished batches and their results go after two weeks.
    const cutoff = clock() - KEEP_DONE_DAYS * 24 * 3600 * 1000;
    if (c.used + 3 <= c.budget) {
      await env.DB.batch([
        env.DB.prepare(`DELETE FROM sends WHERE done_at IS NOT NULL AND done_at < ? AND dirty = 0`).bind(cutoff),
        env.DB.prepare(`DELETE FROM batches WHERE state IN ('done','cancelled') AND created_at < ? AND dirty = 0 AND NOT EXISTS (SELECT 1 FROM sends WHERE batch = batches.ref)`).bind(cutoff),
        env.DB.prepare('DELETE FROM stops WHERE at < ?').bind(clock() - 400 * 24 * 3600 * 1000),
        env.DB.prepare('DELETE FROM mail_tokens WHERE at < ?').bind(clock() - 400 * 24 * 3600 * 1000),
      ]);
    }
  } finally {
    await c.session?.close();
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

const isPhone = (s: unknown): s is string => typeof s === 'string' && /^\+[1-9]\d{6,14}$/.test(s);

export async function senderRequest(env: Env, request: Request, path: string, now: number): Promise<Response | null> {
  if (!path.startsWith('/_edge/sender') && !path.startsWith('/_edge/mailer') && !path.startsWith('/_edge/phone')) return null;
  const keys = await keysFor(env);
  if (path.startsWith('/_edge/phone')) return phoneOwnerRequest(env, request, path, keys, now);
  const mailer = await mailerRequest(env, request, path, keys);
  if (mailer) return mailer;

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
    // Email carries whole messages, so a request may be larger than for texts.
    const body = await readJson(request, 2 * 1024 * 1024);
    if (body?.channel === 'email') return emailBatch(env, keys, body, now);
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
      // "phone": the texts are given to the owner's iPhone when it asks (edge/phone.ts), not sent from here.
      env.DB.prepare("INSERT OR IGNORE INTO batches (ref, state, next_at, wave_size, wave_gap_minutes, created_at, channel) VALUES (?, 'staging', ?, ?, ?, ?, ?)")
        .bind(body.ref, body.nextAt, body.waveSize, body.waveGapMinutes, now, body.channel === 'phone' ? 'phone' : 'sms'),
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
    return json({ ready: setup !== null, mailerReady: await mailerOf(env, keys) !== null, batches: Number(active?.n ?? 0), queued: Number(queued?.n ?? 0) });
  }

  return new Response('Not found', { status: 404 });
}
