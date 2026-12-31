// Hosted: "keeps working while locked". The owner lets the service open their workspace for work that runs by itself, so posts and release
// campaigns need nobody after a restart, an update or a quiet hour. A person still gives the passphrase, and nobody else gets anything new.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE_X, startFakeX } from '../scripts/fake-x.ts';
import { loadConfig } from '../src/server/config.ts';
import { MIGRATIONS_COUNT, openDb } from '../src/server/db.ts';
import { createSendKey, readSendPrivateKey, SendWorker } from '../src/server/managed/sendqueue.ts';
import { postRunner } from '../src/server/managed/sendrun.ts';
import { QueueSync } from '../src/server/managed/sendsync.ts';
import { Runtime } from '../src/server/runtime.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { applyPosts, cleanDraft, getPost, listPosts, planPosts } from '../src/server/social/posts.ts';
import { approveRelease, getRelease, saveRelease } from '../src/server/social/releases.ts';
import { accounts, setSocialLive } from '../src/server/social/settings.ts';
import { finishXLogin, saveXApp, startXLogin } from '../src/server/social/x-accounts.ts';
import { Vault } from '../src/server/vault/vault.ts';
import { harness, PASSPHRASE } from './managed-cp-harness.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Noon in Los Angeles. The next 9 in the morning there is 21 hours away. */
const NOON = Date.parse('2027-01-11T20:00:00Z');
const NINE = Date.parse('2027-01-12T17:00:00Z');
const KDF = { alg: 'argon2id' as const, m: 1024, t: 1, p: 1 };
const everything = (root: string): Buffer[] => readdirSync(root, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));

/** One hosted workspace with an X account, and the send worker beside it, on a clock of its own. */
async function world(t: TestContext) {
  const x = await startFakeX();
  const root = mkdtempSync(join(tmpdir(), 'sf-keep-'));
  const dir = join(root, 'workspaces', '7');
  const env = { SHOUTFETTI_DATA: dir, SHOUTFETTI_X_API: x.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' };
  let time = NOON;
  const clock = () => time;
  const keyFile = join(root, 'send.key');
  const sendKey = Buffer.from(createSendKey(keyFile), 'base64');
  const privateKey = readSendPrivateKey(keyFile);
  const queueDir = join(root, 'sendqueue', '7');
  const open: Runtime[] = [];
  /** The workspace's process, as the control plane starts it. */
  const start = async (serviceKey: Buffer | null) => {
    const rt = new Runtime({
      env, vault: new Vault(dir, { kdf: KDF, clock }), timers: false, clock, log: () => undefined,
      managed: { name: 'Shop', serviceKey, screenMinutes: 20, sendQueue: { dir: queueDir, root, sendKey, workspace: 7, shared: null } },
    });
    open.push(rt);
    await rt.start();
    return rt;
  };
  const worker = new SendWorker(root, privateKey, postRunner({ privateKey, env, clock, sleep: async () => {} }), { clock, expire: false });
  /** A pretend GitHub, which has the version or not. Everything else goes where it was going. */
  const store = { out: false };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.github.com/')) return real(input, init);
    return Response.json(store.out ? [{ tag_name: 'v1.2.0', draft: false, prerelease: false, assets: [{ name: 'demo-windows.zip' }] }] : []);
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = real;
    for (const rt of open) rt.close();
    await x.close();
    rmSync(root, { recursive: true, force: true });
  });
  const first = await start(null);
  await first.setup(PASSPHRASE, '', false);
  const { db, box, config } = first.services!;
  saveXApp(db, box, { clientId: FAKE_X.clientId, clientSecret: FAKE_X.clientSecret }, 't');
  const url = new URL(startXLogin(db, config, clock()));
  x.state.codes.set('good-code', url.searchParams.get('code_challenge')!);
  await finishXLogin(db, box, config, 'good-code', url.searchParams.get('state')!, clock(), 't');
  setSocialLive(db, true, 't');
  const campaign = {
    app: 'Demo', version: '1.2.0', gates: { windows: { store: 'github', id: 'me/demo', files: ['windows'] } }, hour: 9, timeZone: 'America/Los_Angeles', gapHours: 24,
    posts: [{ key: 'news', name: 'News', platforms: ['windows'], afterDays: 0, parts: [{ network: 'x', text: 'Demo 1.2.0 is out', media: [] }] }],
  };
  const person = (rt: Runtime, path: string, init: RequestInit = {}) =>
    rt.fetch(new Request(`http://localhost:8787${path}`, { ...init, headers: { host: 'localhost:8787', cookie: 'shoutfetti=whoever', origin: 'http://localhost:8787', 'content-type': 'application/json', ...(init.headers as Record<string, string>) } }));
  return { x, root, dir, env, first, start, worker, store, campaign, queueDir, person, clock, set: (to: number) => { time = to; }, add: (ms: number) => { time += ms; } };
}

test('a campaign approved once goes out by itself: restarted, quiet for hours, and never unlocked by a person again', async (t) => {
  const w = await world(t);
  const key = randomBytes(32);
  await w.first.keepOpen({ passphrase: PASSPHRASE }, key);
  const { id } = saveRelease(w.first.services!.db, w.campaign, 'ci', NOON);
  approveRelease(w.first.services!.db, id, getRelease(w.first.services!.db, id, NOON).digest, 't', NOON);

  // An update: the process goes and a new one is started. Nobody types anything.
  w.first.close();
  let rt = await w.start(key);
  assert.equal(rt.state, 'unlocked', 'open for its work');
  assert.equal(rt.screenState, 'locked', 'and locked for people');
  await rt.services!.publisher.tick();
  assert.equal(listPosts(rt.services!.db).length, 0, 'the store does not have it yet');

  // Hours go by with nobody there. The version reaches the store.
  w.add(3 * HOUR);
  await rt.watch();
  assert.equal(rt.state, 'unlocked', 'being quiet does not lock the data');
  w.store.out = true;
  await rt.services!.publisher.tick();
  const [post] = listPosts(rt.services!.db);
  assert.equal(post!.scheduledAt, NINE);
  await rt.services!.queue!.sync();
  assert.equal(readdirSync(w.queueDir).filter((n) => n.endsWith('.env')).length, 1, 'handed to the send worker');

  // Another restart, with the post waiting. Then its time comes.
  rt.close();
  rt = await w.start(key);
  await rt.services!.queue!.sync();
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 0, 'nothing goes out early');
  w.set(NINE + 1000);
  for (let i = 0; i < 4; i++) { await w.worker.tick(); await rt.services!.publisher.tick(); await rt.services!.queue!.sync(); w.add(1000); }
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['Demo 1.2.0 is out'], 'out once');
  assert.equal(getPost(rt.services!.db, post!.id).state, 'published');
  assert.equal(getRelease(rt.services!.db, id, w.clock()).state, 'done');
  assert.equal(rt.screenState, 'locked', 'and no person opened anything');
});

test('without that choice, the same restart leaves the campaign waiting', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.first.services!.db, w.campaign, 'ci', NOON);
  approveRelease(w.first.services!.db, id, getRelease(w.first.services!.db, id, NOON).digest, 't', NOON);
  w.first.close();
  for (const key of [null, randomBytes(32)]) {
    const rt = await w.start(key);
    assert.equal(rt.state, 'locked', 'a key it was never given opens nothing');
    assert.equal(rt.services, null);
    rt.close();
  }
});

test('behind locked screens a person sees and changes nothing until the passphrase, and the screens lock again by themselves', async (t) => {
  const w = await world(t);
  const key = randomBytes(32);
  await assert.rejects(w.first.keepOpen({ passphrase: 'not the right words at all' }, key), /not the right passphrase/);
  await w.first.keepOpen({ passphrase: PASSPHRASE }, key);
  w.first.close();
  const rt = await w.start(key);

  assert.equal((await w.person(rt, '/api/contacts')).status, 423);
  assert.equal((await w.person(rt, '/api/social/posts', { method: 'POST', body: '{}' })).status, 423);
  assert.equal((await w.person(rt, '/api/security')).status, 423);
  const page = await (await w.person(rt, '/', { headers: { accept: 'text/html' } })).text();
  assert.match(page, /data-state="locked"/);
  assert.match(page, /go on without you/);
  assert.equal(((await (await w.person(rt, '/api/vault/status')).json()) as { state: string }).state, 'locked');

  const unlock = (passphrase: string) => w.person(rt, '/api/vault/unlock', { method: 'POST', body: JSON.stringify({ passphrase }) });
  assert.equal((await unlock('not the right words at all')).status, 403);
  assert.equal(rt.screenState, 'locked');
  assert.equal((await unlock(PASSPHRASE)).status, 200);
  assert.equal(rt.screenState, 'unlocked');
  assert.equal((await w.person(rt, '/api/contacts')).status, 401, 'past the lock, the app asks who this is as it always did');

  // Away for longer than the service allows, and the lock button.
  w.add(21 * MINUTE);
  await rt.watch();
  assert.equal(rt.screenState, 'locked');
  assert.equal(rt.state, 'unlocked');
  await unlock(PASSPHRASE);
  await rt.lock();
  assert.equal(rt.screenState, 'locked');
  assert.equal(rt.state, 'unlocked', 'the lock button locks the screens, and the work goes on');

  // Taken back while nobody is there: everything locks, and the key opens nothing any more.
  await rt.stopKeepingOpen();
  assert.equal(rt.state, 'locked');
  rt.close();
  assert.equal((await w.start(key)).state, 'locked');
});

test('an existing hosted workspace is brought up to date with its waiting posts as they were, and each goes out once', async (t) => {
  const w = await world(t);
  w.first.close();
  // As the live service has it: a database from before release campaigns, with posts already sealed for the worker.
  const old = openDb(':memory:', MIGRATIONS_COUNT - 1);
  old.close();
  const dir = mkdtempSync(join(tmpdir(), 'sf-old-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'root');
  const queueDir = join(root, 'sendqueue', '3');
  const config = loadConfig({ ...w.env, SHOUTFETTI_DATA: join(dir, 'data') });
  const box = new SecretBox(randomBytes(32));
  const keyFile = join(dir, 'send.key');
  const sendKey = Buffer.from(createSendKey(keyFile), 'base64');
  const privateKey = readSendPrivateKey(keyFile);
  const queue = (db: ReturnType<typeof openDb>) => new QueueSync({ db, box, config, clock: w.clock, dir: queueDir, root, sendKey, workspace: 3, shared: null });
  let db = openDb(join(dir, 'data'), MIGRATIONS_COUNT - 1);
  assert.equal(Number(db.prepare('PRAGMA user_version').get()!.user_version), 14);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'send_sealed'").get());
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'social_releases'").get(), undefined);
  saveXApp(db, box, { clientId: FAKE_X.clientId, clientSecret: FAKE_X.clientSecret }, 't');
  const url = new URL(startXLogin(db, config, w.clock()));
  w.x.state.codes.set('second-code', url.searchParams.get('code_challenge')!);
  await finishXLogin(db, box, config, 'second-code', url.searchParams.get('state')!, w.clock(), 't');
  setSocialLive(db, true, 't');
  const account = accounts(db).find((a) => a.platform === 'x')!;
  const drafts = ['One', 'Two', 'Three'].map((content, i) => cleanDraft({ content, media: [], destinations: [{ accountId: account.id }], scheduledAt: NOON + (i + 2) * HOUR }));
  applyPosts(db, planPosts(db, drafts.map((draft, i) => ({ row: i + 1, draft })), 't', NOON).planId, 't', NOON);
  await queue(db).sync();
  const envelopes = () => readdirSync(queueDir).filter((n) => n.endsWith('.env')).sort().map((n) => [n, readFileSync(join(queueDir, n), 'utf8')]);
  const before = envelopes();
  assert.equal(before.length, 3);
  db.close();

  // The update: the same posts wait, sealed as they were.
  db = openDb(join(dir, 'data'));
  assert.equal(Number(db.prepare('PRAGMA user_version').get()!.user_version), 15);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'social_releases'").get(), 'release campaigns have their table');
  await queue(db).sync();
  assert.deepEqual(envelopes(), before, 'not one envelope was touched');
  db.close();

  // The first goes out while there is no workspace at all.
  const worker = new SendWorker(root, privateKey, postRunner({ privateKey, env: w.env, clock: w.clock, sleep: async () => {} }), { clock: w.clock, expire: false });
  await worker.tick();
  w.set(NOON + 2 * HOUR + 1000);
  for (let i = 0; i < 3; i++) { await worker.tick(); w.add(1000); }
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['One']);
  assert.equal(envelopes().length, 2);

  db = openDb(join(dir, 'data'));
  await queue(db).sync();
  assert.equal(envelopes().length, 2, 'and two still wait');
  assert.deepEqual(listPosts(db).map((p) => p.state).sort(), ['published', 'scheduled', 'scheduled']);
  for (const at of [3, 4]) {
    w.set(NOON + at * HOUR + 1000);
    for (let i = 0; i < 3; i++) { await worker.tick(); await queue(db).sync(); w.add(1000); }
  }
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['One', 'Two', 'Three'], 'every post once');
  db.close();
});

test('the service: on takes the passphrase, survives restarts and quiet hours, and off destroys the key', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('op@example.com');
  await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Al', email: 'al@example.com' } });
  const page = async () => (await h.req('/cp/account', { jar, headers: { accept: 'text/html' } })).text();
  assert.match(await page(), /a key that opens your workspace/, 'the page says what it costs before it is on');

  assert.equal((await h.req('/cp/api/keep-open', { method: 'POST', jar, body: { passphrase: 'not the right words at all' } })).status, 403);
  assert.equal(h.cp.serviceKeyOf(1), null);
  const made = async (can: string, passphrase = PASSPHRASE) => h.req('/cp/api/tokens', { method: 'POST', jar, body: { name: can, can, passphrase } });
  assert.equal((await made('read edit', 'not the right words at all')).status, 403, 'a token that works behind locked screens takes the passphrase too');
  assert.equal((await made('everything')).status, 400);
  const token = async (can: string) => ((await (await made(can)).json()) as { token: string }).token;
  const [editor, device] = [await token('read edit'), await token('all')];
  const as = (bearer: string, path: string, method = 'GET', body?: unknown) =>
    h.web.fetch(new Request(`http://cp.localhost:8800${path}`, { method, headers: { host: 'cp.localhost:8800', accept: 'application/json', authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));

  // Before it is on, a restart locks everything, as ever.
  await h.pool.stop(1);
  assert.equal((await as(editor, '/api/contacts')).status, 423);
  await h.unlock(jar);
  assert.equal((await h.req('/cp/api/keep-open', { method: 'POST', jar, body: { passphrase: PASSPHRASE } })).status, 200);
  const key = h.cp.serviceKeyOf(1)!;
  assert.ok(key);
  for (const file of everything(h.root)) assert.ok(!file.includes(Buffer.from(key)) && !file.includes(Buffer.from(key, 'base64')), 'the key is in no file in the clear');

  // A restart of the whole service: the workspace is started without anyone asking for it.
  await h.pool.stop(1);
  await h.cp.runKept();
  assert.ok(h.pool.isRunning(1));
  h.advance(3 * HOUR);
  await h.pool.sweep();
  assert.ok(h.pool.isRunning(1), 'a quiet workspace that keeps working is not stopped');

  // People and their own devices meet the lock. The token made for work does its work, and only that.
  assert.equal((await h.req('/api/contacts', { jar })).status, 423);
  assert.equal((await as(device, '/api/contacts')).status, 423);
  assert.deepEqual(((await (await as(editor, '/api/contacts')).json()) as Array<{ firstName: string }>).map((c) => c.firstName), ['Al']);
  assert.equal((await as(editor, '/api/contacts', 'POST', { firstName: 'Bo', email: 'bo@example.com' })).status, 201, 'and it can write, with no web page behind it');
  assert.equal((await as(editor, '/api/social/releases/1/approve', 'POST', { digest: 'x' })).status, 403, 'a yes is not among its permissions');
  assert.equal((await as(editor, '/api/security')).status, 403);
  for (const [method, path] of [['GET', '/api/vault/status'], ['POST', '/api/vault/unlock'], ['GET', '/_sf/vault/check'], ['GET', '/cp/account'], ['GET', '/cp/api/tokens'], ['POST', '/cp/api/tokens'], ['POST', '/cp/api/tokens/change'], ['POST', '/cp/api/keep-open'], ['POST', '/cp/api/keep-open/stop'], ['POST', '/cp/api/workspace/delete']] as const) {
    const status = (await as(editor, path, method, method === 'POST' ? { confirm: 'op@example.com', passphrase: PASSPHRASE } : undefined)).status;
    assert.ok(status === 403 || status === 404, `${method} ${path} answered ${status}`);
  }

  // The owner gives their device token the same reach, then takes it away. The token itself stays the same.
  const listed = (await (await h.req('/cp/api/tokens', { jar })).json()) as Array<{ id: number; scopes: string | null }>;
  const mine = listed.find((x) => x.scopes === null)!;
  const change = (can: string, passphrase = '') => h.req('/cp/api/tokens/change', { method: 'POST', jar, body: { id: mine.id, can, passphrase } });
  assert.equal((await change('read edit send')).status, 403);
  assert.equal((await change('read edit send', PASSPHRASE)).status, 200);
  assert.equal((await as(device, '/api/contacts')).status, 200);
  assert.equal((await change('all')).status, 200);
  assert.equal((await as(device, '/api/contacts')).status, 423);

  await h.unlock(jar);
  assert.equal((await h.req('/api/contacts', { jar })).status, 200);
  assert.equal((await as(device, '/api/contacts', 'POST', { firstName: 'Cy', email: 'cy@example.com' })).status, 201, 'a device can write too');
  const overview = (await (await h.req('/api/security', { jar })).json()) as { tokens: unknown[] };
  assert.deepEqual(overview.tokens, [], 'the stand-in inside is not offered as a token of its own');

  assert.equal((await h.req('/cp/api/keep-open/stop', { method: 'POST', jar, body: {} })).status, 200);
  assert.equal(h.cp.serviceKeyOf(1), null);
  assert.ok(!readFileSync(join(h.root, 'workspaces', '1', 'keystore.json'), 'utf8').includes('"service"'));
  await h.pool.stop(1);
  await h.cp.runKept();
  assert.ok(!h.pool.isRunning(1));
  assert.equal((await as(editor, '/api/contacts')).status, 423);
});

test('nobody else is offered it: the terms promise them no such key exists', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  assert.doesNotMatch(await (await h.req('/cp/account', { jar, headers: { accept: 'text/html' } })).text(), /keep-open/);
  assert.equal((await h.req('/cp/api/keep-open', { method: 'POST', jar, body: { passphrase: PASSPHRASE } })).status, 403);
  assert.equal(h.cp.serviceKeyOf(1), null);
  assert.ok(existsSync(join(h.root, 'workspaces', '1', 'keystore.json')));
  assert.ok(!readFileSync(join(h.root, 'workspaces', '1', 'keystore.json'), 'utf8').includes('"service"'));
});

test('a paused or deleted workspace does not keep working', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('op@example.com');
  await h.req('/cp/api/keep-open', { method: 'POST', jar, body: { passphrase: PASSPHRASE } });
  await h.cp.suspend(1, 'op@example.com', 'test');
  await h.cp.runKept();
  assert.ok(!h.pool.isRunning(1));
  h.cp.resume(1, 'op@example.com');
  await h.cp.runKept();
  assert.ok(h.pool.isRunning(1));
  await h.cp.destroy(1, 'op@example.com');
  await h.cp.runKept();
  assert.ok(!h.pool.isRunning(1));
  assert.equal(h.db.prepare('SELECT service_key FROM cp_workspaces WHERE id = 1').get()!.service_key, null);
});
