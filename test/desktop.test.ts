// The desktop app's door: only the app's own window gets in, and the person's browser gets in only where it must.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopFromEnv, desktopGuard, type DesktopOptions } from '../src/server/desktop.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { desktopStatus } from '../src/server/desktop-status.ts';

const TOKEN = 'a'.repeat(40);
const ORIGIN = 'http://localhost:47821';
let time = 1_000_000;
const options: DesktopOptions = { token: TOKEN, port: 47821, origin: ORIGIN, version: '1.2.3', clock: () => time, status: () => ({ locked: false, missed: 2, nextDue: 5 }) };
const calls: string[] = [];
const inner = (request: Request) => {
  const path = new URL(request.url).pathname;
  calls.push(`${request.method} ${path}`);
  if (path === '/api/auth/login/verify') return new Response('{}', { headers: { 'set-cookie': 'shoutfetti=SESSION; Path=/; HttpOnly' } });
  return new Response(`inner ${path}`);
};
const door = desktopGuard(options, inner);
const ask = (path: string, init: RequestInit & { host?: string } = {}) =>
  door(new Request(`${ORIGIN}${path}`, { ...init, headers: { host: init.host ?? 'localhost:47821', ...(init.headers as Record<string, string>) } }));
const app = { headers: { 'x-shoutfetti-app': TOKEN } };

test('without the secret nothing gets through, and without the setting nothing changes', async () => {
  assert.equal((await ask('/api/contacts')).status, 403);
  assert.equal((await ask('/api/contacts', { headers: { 'x-shoutfetti-app': 'b'.repeat(40) } })).status, 403);
  assert.equal((await ask('/api/contacts', { headers: { cookie: 'shoutfetti_app=wrong' } })).status, 403);
  assert.equal(calls.length, 0);
  const plain = () => new Response('plain');
  assert.equal(desktopGuard(null, plain), plain);
  assert.equal(desktopFromEnv({}, { port: 1, origin: ORIGIN }, options.status), null);
  assert.throws(() => desktopGuard({ ...options, token: 'short' }, inner));
});

test('a rebound host name is refused, even with the secret', async () => {
  assert.equal((await ask('/', { ...app, host: 'evil.example:47821' })).status, 421);
  assert.equal((await ask('/', { ...app, host: 'localhost:9999' })).status, 421);
  assert.equal((await ask('/', { ...app, host: '127.0.0.1:47821' })).status, 200);
});

test('the window enters once with the secret and then carries a cookie', async () => {
  assert.equal((await ask('/__desktop/enter?t=nope')).status, 403);
  const entered = await ask(`/__desktop/enter?t=${TOKEN}`);
  assert.equal(entered.status, 302);
  const cookie = entered.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const got = await ask('/api/x', { headers: { cookie: cookie.split(';')[0]! } });
  assert.equal(await got.text(), 'inner /api/x');
});

test('a request that another site started is refused', async () => {
  assert.equal((await ask('/api/x', { headers: { ...app.headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await ask('/api/x', { headers: { ...app.headers, 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('a network sign-in coming back in the browser is handled but shows no way in', async () => {
  calls.length = 0;
  const back = await ask('/api/social/x/callback?code=1&state=2', { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.deepEqual(calls, ['GET /api/social/x/callback']);
  assert.equal(back.status, 200);
  assert.match(await back.text(), /go back to the Shoutfetti app/);
  // Only a GET to a callback; a POST or another path is still shut.
  assert.equal((await ask('/api/social/x/callback', { method: 'POST' })).status, 403);
  assert.equal((await ask('/api/social/x/other')).status, 403);
});

test('the shell can read its status, other people cannot', async () => {
  assert.equal((await ask('/__desktop/status')).status, 403);
  assert.deepEqual(await (await ask('/__desktop/status', app)).json(), { locked: false, missed: 2, nextDue: 5 });
  const info = await (await ask('/__desktop/info', app)).json() as { desktop: boolean; version: string };
  assert.equal(info.desktop, true);
  assert.equal(info.version, '1.2.3');
});

test('passkey in the default browser: the session goes to the window, never to the browser', async () => {
  const post = (path: string, headers: Record<string, string>) => ask(path, { method: 'POST', headers: { origin: ORIGIN, ...headers } });
  assert.equal((await ask('/__desktop/handoff', { method: 'POST', headers: app.headers })).status, 403, 'needs the right origin');
  const made = await (await post('/__desktop/handoff', app.headers)).json() as { url: string; code: string };
  assert.match(made.url, /^http:\/\/localhost:47821\/__desktop\/browser\//);
  // The browser opens the link and is allowed only the sign-in.
  const opened = await ask(new URL(made.url).pathname);
  assert.equal(opened.status, 302);
  assert.equal(opened.headers.get('location'), '/handoff.html');
  const hand = { cookie: opened.headers.get('set-cookie')!.split(';')[0]! };
  assert.equal((await ask('/handoff.html', { headers: hand })).status, 200);
  assert.equal((await ask('/api/contacts', { headers: hand })).status, 403);
  assert.equal((await ask('/api/auth/login/verify', { method: 'POST', headers: hand })).status, 403, 'wrong origin');
  assert.equal(((await (await post(`/__desktop/handoff/${made.code}`, app.headers)).json()) as { state: string }).state, 'waiting');
  const verified = await post('/api/auth/login/verify', hand);
  assert.equal(verified.status, 200);
  assert.ok(!verified.headers.getSetCookie().some((c) => c.startsWith('shoutfetti=SESSION')), 'the browser gets no session');
  // The window collects it once.
  const claimed = await post(`/__desktop/handoff/${made.code}`, app.headers);
  assert.equal(((await claimed.json()) as { state: string }).state, 'signed-in');
  assert.match(claimed.headers.getSetCookie()[0]!, /^shoutfetti=SESSION/);
  assert.equal((await post(`/__desktop/handoff/${made.code}`, app.headers)).status, 410);
  assert.equal((await ask(new URL(made.url).pathname)).status, 410);
});

test('a handoff link stops working after five minutes', async () => {
  const made = await (await ask('/__desktop/handoff', { method: 'POST', headers: { ...app.headers, origin: ORIGIN } })).json() as { url: string };
  time += 6 * 60_000;
  assert.equal((await ask(new URL(made.url).pathname)).status, 410);
});

test('the status counts missed posts and finds the next due time', () => {
  const db = openDb(':memory:');
  assert.deepEqual(desktopStatus(db, 1000), { locked: false, missed: 0, nextDue: null });
  const config = loadConfig({ SHOUTFETTI_DATA: '/tmp/x', SHOUTFETTI_REDIRECT_BASE: 'https://desk.example.com/relay/47821/' });
  assert.equal(config.redirectBase, 'https://desk.example.com/relay/47821');
  assert.throws(() => loadConfig({ SHOUTFETTI_DATA: '/tmp/x', SHOUTFETTI_REDIRECT_BASE: 'http://desk.example.com' }), /https/);
  assert.equal(loadConfig({ SHOUTFETTI_DATA: '/tmp/x' }).redirectBase, 'http://localhost:8787');
});

test('the Worker passes a network sign-in on to localhost and nowhere else', async () => {
  const { relay } = await import('../edge/relay.ts');
  const ok = relay(new Request('https://desk.example.com/oauth-relay/47821/api/social/tiktok/callback?code=a&state=b'))!;
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), 'http://localhost:47821/api/social/tiktok/callback?code=a&state=b');
  assert.equal(relay(new Request('https://desk.example.com/oauth-relay/1000/api/social/tiktok/callback'))!.status, 400);
  assert.equal(relay(new Request('https://desk.example.com/oauth-relay/47821/api/social/tiktok/callback', { method: 'POST' }))!.status, 400);
  assert.equal(relay(new Request('https://desk.example.com/oauth-relay/47821/evil')), null);
  assert.equal(relay(new Request('https://desk.example.com/oauth-relay/47821/api/social/..%2f..%2fx/callback')), null);
});
