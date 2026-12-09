// The desktop app's door. The Tauri shell starts this server on 127.0.0.1 with a secret that only the shell and
// the server know, and opens its window with it. From then on the window carries it as a cookie.
//
// Other web pages on the same computer can reach 127.0.0.1 too, so anything that is not the app's own window is turned away:
//  - the Host must be this server's own name and port (DNS rebinding sends a rebound name),
//  - a browser that says the request came from another site is refused (CSRF),
//  - everything else needs the secret, as the cookie or as the `x-shoutfetti-app` header the shell itself uses.
// Two things are allowed without it, because a person's own browser has to reach them:
//  - the return from a network's sign-in (/api/social/*/callback), which is protected by its own single-use `state`,
//  - the passkey page opened in the default browser (see `handoff`), which is protected by its own one-time code.
// Without SHOUTFETTI_DESKTOP_TOKEN none of this is on, so the Docker and command-line setups work exactly as before.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { msg } from '../shared/i18n/core.ts';

export const APP_COOKIE = 'shoutfetti_app';
export const HAND_COOKIE = 'shoutfetti_hand';
export const APP_HEADER = 'x-shoutfetti-app';
const HANDOFF_MS = 5 * 60 * 1000;
const MIN_TOKEN = 32;

export type Handler = (request: Request) => Response | Promise<Response>;

/** What the shell asks for now and then, to decide whether to keep the computer awake and what to tell the person. */
export interface DesktopStatus {
  locked: boolean;
  /** Posts that missed their time and are waiting to be moved. */
  missed: number;
  /** When the next post, text or email is due, in milliseconds, or null. */
  nextDue: number | null;
}

export interface DesktopOptions {
  token: string;
  port: number;
  /** Where the app is, e.g. http://localhost:47821. */
  origin: string;
  version: string;
  status: () => DesktopStatus;
  /** Shuts the server down cleanly: the shell asks for this when the person quits. */
  stop?: () => void;
  clock?: () => number;
}

const digest = (value: string) => createHash('sha256').update(value).digest();
export const sameSecret = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

function cookies(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

const text = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra } });

const page = (body: string, status = 200) =>
  new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shoutfetti</title>
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5}</style></head><body>${body}</body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'" } });

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

interface Handoff { expires: number; done: string | null }

/**
 * Wraps the real server. `next` is the Hono app (or the vault's door in front of it).
 * Returns the wrapper, or `next` itself when this is not the desktop app.
 */
export function desktopGuard(options: DesktopOptions | null, next: Handler): Handler {
  if (!options) return next;
  const { token, port, origin } = options;
  if (token.length < MIN_TOKEN) throw new Error('SHOUTFETTI_DESKTOP_TOKEN is too short.');
  const clock = options.clock ?? Date.now;
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  const handoffs = new Map<string, Handoff>();
  const sweep = () => { for (const [k, v] of handoffs) if (v.expires < clock()) handoffs.delete(k); };
  const isApp = (request: Request) => {
    const header = request.headers.get(APP_HEADER);
    if (header !== null) return sameSecret(header, token);
    const cookie = cookies(request)[APP_COOKIE];
    return cookie !== undefined && sameSecret(cookie, token);
  };
  const cookieValue = (name: string, value: string, maxAge?: number) =>
    `${name}=${value}; HttpOnly; SameSite=Strict; Path=/${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;

  return async (request) => {
    const url = new URL(request.url);
    if (!hosts.has(request.headers.get('host') ?? url.host)) return text(msg('Unknown host.'), 421);
    const site = request.headers.get('sec-fetch-site');
    const fromOutside = site === 'cross-site' || site === 'same-site';
    const path = url.pathname;

    // The shell opens its window here, once, and gets its cookie.
    if (path === '/__desktop/enter' && request.method === 'GET') {
      if (!sameSecret(url.searchParams.get('t') ?? '', token)) return text(msg('Not allowed.'), 403);
      return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': cookieValue(APP_COOKIE, token), 'cache-control': 'no-store' } });
    }

    // Coming back from a network's sign-in, in the person's own browser. The network's page may be on another site, so this is
    // the one request that is allowed to say so. It still needs the single-use state it was started with (the route checks that).
    if (request.method === 'GET' && /^\/api\/social\/[a-z]+\/callback$/.test(path) && !isApp(request)) {
      const response = await next(request);
      // Whatever the route would have shown, this browser is not the app: say where to go next, and do not hand it a way in.
      response.body?.cancel().catch(() => undefined);
      return page(`<h1>${escape(msg('Back to Shoutfetti'))}</h1><p>${escape(msg('You can close this tab and go back to the Shoutfetti app. It will show whether the account was connected.'))}</p>`);
    }

    // The passkey page in the default browser (for computers whose app window cannot use passkeys).
    const hand = path.match(/^\/__desktop\/browser\/([A-Za-z0-9_-]{20,64})$/);
    if (hand && request.method === 'GET') {
      sweep();
      const entry = handoffs.get(hand[1]!);
      if (!entry || entry.done) return page(`<h1>${escape(msg('This link has expired.'))}</h1><p>${escape(msg('Go back to Shoutfetti and choose the passkey button again.'))}</p>`, 410);
      return new Response(null, { status: 302, headers: { location: '/handoff.html', 'set-cookie': cookieValue(HAND_COOKIE, hand[1]!, 300), 'cache-control': 'no-store' } });
    }
    const handCookie = cookies(request)[HAND_COOKIE];
    const handing = handCookie && !isApp(request) ? handoffs.get(handCookie) : undefined;
    if (handing && handCookie && handing.expires > clock() && !handing.done) {
      // The handoff page may do only what signing in (or creating the first passkey) needs.
      const ok = (request.method === 'GET' && (path === '/handoff.html' || path.startsWith('/assets/') || path === '/icon.svg' || path === '/api/auth/status'))
        || (request.method === 'POST' && ['/api/auth/login/options', '/api/auth/login/verify', '/api/auth/register/options', '/api/auth/register/verify'].includes(path));
      if (!ok) return text(msg('Not allowed.'), 403);
      if (request.method === 'POST' && request.headers.get('origin') !== origin) return text(msg('Not allowed.'), 403);
      const response = await next(request);
      if ((path === '/api/auth/login/verify' || path === '/api/auth/register/verify') && response.ok) {
        // The session goes to the app window, not to this browser.
        const session = response.headers.getSetCookie().find((c) => /^(__Host-)?shoutfetti=/.test(c));
        if (session) handing.done = session;
        const headers = new Headers(response.headers);
        headers.delete('set-cookie');
        headers.append('set-cookie', cookieValue(HAND_COOKIE, '', 0));
        return new Response(response.body, { status: response.status, headers });
      }
      return response;
    }

    if (!isApp(request)) {
      return page(`<h1>${escape(msg('Shoutfetti'))}</h1><p>${escape(msg('This address belongs to the Shoutfetti app on this computer. Open Shoutfetti from your applications.'))}</p>`, 403);
    }
    if (fromOutside) return text(msg('Not allowed.'), 403);

    if (path === '/__desktop/info') {
      return Response.json({ desktop: true, version: options.version, port }, { headers: { 'cache-control': 'no-store' } });
    }
    if (path === '/__desktop/status') return Response.json(options.status(), { headers: { 'cache-control': 'no-store' } });
    if (path === '/__desktop/stop' && request.method === 'POST') {
      if (request.headers.get('origin') !== null && request.headers.get('origin') !== origin) return text(msg('Not allowed.'), 403);
      setTimeout(() => options.stop?.(), 50);
      return Response.json({ stopping: true });
    }
    if (path === '/__desktop/handoff' && request.method === 'POST') {
      if (request.headers.get('origin') !== origin) return text(msg('Not allowed.'), 403);
      sweep();
      const code = randomBytes(24).toString('base64url');
      handoffs.set(code, { expires: clock() + HANDOFF_MS, done: null });
      return Response.json({ url: `${origin}/__desktop/browser/${code}`, code }, { headers: { 'cache-control': 'no-store' } });
    }
    const claim = path.match(/^\/__desktop\/handoff\/([A-Za-z0-9_-]{20,64})$/);
    if (claim && request.method === 'POST') {
      if (request.headers.get('origin') !== origin) return text(msg('Not allowed.'), 403);
      sweep();
      const entry = handoffs.get(claim[1]!);
      if (!entry) return Response.json({ state: 'expired' }, { status: 410 });
      if (!entry.done) return Response.json({ state: 'waiting' });
      handoffs.delete(claim[1]!);
      const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
      headers.append('set-cookie', entry.done);
      return new Response(JSON.stringify({ state: 'signed-in' }), { headers });
    }
    if (path.startsWith('/__desktop/')) return text(msg('Not found.'), 404);
    return next(request);
  };
}

/** Reads the shell's settings from the environment. Null when this is not the desktop app. */
export function desktopFromEnv(
  env: NodeJS.ProcessEnv, config: { port: number; origin: string }, status: () => DesktopStatus, stop?: () => void,
): DesktopOptions | null {
  const token = env.SHOUTFETTI_DESKTOP_TOKEN;
  if (!token) return null;
  return { token, port: config.port, origin: config.origin, version: env.SHOUTFETTI_DESKTOP_VERSION ?? '', status, stop };
}
