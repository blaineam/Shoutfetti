import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeProof, PROOF_HEADER, WORKSPACE_HEADER } from '../src/server/managed/proof.ts';
import { SharedClient } from '../src/server/managed/shared-client.ts';
import { SHARED_PLACEHOLDER } from '../src/server/secrets.ts';
import { harness } from './managed-cp-harness.ts';

const SECRET = 'THE-REAL-SECRET-VALUE-0123456789';
function appsDir(t: { after: (f: () => void) => void }, which: string[] = ['x', 'youtube', 'meta']) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-shared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const n of which) writeFileSync(join(dir, `shared_${n}`), JSON.stringify({ clientId: `id-${n}-12345`, clientSecret: `${SECRET}-${n}` }), { mode: 0o600 });
  return dir;
}

test('the shared apps: the child is told only public ids, its app settings read as saved and the service\'s own, and it cannot save its own', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  const jar = await h.signUp('a@example.com');
  assert.deepEqual(h.shared.offered().sort(), ['meta', 'x', 'youtube']);
  assert.equal(JSON.stringify(h.shared.publicIds()).includes(SECRET), false);
  const status = ((await (await h.req('/api/social', { jar })).json()) as { x: { appSaved: boolean; shared: boolean; clientId: string } }).x;
  assert.equal(status.appSaved, true);
  assert.equal(status.shared, true);
  assert.equal(status.clientId, 'id-x-12345');
  const save = await h.req('/api/social/x/app', { method: 'PUT', jar, body: { clientId: 'own-client-id-1', clientSecret: 'own-client-secret-1' } });
  assert.equal(save.status, 409);
  // The workspace's own folder never holds the secret, and its environment never had it.
  const { spawnSync } = await import('node:child_process');
  assert.equal(spawnSync('grep', ['-rl', SECRET, h.store.dirOf(1)], { encoding: 'utf8' }).stdout.trim(), '', 'the secret is not in the workspace folder');
});

test('the relay swaps the stand-in for the real secret only on that network\'s own token request, and refuses everything else', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  const seen: Array<{ url: string; auth: string | null; body: string }> = [];
  const fake = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), auth: new Headers(init.headers).get('authorization'), body: String(init.body ?? '') });
    return new Response(JSON.stringify({ access_token: 'a', echo: SECRET + '-x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const { SharedApps } = await import('../src/server/managed/controlplane/shared-apps.ts');
  const apps = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t), fetch: fake });
  const basic = `Basic ${Buffer.from(`id-x-12345:${SHARED_PLACEHOLDER}x`).toString('base64')}`;
  const ok = await apps.relay(1, { method: 'POST', url: 'https://api.x.com/2/oauth2/token', headers: { authorization: basic, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=authorization_code&code=abc' });
  assert.equal(ok.status, 200);
  assert.equal(Buffer.from(seen[0]!.auth!.slice(6), 'base64').toString(), `id-x-12345:${SECRET}-x`);
  assert.ok(!ok.body.includes(SECRET), 'a secret echoed back is removed');
  // Google: in the body, form-encoded.
  await apps.relay(1, { method: 'POST', url: 'https://oauth2.googleapis.com/token', headers: {}, body: `client_secret=${encodeURIComponent(SHARED_PLACEHOLDER + 'youtube')}&code=c` });
  assert.ok(seen[1]!.body.includes(`${SECRET}-youtube`));
  // Meta: in the query string.
  await apps.relay(1, { method: 'GET', url: `https://graph.facebook.com/v21.0/oauth/access_token?client_secret=${encodeURIComponent(SHARED_PLACEHOLDER + 'meta')}&code=c`, headers: {}, body: '' });
  assert.ok(seen[2]!.url.includes(encodeURIComponent(`${SECRET}-meta`)));
  const sent = seen.length;
  // Refused: another host, the wrong network's address, a path that is not a token request, two networks at once. Nothing is sent.
  for (const bad of [
    { method: 'POST', url: 'https://evil.example/2/oauth2/token', headers: { authorization: basic }, body: '' },
    { method: 'POST', url: 'https://oauth2.googleapis.com/token', headers: { authorization: basic }, body: '' },
    { method: 'POST', url: 'https://api.x.com/2/tweets', headers: { authorization: basic }, body: '' },
    { method: 'POST', url: 'https://api.x.com/2/oauth2/token', headers: {}, body: `a=${SHARED_PLACEHOLDER}x&b=${SHARED_PLACEHOLDER}youtube` },
    { method: 'POST', url: 'https://api.x.com/2/oauth2/token', headers: {}, body: `a=${SHARED_PLACEHOLDER}nope` },
  ] as Array<{ method: string; url: string; headers: Record<string, string>; body: string }>) await assert.rejects(() => apps.relay(1, bad), /refused/);
  assert.equal(seen.length, sent);
});

test('limits: the plan\'s allowance, the whole service\'s ceiling, a network switch and a block for one workspace', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t), SHOUTFETTI_CP_CAP_YOUTUBE_PER_DAY: '3', SHOUTFETTI_CP_CAP_X_PER_MONTH: '40' });
  await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  const { SharedApps } = await import('../src/server/managed/controlplane/shared-apps.ts');
  const apps = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t), caps: { perDay: { youtube: 3 }, perMonth: { x: 40 } }, clock: () => Date.now() });
  // Starter has 4 YouTube uploads a month, but the service-wide day cap here is 3.
  for (let i = 0; i < 3; i++) apps.consume(1, 'youtube', 1);
  assert.throws(() => apps.consume(2, 'youtube', 1), /limit for everyone/);
  // X: a post with a link is 14 units; starter allows 100.
  for (let i = 0; i < 2; i++) apps.consume(1, 'x', 14);
  assert.throws(() => apps.consume(1, 'x', 14), /limit for everyone/, 'the service-wide month cap (40) is hit before the plan\'s 100');
  // The plan's own allowance, with no service cap in the way.
  const roomy = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t) });
  for (let i = 0; i < 120; i++) roomy.consume(2, 'meta', 1);
  assert.throws(() => roomy.consume(2, 'meta', 1), /Facebook allowance this month: 120 of 120 used/);
  // A switch, and a block, each with a plain reason.
  roomy.setSwitch('x', true, 'testing');
  assert.throws(() => roomy.consume(2, 'x', 1), /switched off for now/);
  roomy.setSwitch('x', false, '');
  roomy.block(2, 'x', 'abuse');
  assert.throws(() => roomy.consume(2, 'x', 1), /switched off for your workspace/);
  roomy.unblock(2, 'x');
  roomy.consume(2, 'x', 1);
  assert.throws(() => roomy.consume(2, 'threads', 1), /does not have a Threads app/);
});

test('a workspace process proves itself to the service, and nobody else can use the internal routes', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { jar });
  const running = h.pool.peek(1)!;
  const call = (path: string, body: unknown, proof: string | null, id = 1) => h.req(path, { method: 'POST', body, headers: { [WORKSPACE_HEADER]: String(id), ...(proof ? { [PROOF_HEADER]: proof } : {}) } });
  const path = '/cp/internal/shared/consume';
  assert.equal((await call(path, { network: 'youtube' }, null)).status, 403);
  assert.equal((await call(path, { network: 'youtube' }, makeProof(Buffer.alloc(32), 1, 'c', 'POST', path))).status, 403, 'a proof made with another secret');
  assert.equal((await call(path, { network: 'youtube' }, makeProof(running.secret, 1, 's', 'POST', path))).status, 403, 'a proof for entering is not a proof for calling');
  assert.equal((await call(path, { network: 'youtube' }, makeProof(running.secret, 1, 'c', 'POST', '/cp/internal/shared/relay'))).status, 403, 'a proof for another path');
  const ok = await call(path, { network: 'youtube' }, makeProof(running.secret, 1, 'c', 'POST', path));
  assert.equal(ok.status, 200, await ok.clone().text());
  // And the workspace gate never accepts a proof made for calling the service.
  const entry = await fetch(`http://127.0.0.1:${running.port}/api/contacts`, { headers: { [PROOF_HEADER]: makeProof(running.secret, 1, 'c', 'GET', '/api/contacts') } });
  assert.equal(entry.status, 403);
});

test('the send worker proves itself with its own key, for a workspace that exists, and only when the service has that key', async (t) => {
  const keys = mkdtempSync(join(tmpdir(), 'sf-wk-'));
  t.after(() => rmSync(keys, { recursive: true, force: true }));
  const workerKey = randomBytes(32);
  writeFileSync(join(keys, 'worker.key'), `${workerKey.toString('base64')}\n`, { mode: 0o600 });
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t), SHOUTFETTI_WORKER_KEY_FILE: join(keys, 'worker.key') });
  await h.signUp('a@example.com');
  const path = '/cp/internal/shared/consume';
  const call = (proof: string, id = 1) => h.req(path, { method: 'POST', body: { network: 'youtube' }, headers: { [WORKSPACE_HEADER]: String(id), [PROOF_HEADER]: proof } });
  // The workspace is locked (no process is running for it): the worker can still ask for its allowance.
  const ok = await call(makeProof(workerKey, 1, 'w', 'POST', path));
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await call(makeProof(randomBytes(32), 1, 'w', 'POST', path))).status, 403, 'another key');
  assert.equal((await call(makeProof(workerKey, 1, 'w', 'POST', '/cp/internal/shared/relay'))).status, 403, 'a proof for another path');
  assert.equal((await call(makeProof(workerKey, 99, 'w', 'POST', path), 99)).status, 403, 'a workspace that does not exist');
  assert.equal((await call(makeProof(workerKey, 1, 'c', 'POST', path))).status, 403, 'the worker key is not a workspace secret');
  const without = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  await without.signUp('b@example.com');
  assert.equal((await without.req(path, { method: 'POST', body: { network: 'youtube' }, headers: { [WORKSPACE_HEADER]: '1', [PROOF_HEADER]: makeProof(workerKey, 1, 'w', 'POST', path) } })).status, 403, 'no worker key set: no such door');
});

test('SharedClient sends only requests that carry the stand-in through the service, and posts ask for allowance first', async () => {
  const calls: string[] = [];
  const brokerFetch = (async (url: string) => {
    calls.push(String(url));
    if (String(url).endsWith('/relay')) return Response.json({ status: 200, body: '{"access_token":"t"}', contentType: 'application/json' });
    return Response.json({ error: 'No allowance.' }, { status: 429 });
  }) as unknown as typeof fetch;
  const client = new SharedClient({ id: 1, secret: Buffer.alloc(32, 1), broker: 'http://127.0.0.1:1', apps: { x: 'id-x-12345' }, fetch: brokerFetch });
  const direct: string[] = [];
  const wrapped = client.wrapFetch((async (url: string) => { direct.push(String(url)); return new Response('ok'); }) as unknown as typeof fetch);
  await wrapped('https://api.x.com/2/users/me');
  assert.deepEqual(direct, ['https://api.x.com/2/users/me']);
  const viaService = await wrapped('https://api.x.com/2/oauth2/token', { method: 'POST', body: new URLSearchParams({ client_secret: `${SHARED_PLACEHOLDER}x` }) });
  assert.equal(await viaService.text(), '{"access_token":"t"}');
  assert.equal(direct.length, 1, 'the secret request did not go out from here');
  await assert.rejects(() => client.consume('x'), /No allowance/);
});

test('the whole service has a daily X budget: it stops, alerts once, and the plan messages say used of limit', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  const { SharedApps } = await import('../src/server/managed/controlplane/shared-apps.ts');
  const apps = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t), caps: { perDay: { x: 28 }, perMonth: {} } });
  const errors: string[] = [];
  const log = console.error; console.error = (m: string) => { errors.push(String(m)); };
  try {
    apps.consume(1, 'x', 14); apps.consume(1, 'x', 14);
    assert.throws(() => apps.consume(1, 'x', 1), /limit for everyone/);
    assert.throws(() => apps.consume(1, 'x', 1), /limit for everyone/);
  } finally { console.error = log; }
  assert.equal(errors.filter((e) => e.includes('ALERT')).length, 1, 'one alert, not one per refused post');
  assert.equal(apps.alerts().length, 1);
  assert.equal(apps.totals().find((x) => x.network === 'x')!.day, 28);
  // The plan's own cap message says how much is used.
  const roomy = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t), caps: { perDay: {}, perMonth: {} } });
  for (let i = 0; i < 40; i++) roomy.consume(2, 'x', 1);
  const more = [] as string[];
  try { for (let i = 0; i < 100; i++) roomy.consume(2, 'x', 1); } catch (e) { more.push((e as Error).message); }
  assert.match(more[0] ?? '', /X allowance this month: 70 of 70 used/);
});

test('the operator sees the margin level and the room per plan, and nothing of a customer', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t) });
  const cust = await h.signUp('a@example.com');
  assert.equal((await h.req('/cp/admin/api/plans', { jar: cust })).status, 401);
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: true } });
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  const op = h.jar();
  assert.equal((await h.req('/cp/admin/api/redeem', { method: 'POST', jar: op, body: { token: h.mail.tokenFor('op@example.com') } })).status, 200);
  await h.passkey(op);
  const view = await (await h.req('/cp/admin/api/plans', { jar: op })).json() as { level: number; plans: Array<{ key: string; problems: string[]; assessments: Array<{ channel: string; headroomCents: number }> }>; shared: unknown };
  assert.equal(view.level, 0.3);
  assert.deepEqual(view.plans.map((p) => p.key), ['starter', 'pooled-social']);
  for (const p of view.plans) { assert.deepEqual(p.problems, []); assert.equal(p.assessments.length, 6); assert.ok(p.assessments.every((a) => a.headroomCents >= 0)); }
  assert.ok(!JSON.stringify(view).includes('a@example.com'));
});

test('an own-keys workspace is given no shared apps, sees its own forms, and can still save its own developer app', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SHARED_DIR: appsDir(t), SHOUTFETTI_CP_OWN_KEYS: '1', SHOUTFETTI_CP_DEFAULT_PLAN: 'own-keys' });
  const jar = await h.signUp('a@example.com');
  assert.deepEqual(h.shared.publicIdsFor(h.meter.planOf(1)), {}, 'no allowance, so no shared app');
  assert.deepEqual(Object.keys(h.shared.publicIdsFor({ quota: { 'pooledPosts:x': 1 } })), ['x']);
  const status = ((await (await h.req('/api/social', { jar })).json()) as { x: { appSaved: boolean; shared: boolean } }).x;
  assert.deepEqual([status.appSaved, status.shared], [false, false]);
  const save = await h.req('/api/social/x/app', { method: 'PUT', jar, body: { clientId: 'own-client-id-1', clientSecret: 'own-client-secret-1' } });
  assert.equal(save.status, 200, await save.clone().text());
  const after = ((await (await h.req('/api/social', { jar })).json()) as { x: { appSaved: boolean; shared: boolean } }).x;
  assert.deepEqual([after.appSaved, after.shared], [true, false]);
  const { SharedApps } = await import('../src/server/managed/controlplane/shared-apps.ts');
  const apps = new SharedApps({ db: h.db, meter: h.meter, dir: appsDir(t) });
  assert.throws(() => apps.consume(1, 'x', 1), /does not include posting to X through the service/);
});
