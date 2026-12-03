// The Worker's half of "send from my own iPhone", so it keeps working while the owner's computer is off.
//
// The iPhone's Shoutfetti shortcut talks to this Worker instead of to the computer:
//   - POST /hooks/phone/next      gives it the texts that are due, which the computer has ALREADY approved;
//   - POST /hooks/phone/done      says how each one went;
//   - POST /hooks/phone/incoming  passes on a message that arrived (a reply, a STOP, JOIN, YES, HELP);
//   - GET  /hooks/phone/picture/<name>  gives the picture to attach to a text.
// Every request carries the phone's key. Only a fingerprint of the key is kept here, and the key itself is never stored.
//
// Nothing here decides who may be texted. The computer checks consent when the owner approves a send, and hands over only
// that batch (the same hand-over as sending through Twilio, in sender.ts); the batch is kept in the same tables. What is new is the
// last step: instead of a Cron Trigger sending it, the phone is given it when it asks, inside sending hours and under the daily limit.
//
// A STOP is honored at once, here: the number goes on the stop list, what is queued for it is cancelled, and one confirmation is
// queued for the phone. Everything the phone passes on is also kept for the computer to read later, exactly like a sign-up, so
// the inbox, JOIN and YES are handled by the app when it next connects.
import { PHONE_LOOSE_BASE } from '../src/shared/edge-version.ts';
import { keywordOf } from '../src/shared/keywords.ts';
import { msg } from '../src/shared/i18n/core.ts';
import { buildMime } from '../src/shared/mime.ts';
import { isOpen } from '../src/shared/sending.ts';
import { addressOf, bad, checkHealth, first, isRef, json, type Keys, keysFor, metaGet, metaSet, open, readJson, type Row, run, type SenderRules, seal, validRules, wipe } from './common.ts';
import type { MailerSetup } from './mailer.ts';
import { type Connect, SmtpSession } from './smtp.ts';
import type { Env } from './worker.ts';

/** Batches of one text (a reply or a test) are numbered from here, so they can never be taken for a campaign. */
export const LOOSE_BASE = PHONE_LOOSE_BASE;
/** The Worker's own answers (a STOP confirmation, a HELP answer) wait in this one standing batch. */
export const WORKER_REPLIES = 2_100_000_000;

const GIVE_UP_MS = 30 * 60 * 1000;
const REPLY_LIFETIME_MS = 24 * 3600 * 1000;
const MAX_NEXT = 30;
const MIN_SECONDS_BETWEEN = 5;
const KEY = /^sfp_[A-Za-z0-9_-]{20,}$/;
const PICTURE = /^[A-Za-z0-9_-]{8,40}\.(jpg|png|gif)$/;

export interface PhoneSetup {
  /** sha256 of the phone's key, in hex. */
  keyHash: string;
  /** The Worker's own public address, which is where the phone fetches pictures from. */
  origin: string;
  rules: SenderRules;
  /** The words the Worker sends when someone texts STOP, and when they text HELP, in the business's language. */
  stopReply: string;
  helpReply: string;
  /** Where to email a short note, and from which address, to start the shortcut when texts are due and the phone has not come. */
  wake?: { address: string; from: string };
}

interface Payload {
  to: string;
  body: string;
  media: string[];
}

export interface Deps {
  /** Keeps a request for the computer to read later (worker.ts's own queue). */
  enqueue: (env: Env, request: Request, body: Uint8Array, now: number) => Promise<boolean>;
}

async function setupOf(env: Env, keys: Keys): Promise<PhoneSetup | null> {
  const sealed = await metaGet(env.DB, 'phone');
  if (!sealed) return null;
  try {
    return await open<PhoneSetup>(keys, sealed);
  } catch {
    // EDGE_KEY changed: what was sealed with the old one cannot be opened. The computer sends it again.
    return null;
  }
}

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function keyOk(setup: PhoneSetup, request: Request): Promise<boolean> {
  const given = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? '';
  if (!KEY.test(given)) return false;
  const a = await sha256(given);
  if (a.length !== setup.keyHash.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ setup.keyHash.charCodeAt(i);
  return diff === 0;
}

/** A US-style number as the phone writes it, in +1... form, or null. The computer's own check is the real one. */
export function e164(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{6,14}$/.test(digits)) return digits;
  const plain = digits.replace(/\+/g, '');
  if (/^\d{10}$/.test(plain)) return `+1${plain}`;
  if (/^1\d{10}$/.test(plain)) return `+${plain}`;
  return null;
}

/** Texts an iPhone took and never reported on may or may not have gone out, so they are marked unknown and never sent again. */
export async function expirePhone(env: Env, now: number): Promise<void> {
  const stale = await env.DB.prepare(
    `UPDATE sends SET status = 'unknown', reason = ?, dirty = 1 WHERE status = 'sending' AND attempted_at < ?
       AND batch IN (SELECT ref FROM batches WHERE channel = 'phone') RETURNING batch`,
  ).bind(msg('Your iPhone took this and never said whether it was sent. It may or may not have been.'), now - GIVE_UP_MS).all<{ batch: number }>();
  for (const ref of new Set(stale.results.map((r) => Number(r.batch)))) {
    if (ref >= LOOSE_BASE) continue;
    await run(env.DB, "UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
      msg('Paused: your iPhone did not say how a text went. Check it before continuing.'), ref);
  }
  // A reply nobody picked up for a day is stale.
  await run(env.DB,
    // Each reply is as old as when it was made: the Worker's own replies share one standing batch, so the batch's age says nothing.
    `UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE status = 'queued' AND batch >= ?
       AND batch IN (SELECT ref FROM batches WHERE channel = 'phone')
       AND (CASE WHEN not_before > 0 THEN not_before ELSE (SELECT created_at FROM batches WHERE ref = sends.batch) END) < ?`,
    msg('Too old to send'), now, LOOSE_BASE, now - REPLY_LIFETIME_MS);
}

// ---- What the phone asks ------------------------------------------------------------------------

export async function phoneRequest(env: Env, request: Request, now: number, path: string, deps: Deps): Promise<Response | null> {
  const known = (request.method === 'POST' && ['/hooks/phone/next', '/hooks/phone/done', '/hooks/phone/incoming'].includes(path))
    || (request.method === 'GET' && path.startsWith('/hooks/phone/picture/'));
  if (!known) return null;
  const keys = await keysFor(env);
  const setup = await setupOf(env, keys);
  // The same answer however it is wrong, and no hint that a phone relay exists on this Worker at all.
  if (!setup || !await keyOk(setup, request)) return new Response('Not accepted', { status: 401, headers: { 'content-type': 'text/plain' } });

  if (path.startsWith('/hooks/phone/picture/')) {
    const name = path.slice('/hooks/phone/picture/'.length);
    if (!PICTURE.test(name)) return new Response('Not found', { status: 404 });
    const found = await env.FILES.getWithMetadata<{ type: string }>(`m:${name}`, 'arrayBuffer');
    if (!found.value) return new Response('Not found', { status: 404 });
    return new Response(found.value, { headers: { 'content-type': found.metadata?.type ?? 'image/jpeg', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
  await metaSet(env.DB, 'phone_seen', String(now));
  if (path === '/hooks/phone/next') return next(env, request, keys, setup, now);
  if (path === '/hooks/phone/done') return done(env, request, now);
  return incoming(env, request, keys, setup, now, deps);
}

async function next(env: Env, request: Request, keys: Keys, setup: PhoneSetup, now: number): Promise<Response> {
  const input = await readJson(request, 64 * 1024) ?? {};
  const max = Math.min(MAX_NEXT, Math.max(1, Math.floor(Number(input.max)) || MAX_NEXT));
  const attach = Number(input.v) >= 2;
  const waitSeconds = Math.max(setup.rules.secondsBetween, MIN_SECONDS_BETWEEN);
  await expirePhone(env, now);

  const out: Array<{ id: number; to: string; body: string; picture?: string }> = [];
  const give = async (rows: Row[]) => {
    for (const row of rows) {
      let payload: Payload;
      try {
        payload = await open<Payload>(keys, row.payload);
      } catch {
        await run(env.DB, `UPDATE sends SET status = 'failed', reason = ?, dirty = 1, ${wipe} WHERE id = ?`, msg('Unexpected problem'), now, row.id);
        continue;
      }
      const names = payload.media.map((url) => url.slice(url.lastIndexOf('/') + 1)).filter((n) => PICTURE.test(n));
      if (!attach) {
        // An older shortcut cannot attach a picture: it is given the picture's public address in the words instead.
        out.push({ id: Number(row.id), to: payload.to, body: [payload.body, ...payload.media].join('\n') });
        continue;
      }
      const [head, ...more] = names;
      out.push({
        id: Number(row.id), to: payload.to, body: [payload.body, ...more.map((n) => `${setup.origin}/m/${n}`)].join('\n'),
        picture: head ? `${setup.origin}/hooks/phone/picture/${head}` : undefined,
      });
    }
  };

  // 1. Replies and tests: already approved, and they do not wait for sending hours.
  const loose = (await env.DB.prepare(
    `SELECT s.id, s.batch, s.payload FROM sends s JOIN batches b ON b.ref = s.batch
      WHERE b.channel = 'phone' AND b.ref >= ? AND b.state IN ('scheduled','sending') AND s.status = 'queued' AND s.not_before <= ?
      ORDER BY s.id LIMIT ?`,
  ).bind(LOOSE_BASE, now, max).all<Row>()).results;
  if (loose.length) {
    const claimed = await claim(env, loose.map((r) => Number(r.id)), now);
    await give(loose.filter((r) => claimed.has(Number(r.id))));
    const batches = new Set(loose.filter((r) => claimed.has(Number(r.id)) && r.batch !== WORKER_REPLIES).map((r) => Number(r.batch)));
    for (const ref of batches) await run(env.DB, "UPDATE batches SET state = 'done', dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')", ref);
  }

  // 2. The campaign: only inside sending hours and under the day's limit, in waves if it was asked to.
  if (out.length < max && isOpen(setup.rules, now)) {
    const today = Number((await first(env.DB,
      `SELECT count(*) AS n FROM sends WHERE attempted_at > ? AND batch IN (SELECT ref FROM batches WHERE channel = 'phone' AND ref < ?)`,
      now - 24 * 3600 * 1000, LOOSE_BASE))?.n ?? 0);
    let room = Math.min(max - out.length, setup.rules.dailyCap - today);
    const batch = room > 0 ? await first(env.DB,
      "SELECT * FROM batches WHERE channel = 'phone' AND ref < ? AND state IN ('scheduled','sending') AND next_at <= ? ORDER BY next_at, ref LIMIT 1", LOOSE_BASE, now) : null;
    if (batch) {
      if (Number(batch.wave_size) > 0) room = Math.min(room, Number(batch.wave_size) - Number(batch.wave_sent));
      const rows = room > 0 ? (await env.DB.prepare(
        `SELECT s.id, s.payload, s.addr, EXISTS (SELECT 1 FROM stops WHERE addr = s.addr) AS stopped
           FROM sends s WHERE s.batch = ? AND s.status = 'queued' AND s.not_before <= ? ORDER BY s.id LIMIT ?`,
      ).bind(batch.ref, now, room).all<Row>()).results : [];
      if (rows.length === 0 && room > 0) {
        const waiting = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE batch = ? AND status IN ('queued','sending')", batch.ref);
        if (Number(waiting?.n ?? 0) === 0) await run(env.DB, "UPDATE batches SET state = 'done', note = '', dirty = 1 WHERE ref = ?", batch.ref);
        else await run(env.DB, 'UPDATE batches SET next_at = ? WHERE ref = ?', now + 30_000, batch.ref);
      }
      const stopped = rows.filter((r) => Number(r.stopped));
      if (stopped.length) {
        await env.DB.batch(stopped.map((r) => env.DB.prepare(`UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE id = ? AND status = 'queued'`).bind(msg('Opted out'), now, r.id)));
      }
      const live = rows.filter((r) => !Number(r.stopped));
      if (live.length) {
        const claimed = await claim(env, live.map((r) => Number(r.id)), now);
        await give(live.filter((r) => claimed.has(Number(r.id))));
        const inWave = Number(batch.wave_sent) + claimed.size;
        const full = Number(batch.wave_size) > 0 && inWave >= Number(batch.wave_size);
        await run(env.DB, "UPDATE batches SET state = 'sending', wave_sent = ?, next_at = ?, note = ?, dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')",
          full ? 0 : inWave, full ? now + Number(batch.wave_gap_minutes) * 60_000 : now, full ? msg('Waiting for the next wave.') : '', batch.ref);
      }
    }
  }
  return json({ texts: out.filter((t) => !t.picture), pictures: out.filter((t) => t.picture), waitSeconds, reason: '' });
}

/** Takes these texts for the phone, once: a second request at the same moment cannot take the same one. */
async function claim(env: Env, ids: number[], now: number): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const got = await env.DB.prepare(`UPDATE sends SET status = 'sending', attempted_at = ? WHERE id IN (${ids.map(() => '?').join(',')}) AND status = 'queued' RETURNING id`)
    .bind(now, ...ids).all<{ id: number }>();
  return new Set(got.results.map((r) => Number(r.id)));
}

async function done(env: Env, request: Request, now: number): Promise<Response> {
  const input = await readJson(request, 64 * 1024) ?? {};
  const reports = (Array.isArray(input.results) ? input.results : [input]).slice(0, 100) as Row[];
  const good = reports.filter((r) => isRef(Number(r?.id)));
  if (!good.length) return json({ applied: 0 });
  await env.DB.batch(good.map((r) => {
    const ok = r.ok === true;
    const why = String(r.error ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 200) || msg('Your iPhone could not send it.');
    return env.DB.prepare(`UPDATE sends SET status = ?, sid = ?, reason = ?, dirty = 1, ${wipe} WHERE id = ? AND status = 'sending'`)
      .bind(ok ? 'sent' : 'failed', ok ? `phone-${Number(r.id)}` : null, ok ? '' : why, now, Number(r.id));
  }));
  const placeholders = good.map(() => '?').join(',');
  const batches = await env.DB.prepare(`SELECT DISTINCT batch FROM sends WHERE id IN (${placeholders})`).bind(...good.map((r) => Number(r.id))).all<{ batch: number }>();
  for (const row of batches.results) {
    if (Number(row.batch) >= LOOSE_BASE) continue;
    await checkHealth(env, Number(row.batch));
    // The last text of a batch has been reported: it is finished.
    const left = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE batch = ? AND status IN ('queued','sending')", Number(row.batch));
    if (Number(left?.n ?? 0) === 0) await run(env.DB, "UPDATE batches SET state = 'done', note = '', dirty = 1 WHERE ref = ? AND state IN ('scheduled','sending')", Number(row.batch));
  }
  return json({ applied: good.length });
}

async function incoming(env: Env, request: Request, keys: Keys, setup: PhoneSetup, now: number, deps: Deps): Promise<Response> {
  const input = await readJson(request, 64 * 1024) ?? {};
  const from = e164(String(input.from ?? ''));
  const body = String(input.body ?? '').slice(0, 2000);
  // A reply with no usable number (an iMessage from an email address) means nothing to anyone here.
  if (!from || !body) return json({ ok: false });
  const word = keywordOf(body);
  const addr = await addressOf(keys, from);
  let replied = '';
  if (word === 'stop') {
    const already = await first(env.DB, 'SELECT 1 AS n FROM stops WHERE addr = ?', addr);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO stops (addr, at) VALUES (?, ?) ON CONFLICT (addr) DO UPDATE SET at = excluded.at').bind(addr, now),
      env.DB.prepare(`UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE addr = ? AND status = 'queued' AND batch < ?`).bind(msg('Opted out'), now, addr, LOOSE_BASE),
    ]);
    if (!already && setup.stopReply) {
      await reply(env, keys, from, addr, setup.stopReply, now);
      replied = 'stop';
    }
  } else if (word === 'help' && setup.helpReply) {
    const recent = Number(await metaGet(env.DB, `help:${addr}`) ?? 0);
    if (now - recent > REPLY_LIFETIME_MS) {
      await metaSet(env.DB, `help:${addr}`, String(now));
      await reply(env, keys, from, addr, setup.helpReply, now);
      replied = 'help';
    }
  }
  // Kept for the computer, which decides what it means: the inbox, JOIN, YES, and holds for messages that sound like a request to stop.
  const kept = new TextEncoder().encode(JSON.stringify({ from, body, replied }));
  if (!await deps.enqueue(env, request, kept, now)) return json({ error: 'Busy' }, 503);
  return json({ ok: true });
}

/** An answer the Worker gives by itself, so it still goes out while the computer is off. */
async function reply(env: Env, keys: Keys, to: string, addr: string, body: string, now: number): Promise<void> {
  const sealed = await seal(keys, { to, body, media: [] } satisfies Payload);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO batches (ref, state, next_at, created_at, channel) VALUES (?, 'sending', 0, ?, 'phone')").bind(WORKER_REPLIES, now),
    // not_before is when it was made, which is also "due now".
    env.DB.prepare("INSERT OR IGNORE INTO sends (batch, ref, payload, addr, status, not_before) VALUES (?, ?, ?, ?, 'queued', ?)").bind(WORKER_REPLIES, now * 1000 + Math.floor(Math.random() * 1000), sealed, addr, now),
  ]);
}

// ---- What the computer may do --------------------------------------------------------------------

export async function phoneOwnerRequest(env: Env, request: Request, path: string, keys: Keys, now: number): Promise<Response> {
  if (path === '/_edge/phone/setup' && request.method === 'PUT') {
    const body = await readJson(request);
    const rules = body?.rules;
    if (!body || typeof body.keyHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.keyHash)
      || typeof body.origin !== 'string' || !/^https:\/\/[^/\s]+$/.test(body.origin) || !validRules(rules)
      || typeof body.stopReply !== 'string' || body.stopReply.length > 320 || typeof body.helpReply !== 'string' || body.helpReply.length > 320) return bad();
    const mailbox = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/;
    const wake = body.wake as { address?: unknown; from?: unknown } | null | undefined;
    if (wake && (typeof wake.address !== 'string' || typeof wake.from !== 'string' || !mailbox.test(wake.address) || !mailbox.test(wake.from))) return bad();
    const setup: PhoneSetup = {
      keyHash: body.keyHash, origin: body.origin, stopReply: body.stopReply, helpReply: body.helpReply,
      ...(wake ? { wake: { address: String(wake.address), from: String(wake.from) } } : {}),
      rules: { timeZones: rules.timeZones.map(String), startHour: rules.startHour, endHour: rules.endHour, dailyCap: rules.dailyCap, secondsBetween: rules.secondsBetween },
    };
    await metaSet(env.DB, 'phone', await seal(keys, setup));
    return json({ ok: true });
  }
  if (path === '/_edge/phone' && request.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM meta WHERE key = 'phone'"),
      env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE channel = 'phone' AND ref < ? AND state IN ('scheduled','sending')")
        .bind(msg('Paused: sending from the Cloudflare Worker was switched off.'), LOOSE_BASE),
    ]);
    return json({ ok: true });
  }
  if (path === '/_edge/phone/status' && request.method === 'GET') {
    const setup = await setupOf(env, keys);
    const waiting = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE status IN ('queued','sending') AND batch IN (SELECT ref FROM batches WHERE channel = 'phone')");
    return json({
      ready: setup !== null, seen: Number(await metaGet(env.DB, 'phone_seen') ?? 0), waiting: Number(waiting?.n ?? 0), now,
      // The Worker can wake the phone by itself only with a mail server to send through and an address to send to.
      wakeReady: Boolean(setup?.wake) && (await metaGet(env.DB, 'mailer')) !== null, wakeAt: Number(await metaGet(env.DB, 'phone_wake_at') ?? 0),
    });
  }
  return new Response('Not found', { status: 404 });
}

// ---- Waking the phone ----------------------------------------------------------------------------
// A shortcut can only be started by something on the phone, and an iPhone offers no "every few minutes". An automation that runs when
// an email arrives can start it, so when texts are due and the phone has not been for them, the Worker emails the owner's own address a
// short note (the same one the computer sends when it is on). Limited to one every 10 minutes and six an hour.

export const WAKE_SUBJECT = 'Shoutfetti wake';
const WAKE_GRACE_MS = 45_000;
const WAKE_GAP_MS = 10 * 60 * 1000;
const WAKE_PER_HOUR = 6;

/** True if a wake-up was sent. Never throws: a failed wake-up is kept for the screen and tried again after the gap. */
export async function wakeIfDue(env: Env, keys: Keys, mail: MailerSetup, connect: () => Promise<Connect>, now: number): Promise<boolean> {
  try {
    const setup = await setupOf(env, keys);
    if (!setup?.wake) return false;
    const seen = Number(await metaGet(env.DB, 'phone_seen') ?? 0);
    const recent = (JSON.parse(await metaGet(env.DB, 'phone_wakes') ?? '[]') as number[]).filter((t) => now - t < 3600_000);
    if ((recent.at(-1) ?? 0) + WAKE_GAP_MS > now || recent.length >= WAKE_PER_HOUR) return false;

    // When the oldest text that could be given now became due.
    const loose = await first(env.DB,
      `SELECT min(CASE WHEN s.not_before > 0 THEN s.not_before ELSE b.created_at END) AS at FROM sends s JOIN batches b ON b.ref = s.batch
        WHERE b.channel = 'phone' AND b.ref >= ? AND b.state IN ('scheduled','sending') AND s.status = 'queued'`, LOOSE_BASE);
    let campaign: number | null = null;
    if (isOpen(setup.rules, now)) {
      const today = Number((await first(env.DB, `SELECT count(*) AS n FROM sends WHERE attempted_at > ? AND batch IN (SELECT ref FROM batches WHERE channel = 'phone' AND ref < ?)`, now - 24 * 3600 * 1000, LOOSE_BASE))?.n ?? 0);
      if (today < setup.rules.dailyCap) {
        campaign = (await first(env.DB,
          `SELECT min(b.next_at) AS at FROM batches b WHERE b.channel = 'phone' AND b.ref < ? AND b.state IN ('scheduled','sending') AND b.next_at <= ?
             AND EXISTS (SELECT 1 FROM sends WHERE batch = b.ref AND status = 'queued')`, LOOSE_BASE, now))?.at as number | null ?? null;
      }
    }
    const times = [loose?.at as number | null, campaign].filter((t): t is number => typeof t === 'number' && t > 0);
    if (!times.length) return false;
    const dueSince = Math.min(...times);
    // The phone has been since then (so what is left waits for another reason), or it has not been long enough to say.
    if (seen > dueSince || now - dueSince < WAKE_GRACE_MS) return false;

    const text = msg('Texts are waiting for your iPhone. This only tells your iPhone to run the Shoutfetti shortcut.');
    const raw = buildMime({
      from: { name: 'Shoutfetti', address: setup.wake.from }, to: setup.wake.address, subject: WAKE_SUBJECT, text,
      html: `<p>${text}</p>`, headers: { 'X-Shoutfetti-Wake': '1', 'Auto-Submitted': 'auto-generated' },
      date: new Date(now), messageId: `<${crypto.randomUUID()}@${mail.ehlo}>`,
    });
    let session: SmtpSession | null = null;
    try {
      session = await SmtpSession.open(await connect(), mail.server, mail.ehlo);
      await session.send(setup.wake.from, setup.wake.address, raw);
    } finally {
      await session?.close();
    }
    await env.DB.batch([
      env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind('phone_wakes', JSON.stringify([...recent, now])),
      env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind('phone_wake_at', String(now)),
    ]);
    return true;
  } catch (error) {
    // Counted, so a broken mail server is not tried every minute.
    const recent = (JSON.parse(await metaGet(env.DB, 'phone_wakes').catch(() => '[]') ?? '[]') as number[]).filter((t) => now - t < 3600_000);
    await metaSet(env.DB, 'phone_wakes', JSON.stringify([...recent, now])).catch(() => {});
    console.error(`PHONE WAKE: ${(error as Error).message}`);
    return false;
  }
}
