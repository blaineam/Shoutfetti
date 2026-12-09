// Shoutfetti's front desk on Cloudflare Workers. It is the only part the public ever touches.
//
//   - It shows the sign-up form, terms and privacy pages. Your computer renders them and
//     hands them over (PUT /_edge/page), so the wording is always the app's own.
//   - It holds the pictures Twilio fetches (KV), for three days.
//   - It catches everything that must not be lost while your computer is off: sign-ups,
//     Twilio's incoming texts and delivery reports, email unsubscribes and confirmations.
//     Each is kept as it arrived, byte for byte, in a queue (D1).
//
// Your computer asks for the queue over an outbound connection (GET /_edge/pull), replays each
// item into the app exactly as if it had arrived there, and then says so (POST /_edge/ack). All
// checks that matter (Twilio's signature, email tokens, limits) therefore happen on your
// computer. By default this Worker holds no Twilio or email secret. The one secret it holds is
// EDGE_KEY, which only lets your computer read the queue and publish pages.
//
// The one exception is opt-in: "Send while this computer is off" (edge/sender.ts for texts,
// edge/mailer.ts for email). The owner switches it on, the computer then gives the Worker the Twilio
// sign-in or the mail server's (sealed), and the Worker sends what the computer has already
// approved. See those files for what it holds and for how long.
//
// No dependencies beyond the shared rules in src/shared, so it can be read in one sitting.
import { originAllowed } from '../src/shared/chat.ts';
import { EDGE_VERSION } from '../src/shared/edge-version.ts';
import { ICON_SVG } from './icon.ts';
import { fromAcceptHeader, isLanguage, type Language } from '../src/shared/i18n/core.ts';
import { actOnUnsubscribe } from './mailer.ts';
import { phoneRequest } from './phone.ts';
import { relay } from './relay.ts';
import { actOnTwilio, runSender, SENDER_SCHEMA, SENDER_UPGRADES, senderRequest } from './sender.ts';


export interface Statement {
  bind(...values: Array<string | number | null>): Statement;
  run(): Promise<unknown>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}
interface Files {
  put(key: string, value: ArrayBuffer, options: { expirationTtl: number; metadata: { type: string } }): Promise<void>;
  getWithMetadata<M>(key: string, type: 'arrayBuffer'): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
}
export interface Env {
  DB: Database;
  FILES: Files;
  EDGE_KEY?: string;
  /** Only for tests: where Twilio's messages API is. */
  TWILIO_API?: string;
  /** Database calls and fetches one sending run may use; Workers Paid can raise it. */
  SENDER_BUDGET?: string;
  /** Only for tests: lets email go to a mail server without TLS. A real Worker never accepts that. */
  ALLOW_PLAIN_SMTP?: string;
}

const MAX_FORM = 64 * 1024;
const MAX_HOOK = 512 * 1024;
const MAX_PAGE = 1024 * 1024;
const MAX_PICTURE = 6 * 1024 * 1024;
const MAX_QUEUE = 2000;
const PICTURE_SECONDS = 3 * 24 * 3600;
/** A send handed over ahead of time needs its pictures until it goes out, up to this long. */
const MAX_PICTURE_DAYS = 28;
const FORMS_PER_HOUR = 6;
const KEEP_QUEUE_DAYS = 14;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, headers TEXT NOT NULL, body TEXT NOT NULL, ip TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS pages (key TEXT PRIMARY KEY, status INTEGER NOT NULL, html TEXT NOT NULL, csp TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS hits (ip TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS links (code TEXT PRIMARY KEY, url TEXT NOT NULL, clicks INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS hits_ip ON hits (ip, at)',
  ...SENDER_SCHEMA,
];
const ready = new WeakMap<Database, Promise<unknown>>();
/** Makes the tables on first use, once per database, so setup has no separate step. */
function prepared(env: Env): Promise<unknown> {
  let found = ready.get(env.DB);
  if (!found) {
    found = env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql))).then(async () => {
      // A database made before a column existed gets it now. Each is tried alone, and "already there" is fine.
      for (const sql of SENDER_UPGRADES) {
        try { await env.DB.prepare(sql).run(); } catch { /* already there */ }
      }
    }).catch((error) => {
      ready.delete(env.DB);
      throw error;
    });
    ready.set(env.DB, found);
  }
  return found;
}

const text = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra } });
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}
/** Compares fixed-length digests, so timing says nothing about the key. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Reads a body, refusing anything larger than the limit even when its length is not declared. */
async function limitedBody(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

async function meta(env: Env, key: string): Promise<string | null> {
  return (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
}

const FORWARDED_HEADERS = ['content-type', 'x-twilio-signature', 'x-twilio-email-event-webhook-signature', 'x-twilio-email-event-webhook-timestamp', 'x-amz-sns-message-type', 'telnyx-signature-ed25519', 'telnyx-timestamp'];

async function enqueue(env: Env, request: Request, body: Uint8Array, now: number): Promise<boolean> {
  const count = await env.DB.prepare('SELECT count(*) AS n FROM queue').first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_QUEUE) return false;
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  const url = new URL(request.url);
  // The chat checks which website a message came from, and by the time the computer reads it the browser's header is gone.
  const visitorOrigin = request.headers.get('origin');
  if (url.pathname.startsWith('/chat/') && visitorOrigin) headers['x-visitor-origin'] = visitorOrigin;
  await env.DB.prepare('INSERT INTO queue (at, method, path, headers, body, ip) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(now, request.method, url.pathname + url.search, JSON.stringify(headers), toBase64(body), request.headers.get('cf-connecting-ip') ?? 'unknown')
    .run();
  return true;
}

// ---- Pages the app has published ------------------------------------------------------------

async function language(env: Env, request: Request): Promise<Language> {
  const asked = new URL(request.url).searchParams.get('lang');
  if (isLanguage(asked)) return asked;
  const header = request.headers.get('accept-language');
  const fallback = await meta(env, 'language');
  if (!header) return isLanguage(fallback) ? fallback : 'en';
  const found = fromAcceptHeader(header);
  // English is also the answer when nothing matched, so check that it was really asked for.
  return found === 'en' && !/(^|,)\s*en\b/i.test(header) && isLanguage(fallback) ? fallback : found;
}

async function show(env: Env, key: string, lang: Language, statusOverride?: number): Promise<Response> {
  const row = await env.DB.prepare('SELECT status, html, csp FROM pages WHERE key = ?').bind(`${key}:${lang}`).first<{ status: number; html: string; csp: string }>()
    ?? (lang === 'en' ? null : await env.DB.prepare('SELECT status, html, csp FROM pages WHERE key = ?').bind(`${key}:en`).first<{ status: number; html: string; csp: string }>());
  if (!row) return text('This page is not set up yet.', 404);
  return new Response(row.html, {
    status: statusOverride ?? row.status,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': row.csp, 'referrer-policy': 'same-origin',
      'cache-control': 'no-store', 'content-language': lang, 'x-content-type-options': 'nosniff',
    },
  });
}

// ---- What visitors may do -------------------------------------------------------------------

async function signUp(env: Env, request: Request, now: number): Promise<Response> {
  const lang = await language(env, request);
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== new URL(request.url).origin) return text('This form came from another site.', 403);
  const open = { text: (await meta(env, 'open_text')) === '1', email: (await meta(env, 'open_email')) === '1' };
  if (!open.text && !open.email) return show(env, 'closed', lang);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  await env.DB.prepare('DELETE FROM hits WHERE at < ?').bind(now - 3600_000).run();
  const recent = await env.DB.prepare('SELECT count(*) AS n FROM hits WHERE ip = ?').bind(ip).first<{ n: number }>();
  if ((recent?.n ?? 0) >= FORMS_PER_HOUR) return show(env, 'many', lang);
  await env.DB.prepare('INSERT INTO hits (ip, at) VALUES (?, ?)').bind(ip, now).run();

  const raw = await limitedBody(request, MAX_FORM);
  if (!raw) return text('That form is too large.', 413);
  const form = new URLSearchParams(new TextDecoder().decode(raw));
  const field = (name: string) => (form.get(name) ?? '').trim();
  const wantsText = open.text && field('sms') === 'yes';
  const wantsEmail = open.email && field('emailConsent') === 'yes';
  // A robot filled in the hidden box. It gets the same thanks, and nothing is kept.
  const thanks = () => show(env, wantsText && wantsEmail ? 'thanks-both' : wantsText ? 'thanks-text' : 'thanks-email', lang);
  if (field('website')) return thanks();
  if (!wantsText && !wantsEmail) return show(env, 'tick', lang);
  // Only a rough look. The app checks properly, and gives nothing away about who is on the list.
  if (wantsText && !/^\+?[\d\s().-]{7,25}$/.test(field('phone'))) return show(env, 'bad', lang);
  if (wantsEmail && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(field('email'))) return show(env, 'bad', lang);
  if (!await enqueue(env, request, raw, now)) return show(env, 'many', lang);
  return thanks();
}

const TOKEN = /^[A-Za-z0-9_-]{8,300}$/;
const PICTURE = /^[A-Za-z0-9_-]{8,40}\.(jpg|png|gif)$/;

async function webhook(env: Env, request: Request, now: number, path: string): Promise<Response> {
  // A cheap first filter. The app checks the real signature.
  const looksRight = path.startsWith('/hooks/twilio/') ? request.headers.has('x-twilio-signature')
    : path === '/hooks/ses' ? request.headers.has('x-amz-sns-message-type')
    : path === '/hooks/telnyx' ? request.headers.has('telnyx-signature-ed25519')
    : request.headers.has('x-twilio-email-event-webhook-signature');
  if (!looksRight) return text('Not accepted', 403);
  const body = await limitedBody(request, MAX_HOOK);
  if (!body) return text('Too large', 413);
  if (!await enqueue(env, request, body, now)) return text('Busy', 503);
  // With sending from the Worker switched on, a signed STOP or delivery report is also acted on here.
  if (path === '/hooks/twilio/inbound' || path === '/hooks/twilio/status') await actOnTwilio(env, request, body, path, now);
  if (path === '/hooks/twilio/inbound') {
    return new Response('<?xml version="1.0" encoding="UTF-8"?><Response/>', { headers: { 'content-type': 'text/xml' } });
  }
  return path === '/hooks/ses' || path === '/hooks/telnyx' ? text('ok') : new Response(null, { status: 204 });
}

// ---- The chat widget: only what can work while the computer is off -------------------------------
// The Worker serves the script, says the owner is away, and keeps a left message. The computer reads it later like a sign-up.

const MAX_CHAT = 16 * 1024;
const CHATS_PER_HOUR = 5;

interface ChatSite { key: string; origins: string[]; color?: string; greeting?: string }
async function chatSites(env: Env): Promise<ChatSite[]> {
  try {
    const list = JSON.parse((await meta(env, 'chat_sites')) ?? '[]') as ChatSite[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
const chatJson = (value: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(value), {
    status, headers: {
      'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
    },
  });

async function chatRequest(env: Env, request: Request, now: number, path: string): Promise<Response> {
  const origin = request.headers.get('origin');
  const sites = await chatSites(env);
  if (path === '/chat/widget.js' && request.method === 'GET') {
    const script = await meta(env, 'chat_js');
    if (!script) return text('Not found', 404);
    return new Response(script, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', 'cross-origin-resource-policy': 'cross-origin', 'x-content-type-options': 'nosniff' } });
  }
  const known = origin && sites.some((s) => originAllowed(s.origins, origin)) ? origin : null;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'cache-control': 'no-store', ...(known ? { 'access-control-allow-origin': known, vary: 'Origin' } : {}),
      'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600',
    } });
  }
  const siteFor = (key: unknown) => sites.find((s) => s.key === key && originAllowed(s.origins, origin));
  if (path === '/chat/api/config' && request.method === 'GET') {
    const site = siteFor(new URL(request.url).searchParams.get('key'));
    if (!site) return chatJson({ enabled: false }, 200, known);
    // Nobody can answer live from here: the owner's computer only ever calls out. A message is kept for when it does.
    return chatJson({ enabled: true, online: false, business: (await meta(env, 'chat_business')) ?? '', color: site.color ?? '', greeting: site.greeting ?? '' }, 200, known);
  }
  if (path === '/chat/api/start' && request.method === 'POST') {
    const raw = await limitedBody(request, MAX_CHAT);
    if (!raw) return chatJson({ error: 'Too large' }, 413, known);
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
    } catch {
      return chatJson({ error: 'Bad request' }, 400, known);
    }
    if (!input || typeof input !== 'object' || !siteFor(input.key)) return chatJson({ error: 'Chat is not available on this website.' }, 403, known);
    // A robot filled in the hidden box. It is told it worked, and nothing is kept.
    if (typeof input.website === 'string' && input.website.trim()) return chatJson({ ok: true }, 200, known);
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim() : '';
    if (!message || message.length > 2000) return chatJson({ error: 'Write a message first.' }, 400, known);
    if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(email)) return chatJson({ error: 'Give your email address so we can reply.' }, 400, known);
    const ip = `chat:${request.headers.get('cf-connecting-ip') ?? 'unknown'}`;
    await env.DB.prepare('DELETE FROM hits WHERE at < ?').bind(now - 3600_000).run();
    const recent = await env.DB.prepare('SELECT count(*) AS n FROM hits WHERE ip = ?').bind(ip).first<{ n: number }>();
    if ((recent?.n ?? 0) >= CHATS_PER_HOUR) return chatJson({ error: 'Too many tries. Wait a minute.' }, 429, known);
    await env.DB.prepare('INSERT INTO hits (ip, at) VALUES (?, ?)').bind(ip, now).run();
    // Always a left message here, whatever the page thought.
    const kept = new TextEncoder().encode(JSON.stringify({ ...input, offline: true }));
    if (!await enqueue(env, request, kept, now)) return chatJson({ error: 'Chat is busy right now. Please try again later.' }, 503, known);
    return chatJson({ ok: true }, 200, known);
  }
  return chatJson({ error: 'This conversation is no longer open.' }, 404, known);
}

async function publicRequest(env: Env, request: Request, now: number): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const post = request.method === 'POST';
  if (path === '/healthz' && request.method === 'GET') return text('ok');
  if (path === '/chat/widget.js' || path.startsWith('/chat/api/')) return chatRequest(env, request, now, path);
  if (path.startsWith('/hooks/phone/')) {
    const answered = await phoneRequest(env, request, now, path, { enqueue });
    if (answered) return answered;
  }
  if (post && ['/hooks/twilio/inbound', '/hooks/twilio/status', '/hooks/telnyx', '/hooks/ses', '/hooks/sendgrid'].includes(path)) return webhook(env, request, now, path);

  if (request.method === 'GET' || request.method === 'HEAD') {
    // The pages carry the app's icon, and browsers ask for this one by name.
    if (path === '/icon.svg' || path === '/favicon.ico') {
      return new Response(request.method === 'HEAD' ? null : ICON_SVG, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }
    const short = path.match(/^\/l\/([A-Za-z0-9]{4,12})$/);
    if (short) {
      const found = await env.DB.prepare('SELECT url FROM links WHERE code = ?').bind(short[1]!).first<{ url: string }>();
      if (!found) return text('Not found', 404);
      await env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE code = ?').bind(short[1]!).run();
      return new Response(null, { status: 302, headers: { location: found.url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' } });
    }
    const lang = await language(env, request);
    if (path === '/join') return show(env, 'join', lang);
    if (path === '/terms') return show(env, 'terms', lang);
    if (path === '/privacy') return show(env, 'privacy', lang);
    const link = path.match(/^\/([uc])\/(.+)$/);
    if (link && TOKEN.test(link[2]!)) return show(env, link[1] === 'u' ? 'unsub' : 'confirm', lang);
    const picture = path.match(/^\/m\/(.+)$/);
    if (picture && PICTURE.test(picture[1]!)) {
      const found = await env.FILES.getWithMetadata<{ type: string }>(`m:${picture[1]}`, 'arrayBuffer');
      if (!found.value) return text('Not found', 404);
      return new Response(found.value, {
        headers: {
          'content-type': found.metadata?.type ?? 'image/jpeg', 'content-disposition': `inline; filename="${picture[1]}"`,
          'cache-control': 'private, max-age=3600', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff',
        },
      });
    }
    return text('Not found', 404);
  }

  if (post && path === '/join') return signUp(env, request, now);
  const link = post ? path.match(/^\/([uc])\/(.+)$/) : null;
  if (link && TOKEN.test(link[2]!)) {
    const body = await limitedBody(request, MAX_FORM);
    if (!body) return text('Too large', 413);
    if (!await enqueue(env, request, body, now)) return text('Busy', 503);
    // With sending from the Worker on, following the link in a waiting message takes that person off its batch at once.
    if (link[1] === 'u') await actOnUnsubscribe(env, link[2]!, now);
    return show(env, link[1] === 'u' ? 'unsub-done' : 'confirm-done', await language(env, request));
  }
  return text('Not found', 404);
}

// ---- What your computer may do (needs EDGE_KEY) ---------------------------------------------

async function ownerRequest(env: Env, request: Request, now: number): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  const sending = await senderRequest(env, request, path, now);
  if (sending) return sending;
  if (path === '/_edge/pull' && request.method === 'GET') {
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? 25) || 25));
    const rows = await env.DB.prepare('SELECT id, at, method, path, headers, body, ip FROM queue ORDER BY id LIMIT ?').bind(limit).all<
      { id: number; at: number; method: string; path: string; headers: string; body: string; ip: string }>();
    const left = await env.DB.prepare('SELECT count(*) AS n FROM queue').first<{ n: number }>();
    return json({
      version: EDGE_VERSION,
      items: rows.results.map((r) => ({ ...r, headers: JSON.parse(r.headers) as Record<string, string> })),
      remaining: Math.max(0, (left?.n ?? 0) - rows.results.length),
    });
  }
  if (path === '/_edge/ack' && request.method === 'POST') {
    const { ids } = await request.json() as { ids?: unknown };
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every((i) => Number.isInteger(i))) return text('Bad request', 400);
    await env.DB.batch([
      ...ids.map((id) => env.DB.prepare('DELETE FROM queue WHERE id = ?').bind(id as number)),
      env.DB.prepare('DELETE FROM queue WHERE at < ?').bind(now - KEEP_QUEUE_DAYS * 24 * 3600_000),
    ]);
    return json({ ok: true });
  }
  const page = path.match(/^\/_edge\/page\/([a-z-]+:[A-Za-z-]+)$/);
  if (page && request.method === 'PUT') {
    const raw = await limitedBody(request, MAX_PAGE);
    if (!raw) return text('Too large', 413);
    const { status, html, csp } = JSON.parse(new TextDecoder().decode(raw)) as { status: number; html: string; csp: string };
    if (![200, 400, 429].includes(status) || typeof html !== 'string' || typeof csp !== 'string') return text('Bad request', 400);
    await env.DB.prepare('INSERT INTO pages (key, status, html, csp) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET status = excluded.status, html = excluded.html, csp = excluded.csp')
      .bind(page[1]!, status, html, csp).run();
    return json({ ok: true });
  }
  if (path === '/_edge/meta' && request.method === 'PUT') {
    const values = await request.json() as Record<string, unknown>;
    const allowed = ['open_text', 'open_email', 'language', 'chat_js', 'chat_sites', 'chat_business'];
    await env.DB.batch(Object.entries(values).filter(([key]) => allowed.includes(key)).map(([key, value]) =>
      env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, String(value))));
    return json({ ok: true });
  }
  const picture = path.match(/^\/_edge\/media\/(.+)$/);
  if (picture && request.method === 'PUT') {
    if (!PICTURE.test(picture[1]!)) return text('Bad name', 400);
    const type = request.headers.get('content-type') ?? '';
    if (!['image/jpeg', 'image/png', 'image/gif'].includes(type)) return text('Bad type', 400);
    const data = await limitedBody(request, MAX_PICTURE);
    if (!data) return text('Too large', 413);
    const days = Number(request.headers.get('x-keep-days') ?? 0);
    const keep = Number.isInteger(days) && days > 3 ? Math.min(days, MAX_PICTURE_DAYS) * 24 * 3600 : PICTURE_SECONDS;
    await env.FILES.put(`m:${picture[1]}`, data.buffer as ArrayBuffer, { expirationTtl: keep, metadata: { type } });
    return json({ ok: true });
  }
  // The short links, all at once: those listed are kept, and any not listed are removed. Clicks counted here are kept.
  if (path === '/_edge/links' && request.method === 'PUT') {
    const raw = await limitedBody(request, MAX_PAGE);
    if (!raw) return text('Too large', 413);
    const { links } = JSON.parse(new TextDecoder().decode(raw)) as { links?: Array<{ code?: unknown; url?: unknown }> };
    if (!Array.isArray(links) || links.length > 5000) return text('Bad request', 400);
    const good = links.filter((l): l is { code: string; url: string } =>
      typeof l.code === 'string' && /^[A-Za-z0-9]{4,12}$/.test(l.code) && typeof l.url === 'string' && /^https?:\/\//.test(l.url) && l.url.length <= 2000);
    if (good.length !== links.length) return text('Bad request', 400);
    const keep = good.map((l) => l.code);
    await env.DB.batch([
      ...good.map((l) => env.DB.prepare('INSERT INTO links (code, url) VALUES (?, ?) ON CONFLICT (code) DO UPDATE SET url = excluded.url').bind(l.code, l.url)),
      ...(keep.length ? [env.DB.prepare(`DELETE FROM links WHERE code NOT IN (${keep.map(() => '?').join(',')})`).bind(...keep)] : [env.DB.prepare('DELETE FROM links')]),
    ]);
    return json({ ok: true, links: good.length });
  }
  if (path === '/_edge/clicks' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT code, clicks FROM links WHERE clicks > 0 LIMIT 500').all<{ code: string; clicks: number }>();
    return json({ clicks: Object.fromEntries(rows.results.map((r) => [r.code, r.clicks])) });
  }
  // The computer says which counts it has taken, and they are taken off, so a click arriving in between is never lost.
  if (path === '/_edge/clicks' && request.method === 'POST') {
    const { clicks } = await request.json() as { clicks?: Record<string, unknown> };
    const entries = Object.entries(clicks ?? {}).filter(([code, n]) => /^[A-Za-z0-9]{4,12}$/.test(code) && Number.isInteger(n) && (n as number) > 0).slice(0, 500);
    await env.DB.batch(entries.map(([code, n]) => env.DB.prepare('UPDATE links SET clicks = max(0, clicks - ?) WHERE code = ?').bind(n as number, code)));
    return json({ ok: true });
  }
  if (path === '/_edge/status' && request.method === 'GET') {
    const queued = await env.DB.prepare('SELECT count(*) AS n, min(at) AS oldest FROM queue').first<{ n: number; oldest: number | null }>();
    const pages = await env.DB.prepare('SELECT count(*) AS n FROM pages').first<{ n: number }>();
    return json({ version: EDGE_VERSION, queued: queued?.n ?? 0, oldest: queued?.oldest ?? null, pages: pages?.n ?? 0 });
  }
  return text('Not found', 404);
}

export default {
  /** The Cron Trigger: once a minute, sends what the computer has handed over (see sender.ts). */
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    try {
      await prepared(env);
      await runSender(env);
    } catch (error) {
      console.error(`SENDER: ${(error as Error).stack ?? String(error)}`);
    }
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const relayed = relay(request);
      if (relayed) return relayed;
      await prepared(env);
      const now = Date.now();
      if (new URL(request.url).pathname.startsWith('/_edge/')) {
        if (!env.EDGE_KEY) return text('Not set up: this Worker has no EDGE_KEY yet.', 503);
        const given = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? '';
        if (!await sameSecret(given, env.EDGE_KEY)) return text('Not allowed', 401);
        return await ownerRequest(env, request, now);
      }
      return await publicRequest(env, request, now);
    } catch (error) {
      console.error((error as Error).stack ?? String(error));
      return text('Something went wrong.', 500);
    }
  },
};
