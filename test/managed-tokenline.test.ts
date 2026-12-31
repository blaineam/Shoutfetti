// Hosted: the owner's access token hands in a release campaign while the workspace is locked, and it goes out with nobody typing anything.
// The workspace is never opened, nothing of the campaign is readable on disk, and the owner's own word (posting off, an account gone) wins.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_X, startFakeX } from '../scripts/fake-x.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { askLine, type LineAnswer, mark } from '../src/server/managed/linedoor.ts';
import { TokenLine } from '../src/server/managed/sendline.ts';
import { createSendKey, readSendPrivateKey, seal, SendWorker } from '../src/server/managed/sendqueue.ts';
import { postRunner } from '../src/server/managed/sendrun.ts';
import { QueueSync } from '../src/server/managed/sendsync.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { accounts, setSocialLive, write } from '../src/server/social/settings.ts';
import { finishXLogin, saveXApp, startXLogin } from '../src/server/social/x-accounts.ts';
import { harness } from './managed-cp-harness.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Noon in Los Angeles, and nine in the morning there on the two days after. */
const NOON = Date.parse('2027-01-11T20:00:00Z');
const NINE = Date.parse('2027-01-12T17:00:00Z');
const NINE_LATER = NINE + 24 * HOUR;
const ALL = ['read', 'edit', 'send'];

async function world(t: TestContext, standing = false) {
  const x = await startFakeX();
  const root = mkdtempSync(join(tmpdir(), 'sf-line-'));
  const env = { SHOUTFETTI_DATA: join(root, 'workspaces', '7'), SHOUTFETTI_X_API: x.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' };
  const config = loadConfig(env);
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  saveXApp(db, box, { clientId: FAKE_X.clientId, clientSecret: FAKE_X.clientSecret }, 't');
  const url = new URL(startXLogin(db, config, clock()));
  x.state.codes.set('good-code', url.searchParams.get('code_challenge')!);
  await finishXLogin(db, box, config, 'good-code', url.searchParams.get('state')!, clock(), 't');
  setSocialLive(db, true, 't');
  const keyFile = join(root, 'send.key');
  const sendKey = Buffer.from(createSendKey(keyFile), 'base64');
  const privateKey = readSendPrivateKey(keyFile);
  const workerKey = randomBytes(32);
  const home = join(root, 'sendqueue', '7');
  /** The workspace while it is open. A test that does not sync it is a test with the workspace locked. */
  const sync = new QueueSync({ db, box, config, clock, dir: home, root, sendKey, workspace: 7, shared: null, standing });
  const store = { out: false, asked: 0 };
  const line = new TokenLine({
    root, privateKey, workerKey, env, clock,
    fetcher: async () => { store.asked++; return Response.json(store.out ? [{ tag_name: 'v1.2.0', draft: false, prerelease: false, assets: [] }] : []); },
  });
  const worker = new SendWorker(root, privateKey, postRunner({ privateKey, env, clock, sleep: async () => {} }), { clock, expire: false });
  t.after(async () => { db.close(); await x.close(); rmSync(root, { recursive: true, force: true }); });
  const call = async (method: string, path: string, json: unknown = null, o: { scopes?: string[]; upload?: Buffer } = {}): Promise<LineAnswer & { body: any }> => {
    let done = false;
    const asked = askLine({ home, ws: 7, sendKey, workerKey, waitMs: 20_000 }, { method, path, name: 'clip.jpg', actor: 'token', scopes: o.scopes ?? ALL, json }, o.upload ? Readable.from([o.upload]) : null).finally(() => { done = true; });
    while (!done) { await line.answer(); await new Promise((r) => setTimeout(r, 10)); }
    return asked;
  };
  const schedule = (content: string, scheduledAt: number) => {
    const draft = cleanDraft({ content, media: [], destinations: [{ accountId: accounts(db).find((a) => a.platform === 'x')!.id }], scheduledAt });
    return applyPosts(db, planPosts(db, [{ row: 1, draft }], 't', clock()).planId, 't', clock());
  };
  const files = (dir = join(root, 'sendqueue')): Buffer[] => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));
  /** Both processes, for a while. */
  const run = async (times = 4) => { for (let i = 0; i < times; i++) { await line.tick(); await worker.tick(); time += 1000; } };
  const campaign = (media: number[] = [], account: Record<string, unknown> = { account: 'all' }) => ({
    app: 'Demo', version: '1.2.0', gates: { github: { store: 'github', id: 'me/demo' } }, hours: [9], timeZone: 'America/Los_Angeles', gapHours: 24,
    posts: [{ key: 'news', name: 'News', platforms: ['github'], afterDays: 0, parts: [{ network: 'x', text: 'Demo is out, quietly secret', media, ...account }] }],
  });
  return { x, root, home, db, sync, line, worker, store, call, schedule, files, run, campaign, sendKey, workerKey, clock, set: (to: number) => { time = to; } };
}

test('a campaign handed in with the token goes out by itself while the workspace stays locked', async (t) => {
  const w = await world(t);
  // The owner scheduled something of their own for the next morning, and the workspace has been locked since.
  const [own] = w.schedule('My own post', NINE + HOUR);
  await w.sync.sync();

  const picture = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#4488cc' } }).jpeg().toBuffer();
  const saved = await w.call('POST', '/api/social/media', null, { upload: picture });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const made = await w.call('POST', '/api/social/releases', w.campaign([saved.body.id]));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.problems, []);
  assert.equal(made.body.state, 'waiting', 'it still takes a yes');
  const yes = await w.call('POST', `/api/social/releases/${made.body.id}/approve`, { digest: made.body.digest });
  assert.equal(yes.body.state, 'approved');

  await w.run();
  assert.equal((await w.call('GET', '/api/social/posts')).body.length, 0, 'the store does not have it yet');
  w.store.out = true;
  w.set(NOON + 40 * MINUTE);
  await w.run();
  const [post] = (await w.call('GET', '/api/social/posts')).body;
  assert.equal(post.scheduledAt, NINE_LATER, 'clear of the owner’s own post the morning before');
  for (const file of w.files()) {
    assert.ok(!file.includes('quietly secret'), 'the words are nowhere in the clear');
    assert.ok(!file.includes(picture.subarray(0, 64)), 'nor is the picture');
  }

  w.set(NINE + HOUR + 1000);
  await w.run();
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['My own post'], 'the owner’s post is not disturbed');
  assert.equal(w.x.state.refreshes, 1, 'and the worker renewed the sign-in for it, which ends the older one');
  w.set(NINE_LATER + 1000);
  await w.run();
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['My own post', 'Demo is out, quietly secret'], 'out, once, with the newest sign-in');
  assert.equal(w.x.state.tweets[1]!.media.length, 1);
  assert.equal((await w.call('GET', '/api/social/posts')).body[0].state, 'published');
  assert.equal((await w.call('GET', `/api/social/releases/${made.body.id}`)).body.state, 'done');

  // The workspace opens at last. It learns of its own post, and the line's part is not touched.
  await w.sync.sync();
  assert.equal(getPost(w.db, own!.postId!).state, 'published');
  assert.ok(existsSync(join(w.home, 'line', 'store.db')));
  await w.run();
  assert.equal(w.x.state.tweets.length, 2, 'nothing goes out again');
});

test('a token does what it was made for and no more, and a call nobody vouched for is dropped', async (t) => {
  const w = await world(t);
  assert.equal((await w.call('GET', '/api/social/releases')).status, 409, 'with no account sealed for the worker there is nothing to post to');
  w.schedule('Later', NINE);
  await w.sync.sync();
  const made = await w.call('POST', '/api/social/releases', w.campaign(), { scopes: ['read', 'edit'] });
  assert.equal(made.status, 201);
  assert.equal((await w.call('POST', `/api/social/releases/${made.body.id}/approve`, { digest: made.body.digest }, { scopes: ['read', 'edit'] })).status, 403, 'the yes needs a token that may post');
  assert.equal((await w.call('POST', '/api/social/releases', w.campaign(), { scopes: ['read'] })).status, 403);
  assert.equal((await w.call('GET', '/api/social/export')).status, 404, 'nothing else of a workspace is here');
  assert.equal((await w.call('DELETE', '/api/social/posts/1')).status, 404, 'and the owner’s own posts cannot be touched');
  assert.deepEqual((await w.call('GET', '/api/social/accounts')).body.map((a: { platform: string }) => a.platform), ['x']);

  // Anyone who can write to the folder can seal to the public key. Without the mark it is not listened to.
  const inbox = join(w.home, 'line', 'in');
  const forged = seal(w.sendKey, { ws: 7, dueAt: Date.now() }, { v: 1, kind: 'call', method: 'POST', path: `/api/social/releases/${made.body.id}/approve`, name: '', actor: 'token', scopes: ALL, json: { digest: made.body.digest }, file: null, replyTo: w.sendKey.toString('base64') });
  for (const said of [undefined, '', mark(randomBytes(32), forged), mark(w.workerKey, { ...forged, ws: 8 })]) {
    writeFileSync(join(inbox, `${forged.id}.call`), JSON.stringify({ ...forged, mark: said }));
    assert.equal(await w.line.answer(), 0);
  }
  assert.equal((await w.call('GET', `/api/social/releases/${made.body.id}`)).body.state, 'waiting');
});

test('a post the line has scheduled can be taken back', async (t) => {
  const w = await world(t);
  w.schedule('Later', NOON + 6 * HOUR);
  await w.sync.sync();
  const made = await w.call('POST', '/api/social/releases', w.campaign());
  await w.call('POST', `/api/social/releases/${made.body.id}/approve`, { digest: made.body.digest });
  w.store.out = true;
  await w.run();
  const [post] = (await w.call('GET', '/api/social/posts')).body;
  assert.equal(post.scheduledAt, NINE);
  assert.equal((await w.call('DELETE', `/api/social/posts/${post.id}`)).status, 200);
  for (const time of [NOON + 6 * HOUR, NINE]) { w.set(time + 1000); await w.run(); }
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['Later'], 'only the owner’s own post went out');
});

test('what the owner does in the open workspace counts for the line too: posting off, and an account that is gone', async (t) => {
  const w = await world(t, true);
  // Opened once with this version: the line knows the accounts even with no post waiting.
  await w.sync.sync();
  assert.deepEqual((await w.call('GET', '/api/social/accounts')).body.length, 1);
  assert.ok(!w.files().some((f) => f.includes(FAKE_X.clientId)), 'and they are sealed');
  const made = await w.call('POST', '/api/social/releases', w.campaign());
  await w.call('POST', `/api/social/releases/${made.body.id}/approve`, { digest: made.body.digest });
  w.store.out = true;
  await w.run();
  assert.equal((await w.call('GET', '/api/social/posts')).body.length, 1);

  setSocialLive(w.db, false, 't');
  await w.sync.sync();
  w.set(NINE + 1000);
  await w.run();
  assert.equal(w.x.state.tweets.length, 0, 'posting is off, so the line is still');

  setSocialLive(w.db, true, 't');
  write(w.db, 'xAccounts', []);
  await w.sync.sync();
  const left = await w.call('GET', '/api/social/accounts');
  assert.deepEqual(left.body, [], 'an account that was disconnected is gone from the line');
  w.set(NINE + 2000);
  await w.run();
  assert.equal(w.x.state.tweets.length, 0);
});

test('the door: only an owner on the list, only with a token, and the real send worker answers', async (t) => {
  const keys = mkdtempSync(join(tmpdir(), 'sf-line-keys-'));
  const keyFile = join(keys, 'send.key');
  const publicKey = createSendKey(keyFile);
  writeFileSync(join(keys, 'worker.key'), randomBytes(32).toString('base64'));
  const h = await harness(t, { SHOUTFETTI_SEND_PUBLIC_KEY: publicKey, SHOUTFETTI_WORKER_KEY_FILE: join(keys, 'worker.key'), SHOUTFETTI_CP_KEEP_OPEN: 'ann@example.com' });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/server/managed/sendworker-main.ts')], {
    env: { ...process.env, SHOUTFETTI_MANAGED_ROOT: h.root, SHOUTFETTI_SEND_KEY_FILE: keyFile, SHOUTFETTI_WORKER_KEY_FILE: join(keys, 'worker.key'), SHOUTFETTI_BROKER: 'http://127.0.0.1:9', SHOUTFETTI_SCRATCH: keys }, stdio: 'ignore',
  });
  t.after(async () => {
    const gone = new Promise((done) => child.once('exit', done));
    child.kill('SIGTERM');
    await gone;
    rmSync(keys, { recursive: true, force: true });
  });
  const token = async (email: string) => {
    const jar = await h.signUp(email);
    const made = (await (await h.req('/cp/api/tokens', { method: 'POST', jar, body: { name: 'Pipeline' } })).json()) as { token: string };
    return { jar, bearer: { authorization: `Bearer ${made.token}` } };
  };
  const ann = await token('ann@example.com');
  const bob = await token('bob@example.com');
  const path = '/cp/line/api/social/releases';
  assert.equal((await h.req(path)).status, 401);
  assert.equal((await h.req(path, { jar: ann.jar })).status, 401, 'a signed-in browser is not a token');
  assert.equal((await h.req(path, { headers: bob.bearer })).status, 403, 'the terms promise everyone else that nothing works behind their lock');
  assert.equal((await h.req(path, { host: 'evil.example.net', headers: ann.bearer })).status, 421);
  // Through the control plane, the folder, and the real worker's own process, and back. There is no account yet, which only the worker can know.
  const answer = await h.req(path, { headers: ann.bearer });
  assert.equal(answer.status, 409, await answer.text());
});
