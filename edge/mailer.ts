// Email from the Worker: the same idea as sender.ts, for messages the computer has approved.
//
//   - The computer builds each person's finished message (subject, text, html, headers, the
//     personal unsubscribe link and, if there is one, a picture) and hands over only the batch.
//   - A Cron Trigger turns each into a proper email (src/shared/mime.ts) and sends it through the
//     owner's own mail server (edge/smtp.ts), the same server they entered for the computer.
//   - The mail server's sign-in and every waiting message are sealed in the database. A picture is
//     kept once, by its hash, however many people get it.
//   - A person who clicks the unsubscribe link in a waiting message is taken off the batch at once.
//
// What is NOT done here, because it needs the computer: bounces and complaints reported by the mail
// provider, unsubscribes sent by replying, and unsubscribes through an older email's link. Each is
// applied the next time the computer connects, before it hands over anything new.
import { MAILBOX } from '../src/shared/email.ts';
import { msg } from '../src/shared/i18n/core.ts';
import { buildMime } from '../src/shared/mime.ts';
import { addressOf, bad, checkHealth, first, isRef, json, type Keys, metaGet, metaSet, open, readJson, type Row, run, seal, waveUpdate, wipe } from './common.ts';
import type { RunState } from './sender.ts';
import { type Connect, SmtpError, SmtpSession, type SmtpServer, type SocketLike } from './smtp.ts';
import type { Env, Statement } from './worker.ts';

export const MAIL_SCHEMA = [
  // The unsubscribe link of each waiting message, so a click can take that person off the batch at once.
  'CREATE TABLE IF NOT EXISTS mail_tokens (token TEXT PRIMARY KEY, addr TEXT NOT NULL, at INTEGER NOT NULL)',
];

export interface MailerSetup {
  server: SmtpServer;
  /** The name this Worker gives the mail server when it greets it: the domain of the From address. */
  ehlo: string;
  rules: { dailyCap: number; secondsBetween: number };
}

export interface HandedMail {
  ref: number;
  to: string;
  subject: string;
  text: string;
  html: string;
  from: { name: string; address: string };
  replyTo?: string;
  headers: Record<string, string>;
  inline?: { cid: string; hash: string };
  /** The token in this person's unsubscribe link. */
  unsub?: string;
}

/** What is sealed per message: everything but the references. */
interface MailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
  from: { name: string; address: string };
  replyTo?: string;
  headers: Record<string, string>;
  inline?: { cid: string; hash: string };
}

const MAX_MAILS_PER_REQUEST = 25;
const MAX_PICTURE = 2 * 1024 * 1024;
const MAX_PICTURE_DAYS = 28;
const MAX_TRIES = 8;
const EMAIL = MAILBOX;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const TOKEN = /^[A-Za-z0-9_-]{8,600}$/;

export const mailAddress = (keys: Keys, email: string) => addressOf(keys, `email:${email.trim().toLowerCase()}`);

export async function mailerOf(env: Env, keys: Keys): Promise<MailerSetup | null> {
  const sealed = await metaGet(env.DB, 'mailer');
  if (!sealed) return null;
  try {
    return await open<MailerSetup>(keys, sealed);
  } catch {
    // EDGE_KEY changed, so what was sealed with the old one is unreadable. The computer sends it again.
    return null;
  }
}

/** A connection from a Worker. Imported only here, so everything else can run under Node in tests. */
export async function workersConnect(): Promise<Connect> {
  const { connect } = await import('cloudflare:sockets');
  return (host, port, mode) => connect({ hostname: host, port }, { secureTransport: mode, allowHalfOpen: false }) as unknown as SocketLike;
}

// ---- What the computer may do ---------------------------------------------------------------

export async function mailerRequest(env: Env, request: Request, path: string, keys: Keys): Promise<Response | null> {
  if (path === '/_edge/mailer/setup' && request.method === 'PUT') {
    const body = await readJson(request);
    const server = body?.server;
    const rules = body?.rules;
    const secure = server?.security === 'tls' || server?.security === 'starttls' || (server?.security === 'none' && env.ALLOW_PLAIN_SMTP === '1');
    const whole = (n: unknown, low: number, high: number) => Number.isInteger(n) && (n as number) >= low && (n as number) <= high;
    if (!body || !server || typeof server.host !== 'string' || !HOST.test(server.host) || !whole(server.port, 1, 65535) || server.port === 25
      || !secure || typeof server.username !== 'string' || server.username.length > 300 || typeof server.password !== 'string' || server.password.length > 600
      || typeof body.ehlo !== 'string' || !HOST.test(body.ehlo) || !rules || !whole(rules.dailyCap, 1, 5000) || !whole(rules.secondsBetween, 0, 600)) return bad();
    const setup: MailerSetup = {
      server: { host: server.host, port: server.port, security: server.security, username: server.username, password: server.password },
      ehlo: body.ehlo, rules: { dailyCap: rules.dailyCap, secondsBetween: rules.secondsBetween },
    };
    await metaSet(env.DB, 'mailer', await seal(keys, setup));
    return json({ ok: true });
  }

  if (path === '/_edge/mailer' && request.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM meta WHERE key = 'mailer'"),
      env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE channel = 'email' AND state IN ('scheduled','sending')")
        .bind(msg('Paused: sending from the Cloudflare Worker was switched off.')),
    ]);
    return json({ ok: true });
  }

  // A picture used by an email, kept once by its hash (SHA-256 of the file).
  const asset = path.match(/^\/_edge\/sender\/asset\/([0-9a-f]{64})$/);
  if (asset && request.method === 'PUT') {
    const type = request.headers.get('content-type') ?? '';
    if (!['image/jpeg', 'image/png'].includes(type)) return bad('Bad type');
    const data = new Uint8Array(await request.arrayBuffer());
    if (data.length === 0 || data.length > MAX_PICTURE) return bad('Too large');
    const days = Number(request.headers.get('x-keep-days') ?? 0);
    const keep = (Number.isInteger(days) && days > 3 ? Math.min(days, MAX_PICTURE_DAYS) : 3) * 24 * 3600;
    await env.FILES.put(`a:${asset[1]}`, data.buffer as ArrayBuffer, { expirationTtl: keep, metadata: { type } });
    return json({ ok: true });
  }
  return null;
}

/** Hands over part of an email batch: checked, sealed, and staged until the computer commits it. */
export async function emailBatch(env: Env, keys: Keys, body: Row, now: number): Promise<Response> {
  const sends = body.sends;
  if (!isRef(body.ref) || !Array.isArray(sends) || sends.length === 0 || sends.length > MAX_MAILS_PER_REQUEST
    || !Number.isInteger(body.nextAt) || !Number.isInteger(body.waveSize) || !Number.isInteger(body.waveGapMinutes) || !Number.isInteger(body.knownThrough)) return bad();
  const items: HandedMail[] = [];
  for (const s of sends as Row[]) {
    const headers = s.headers as Record<string, unknown> | undefined;
    if (!isRef(s.ref) || typeof s.to !== 'string' || !EMAIL.test(s.to) || typeof s.subject !== 'string' || s.subject.length > 998
      || typeof s.text !== 'string' || s.text.length > 200_000 || typeof s.html !== 'string' || s.html.length > 400_000
      || !s.from || typeof s.from.name !== 'string' || s.from.name.length > 200 || typeof s.from.address !== 'string' || !EMAIL.test(s.from.address)
      || (s.replyTo !== undefined && (typeof s.replyTo !== 'string' || !EMAIL.test(s.replyTo)))
      || !headers || typeof headers !== 'object' || Object.keys(headers).length > 20
      || !Object.entries(headers).every(([k, v]) => /^[A-Za-z][A-Za-z0-9-]{0,60}$/.test(k) && typeof v === 'string' && v.length <= 2000)
      || (s.inline !== undefined && (typeof s.inline.cid !== 'string' || !/^[\w@.-]{1,100}$/.test(s.inline.cid) || typeof s.inline.hash !== 'string' || !/^[0-9a-f]{64}$/.test(s.inline.hash)))
      || (s.unsub !== undefined && (typeof s.unsub !== 'string' || !TOKEN.test(s.unsub)))) return bad();
    items.push({ ref: s.ref, to: s.to, subject: s.subject, text: s.text, html: s.html, from: { name: s.from.name, address: s.from.address }, replyTo: s.replyTo, headers: headers as Record<string, string>, inline: s.inline, unsub: s.unsub });
  }
  const existing = await first(env.DB, 'SELECT state FROM batches WHERE ref = ?', body.ref);
  if (existing && existing.state !== 'staging') return json({ error: 'That batch was already handed over.' }, 409);
  const statements: Statement[] = [
    env.DB.prepare("INSERT OR IGNORE INTO batches (ref, state, next_at, wave_size, wave_gap_minutes, created_at, channel) VALUES (?, 'staging', ?, ?, ?, ?, 'email')")
      .bind(body.ref, body.nextAt, body.waveSize, body.waveGapMinutes, now),
  ];
  for (const item of items) {
    const addr = await mailAddress(keys, item.to);
    const payload: MailPayload = { to: item.to, subject: item.subject, text: item.text, html: item.html, from: item.from, replyTo: item.replyTo, headers: item.headers, inline: item.inline };
    statements.push(env.DB.prepare("INSERT OR IGNORE INTO sends (batch, ref, payload, addr, status) VALUES (?, ?, ?, ?, 'queued')").bind(body.ref, item.ref, await seal(keys, payload), addr));
    // The computer approved this person after reading everything up to knownThrough, so an older unsubscribe is out of date.
    statements.push(env.DB.prepare('DELETE FROM stops WHERE addr = ? AND at <= ?').bind(addr, body.knownThrough));
    if (item.unsub) statements.push(env.DB.prepare('INSERT OR IGNORE INTO mail_tokens (token, addr, at) VALUES (?, ?, ?)').bind(item.unsub, addr, now));
  }
  await env.DB.batch(statements);
  return json({ ok: true, accepted: items.length });
}

// ---- One email, sent ------------------------------------------------------------------------

/** One step of a run for an email batch. Returns how many messages were attempted (0 or 1). */
export async function emailStep(c: RunState, batch: Row): Promise<number> {
  const { env, keys } = c;
  const now = c.clock();
  const later = (at: number, note: string) => { c.used++; return run(env.DB, 'UPDATE batches SET next_at = ?, note = ?, dirty = 1 WHERE ref = ?', at, note, batch.ref); };
  if (!c.mail) {
    await later(now + 15 * 60 * 1000, msg('Waiting for the Cloudflare Worker to be set up.'));
    return 0;
  }
  if (c.emailToday >= c.mail.rules.dailyCap) {
    await later(now + 15 * 60 * 1000, msg('Waiting: today’s sending limit is reached.'));
    return 0;
  }
  c.used++;
  const row = await first(env.DB,
    `SELECT s.id, s.payload, s.addr, s.tries, EXISTS (SELECT 1 FROM stops WHERE addr = s.addr) AS stopped
       FROM sends s WHERE s.batch = ? AND s.status = 'queued' AND s.not_before <= ? ORDER BY s.id LIMIT 1`, batch.ref, now);
  if (!row) {
    c.used++;
    const waiting = await first(env.DB, "SELECT count(*) AS n FROM sends WHERE batch = ? AND status IN ('queued','sending')", batch.ref);
    if (Number(waiting?.n ?? 0) === 0) await run(env.DB, "UPDATE batches SET state = 'done', note = '', dirty = 1 WHERE ref = ?", batch.ref);
    else await run(env.DB, 'UPDATE batches SET next_at = ? WHERE ref = ?', now + 30_000, batch.ref);
    return 0;
  }
  const settle = (status: string, reason: string, id: number) => {
    c.used++;
    return run(env.DB, `UPDATE sends SET status = ?, reason = ?, dirty = 1, ${wipe} WHERE id = ?`, status, reason, now, id);
  };
  if (row.stopped) {
    await settle('skipped', msg('Unsubscribed'), row.id);
    return 0;
  }
  c.used++;
  const claimed = await first(env.DB, "UPDATE sends SET status = 'sending', attempted_at = ? WHERE id = ? AND status = 'queued' RETURNING id", now, row.id);
  if (!claimed) return 0;
  let payload: MailPayload;
  try {
    payload = await open<MailPayload>(keys, row.payload);
  } catch {
    await settle('failed', msg('Unexpected problem'), row.id);
    return 0;
  }
  let inline: { cid: string; type: string; data: Uint8Array } | undefined;
  if (payload.inline) {
    c.used++;
    const found = await env.FILES.getWithMetadata<{ type: string }>(`a:${payload.inline.hash}`, 'arrayBuffer');
    if (!found.value) {
      await settle('failed', msg('The picture for this email is no longer available.'), row.id);
      return 0;
    }
    inline = { cid: payload.inline.cid, type: found.metadata?.type ?? 'image/jpeg', data: new Uint8Array(found.value) };
  }
  const raw = buildMime({ ...payload, inline, date: new Date(now), messageId: `<${crypto.randomUUID()}@${c.mail.ehlo}>` });
  c.emailToday++;

  let failure: SmtpError | null = null;
  try {
    if (!c.session?.usable) {
      c.used++;
      c.session = await SmtpSession.open(await c.connect(), c.mail.server, c.mail.ehlo);
    }
    await c.session.send(payload.from.address, payload.to, raw);
  } catch (error) {
    failure = error instanceof SmtpError ? error : new SmtpError(msg('Unexpected problem'), 'unknown');
    // Whatever went wrong, the next message starts on a fresh connection.
    await c.session?.close();
    c.session = null;
  }

  const done = c.clock();
  const statements: Statement[] = [];
  const pause = (note: string) => statements.push(env.DB.prepare("UPDATE batches SET state = 'paused', note = ?, dirty = 1 WHERE ref = ?").bind(note, batch.ref));
  let advance = true;
  if (!failure) {
    statements.push(env.DB.prepare(`UPDATE sends SET status = 'sent', reason = '', dirty = 1, ${wipe} WHERE id = ?`).bind(done, row.id));
  } else if (failure.outcome === 'busy') {
    // Try again later, a little longer each time, and give up after a while.
    const tries = Number(row.tries) + 1;
    if (tries < MAX_TRIES) {
      statements.push(env.DB.prepare("UPDATE sends SET status = 'queued', not_before = ?, tries = ?, reason = ?, dirty = 1 WHERE id = ?")
        .bind(done + Math.min(60, 2 ** tries) * 60_000, tries, failure.message, row.id));
    } else {
      statements.push(env.DB.prepare(`UPDATE sends SET status = 'failed', reason = ?, tries = ?, dirty = 1, ${wipe} WHERE id = ?`)
        .bind(msg('Gave up after {tries} tries. {message}', { tries, message: failure.message }), tries, done, row.id));
    }
    // A server that is down or limiting would refuse the next one too.
    if (tries >= 3) pause(msg('Paused: the mail server keeps putting messages off. {message}', { message: failure.message }));
    advance = false;
  } else if (failure.outcome === 'auth') {
    statements.push(env.DB.prepare("UPDATE sends SET status = 'queued', not_before = ?, reason = ?, dirty = 1 WHERE id = ?").bind(done + 15 * 60_000, failure.message, row.id));
    pause(failure.message);
    advance = false;
  } else if (failure.outcome === 'rejected') {
    statements.push(env.DB.prepare(`UPDATE sends SET status = 'failed', reason = ?, dirty = 1, ${wipe} WHERE id = ?`).bind(failure.message, done, row.id));
  } else {
    statements.push(env.DB.prepare('UPDATE sends SET status = ?, reason = ?, dirty = 1 WHERE id = ?')
      .bind('unknown', msg('{message} It may or may not have been sent.', { message: failure.message }), row.id));
    pause(msg('Paused: a send had no clear answer. Check it before continuing.'));
    advance = false;
  }
  if (advance) statements.push(waveUpdate(env, batch, done));
  await env.DB.batch(statements);
  c.used++;
  if (failure) {
    c.used++;
    await checkHealth(env, Number(batch.ref));
  }
  if (c.mail.rules.secondsBetween > 0 && c.clock() < c.deadline) await c.sleep(c.mail.rules.secondsBetween * 1000);
  return 1;
}

// ---- A click on the unsubscribe link in a waiting message -----------------------------------

/**
 * The link in a waiting message belongs to one person. Following it takes them off every batch
 * still waiting here, at once. Never throws: the click is already safely queued for the computer.
 */
export async function actOnUnsubscribe(env: Env, token: string, now: number): Promise<void> {
  try {
    const found = await first(env.DB, 'SELECT addr FROM mail_tokens WHERE token = ?', token);
    if (!found) return;
    await env.DB.batch([
      env.DB.prepare('INSERT INTO stops (addr, at) VALUES (?, ?) ON CONFLICT (addr) DO UPDATE SET at = excluded.at').bind(found.addr, now),
      env.DB.prepare(`UPDATE sends SET status = 'skipped', reason = ?, dirty = 1, ${wipe} WHERE addr = ? AND status = 'queued'`).bind(msg('Unsubscribed'), now, found.addr),
    ]);
  } catch (error) {
    console.error(`MAILER: ${(error as Error).stack ?? String(error)}`);
  }
}
