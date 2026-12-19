// Hosted edition: scheduled posts go out while the workspace is locked. A workspace seals one post at a time for the send worker, the
// worker publishes with the same publishers a workspace uses, and what happened comes back sealed to the workspace alone.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_X, startFakeX } from '../scripts/fake-x.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { createSendKey, readSendPrivateKey, SendWorker } from '../src/server/managed/sendqueue.ts';
import { postRunner } from '../src/server/managed/sendrun.ts';
import { QueueSync } from '../src/server/managed/sendsync.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cancelPost, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, read, setSocialLive } from '../src/server/social/settings.ts';
import { finishXLogin, saveXApp, startXLogin } from '../src/server/social/x-accounts.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext) {
  const x = await startFakeX();
  const root = mkdtempSync(join(tmpdir(), 'sf-ls-'));
  const dir = join(root, 'workspaces', '7');
  const env = { SHOUTFETTI_DATA: dir, SHOUTFETTI_X_API: x.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' };
  const config = loadConfig(env);
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  const login = async (code = 'good-code') => {
    const url = new URL(startXLogin(db, config, clock()));
    x.state.codes.set(code, url.searchParams.get('code_challenge')!);
    return finishXLogin(db, box, config, code, url.searchParams.get('state')!, clock(), 't');
  };
  saveXApp(db, box, { clientId: FAKE_X.clientId, clientSecret: FAKE_X.clientSecret }, 't');
  await login();
  setSocialLive(db, true, 't');
  const keyFile = join(root, 'send.key');
  const sendKey = Buffer.from(createSendKey(keyFile), 'base64');
  const privateKey = readSendPrivateKey(keyFile);
  const queueDir = join(root, 'sendqueue', '7');
  const sync = new QueueSync({ db, box, config, clock, dir: queueDir, root, sendKey, workspace: 7, shared: null });
  // The workspace's own publisher, as it runs with a send queue: it must never publish.
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {}, sendsElsewhere: true });
  const worker = new SendWorker(root, privateKey, postRunner({ privateKey, env, clock, sleep: async () => {} }), { clock, expire: false });
  t.after(async () => { db.close(); await x.close(); rmSync(root, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'x')!;
  const draft = (more: Partial<SocialDraft> = {}): SocialDraft => cleanDraft({
    content: 'Fresh bread today!', media: [], destinations: [{ accountId: account.id }], scheduledAt: clock() + 2 * HOUR, ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  /** Everything in the queue folder as one text, to look for words that must not be there. */
  const onDisk = () => {
    const out: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : out.push(readFileSync(join(d, e.name)).toString('latin1')); };
    if (existsSync(queueDir)) walk(queueDir);
    return out.join('\n');
  };
  const envelopes = () => (existsSync(queueDir) ? readdirSync(queueDir).filter((n) => n.endsWith('.env')) : []);
  return { x, db, dir, root, config, box, clock, sync, publisher, worker, account, draft, schedule, login, onDisk, envelopes, queueDir, set: (to: number) => { time = to; }, add: (ms: number) => { time += ms; } };
}

test('a scheduled post goes out at its time while the workspace is locked, and the workspace learns of it at the next unlock', async (t) => {
  const w = await world(t);
  const [row] = w.schedule(w.draft({ content: 'Secret launch words' }));
  await w.sync.sync();
  assert.equal(w.envelopes().length, 1, 'one envelope for the one post');
  assert.ok(!w.onDisk().includes('Secret launch'), 'the words are nowhere in the queue in the clear');
  assert.ok(!/access-|refresh-/.test(w.onDisk()), 'nor is any sign-in');

  // From here the workspace is "locked": only the worker runs.
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 0, 'nothing goes out before its time');
  w.set(NOON + 2 * HOUR + 1000);
  await w.worker.tick();
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 1, 'published at its time with nobody signed in');
  assert.equal(w.x.state.tweets[0]!.text, 'Secret launch words');
  assert.equal(w.envelopes().length, 0, 'the envelope is gone once the post is out');
  assert.ok(!w.onDisk().includes('Secret launch'), 'the answer is sealed too');
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 1, 'and it is never sent twice');

  // Unlock: the workspace reads what happened.
  assert.notEqual(getPost(w.db, row!.postId!).state, 'published');
  w.sync.importAnswers();
  const post = getPost(w.db, row!.postId!);
  assert.equal(post.state, 'published');
  assert.ok(post.results.some((r) => r.url), 'with the link to the post');
  await w.sync.sync();
  assert.equal(w.envelopes().length, 0, 'a finished post is not sealed again');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM send_sealed').get()!.n, 0);
});

test('with a send queue the workspace itself never publishes, so a post cannot go out twice', async (t) => {
  const w = await world(t);
  w.schedule(w.draft());
  await w.sync.sync();
  await w.worker.tick();
  w.set(NOON + 2 * HOUR + 1000);
  for (let i = 0; i < 5; i++) { w.add(1000); await w.publisher.tick(); }
  assert.equal(w.x.state.tweets.length, 0, 'the unlocked workspace leaves it to the worker');
  await w.worker.tick();
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 1);
});

test('a picture travels encrypted and is posted with the words', async (t) => {
  const w = await world(t);
  const jpeg = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#4488cc' } }).jpeg().toBuffer();
  const media = await addSocialMedia(w.db, w.dir, 'bread.jpg', Readable.from([jpeg]), 't');
  w.schedule(w.draft({ media: [media.id] }));
  await w.sync.sync();
  const blobs = readdirSync(join(w.queueDir, 'media'));
  assert.equal(blobs.length, 1);
  assert.ok(!readFileSync(join(w.queueDir, 'media', blobs[0]!)).includes(jpeg.subarray(0, 64)), 'the file in the queue is not the picture in the clear');
  await w.worker.tick();
  w.set(NOON + 2 * HOUR + 1000);
  for (let i = 0; i < 4; i++) { w.add(2000); await w.worker.tick(); }
  assert.equal(w.x.state.tweets.length, 1);
  assert.equal(w.x.state.tweets[0]!.media.length, 1, 'the picture went with it');
  w.sync.importAnswers();
  await w.sync.sync();
  assert.equal(readdirSync(join(w.queueDir, 'media')).length, 0, 'the encrypted copy is removed when no waiting post uses it');
});

test('a cancelled post is taken back and never sent; switching posting off takes everything back', async (t) => {
  const w = await world(t);
  const [a, b] = w.schedule(w.draft({ content: 'First' }), w.draft({ content: 'Second', scheduledAt: NOON + 3 * HOUR }));
  await w.sync.sync();
  assert.equal(w.envelopes().length, 2);
  w.sync.takeBack(a!.postId!);
  await cancelPost(w.db, a!.postId!, null, 't', { box: w.box, config: w.config });
  await w.sync.sync();
  assert.equal(w.envelopes().length, 1, 'only the other post is still sealed');
  await w.sync.takeBackAll();
  setSocialLive(w.db, false, 't');
  await w.sync.sync();
  assert.equal(w.envelopes().length, 0, 'posting off: nothing is left for the worker');
  w.set(NOON + 4 * HOUR);
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 0);
  assert.ok(b);
});

test('a post the worker is sending at this moment cannot be changed underneath it', async (t) => {
  const w = await world(t);
  const [row] = w.schedule(w.draft());
  await w.sync.sync();
  const id = w.envelopes()[0]!.slice(0, -4);
  assert.ok(w.sync.queue.claim(id), 'the worker claims it');
  assert.throws(() => w.sync.takeBack(row!.postId!), /being sent right now/);
  assert.equal(w.envelopes().length, 1, 'and nothing was changed');
  w.sync.queue.release(id);
  w.sync.takeBack(row!.postId!);
  assert.equal(w.envelopes().length, 0);
});

test('a changed post is sealed again, and only the new version goes out', async (t) => {
  const w = await world(t);
  const [row] = w.schedule(w.draft({ content: 'Old words' }));
  await w.sync.sync();
  const before = w.envelopes()[0];
  w.sync.takeBack(row!.postId!);
  w.db.prepare('UPDATE social_posts SET content = ? WHERE id = ?').run('New words', row!.postId!);
  await w.sync.sync();
  assert.equal(w.envelopes().length, 1);
  assert.notEqual(w.envelopes()[0], before);
  await w.worker.tick();
  w.set(NOON + 2 * HOUR + 1000);
  await w.worker.tick();
  await w.worker.tick();
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['New words']);
});

test('a sign-in renewed while locked keeps working for later posts, and the workspace gets the newest one', async (t) => {
  const w = await world(t);
  // Two posts sealed with the same sign-in, due after it has run out (X sign-ins last two hours and each renewal ends the one before).
  const [a, b] = w.schedule(w.draft({ content: 'One', scheduledAt: NOON + 3 * HOUR }), w.draft({ content: 'Two', scheduledAt: NOON + 6 * HOUR }));
  await w.sync.sync();
  await w.worker.tick();
  w.set(NOON + 3 * HOUR + 1000);
  await w.worker.tick();
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 1);
  assert.equal(w.x.state.refreshes, 1, 'renewed by the worker');
  w.set(NOON + 6 * HOUR + 1000);
  await w.worker.tick();
  await w.worker.tick();
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['One', 'Two'], 'the second envelope held the ended sign-in, and still went out');
  assert.equal(w.x.state.refreshes, 2);
  assert.ok(!/access-|refresh-/.test(w.onDisk()), 'what the worker remembers is sealed');

  // Unlock. Whatever order the answers are read in, the workspace ends with the newest sign-in and can use it.
  w.sync.importAnswers();
  assert.equal(getPost(w.db, a!.postId!).state, 'published');
  assert.equal(getPost(w.db, b!.postId!).state, 'published');
  assert.equal(read(w.db, 'xProblem', ''), '');
  const own = new Publisher({ db: w.db, config: w.config, box: w.box, clock: w.clock, sleep: async () => {} });
  w.schedule(w.draft({ content: 'Three', scheduledAt: NOON + 9 * HOUR }));
  await own.tick();
  w.set(NOON + 9 * HOUR + 1000);
  for (let i = 0; i < 4; i++) { w.add(1000); await own.tick(); }
  assert.equal(read(w.db, 'xProblem', ''), '');
  assert.deepEqual(w.x.state.tweets.map((p) => p.text), ['One', 'Two', 'Three'], 'the renewed sign-in the workspace was given is the live one');
});

test('a post whose time went by while the worker was stopped is not posted late, and the workspace is told', async (t) => {
  const w = await world(t);
  const [row] = w.schedule(w.draft());
  await w.sync.sync();
  await w.worker.tick(); // accepted
  w.set(NOON + 4 * HOUR);
  await w.worker.tick();
  assert.equal(w.x.state.tweets.length, 0);
  w.sync.importAnswers();
  const post = getPost(w.db, row!.postId!);
  assert.equal(post.state, 'failed');
  assert.match(JSON.stringify(post.results), /Its time passed/);
});

test('a real workspace process starts with the send queue switched on, and holds only the public half of the key', async (t) => {
  const { harness } = await import('./managed-cp-harness.ts');
  const keys = mkdtempSync(join(tmpdir(), 'sf-lk-'));
  t.after(() => rmSync(keys, { recursive: true, force: true }));
  const publicKey = createSendKey(join(keys, 'send.key'));
  const h = await harness(t, { SHOUTFETTI_SEND_PUBLIC_KEY: publicKey });
  const jar = await h.signUp('a@example.com');
  const answer = await h.req('/api/social', { jar });
  assert.equal(answer.status, 200, await answer.clone().text());
  const changed = await h.req('/api/social/live', { method: 'POST', jar, body: { on: false } });
  assert.notEqual(changed.status, 500, 'a change goes through the take-back guard without error');
  assert.ok(h.pool.peek(1), 'the workspace process is running');
});
