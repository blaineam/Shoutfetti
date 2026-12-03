// Posting to Haven circles through the owner's own Haven agent: connecting, timing, safe retries and what goes wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FAKE_HAVEN, startFakeHaven } from '../scripts/fake-haven.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { cleanAgentUrl } from '../src/server/social/haven.ts';
import { connectHaven, disconnectHaven, refreshHaven } from '../src/server/social/haven-accounts.ts';
import { addSocialMedia, getSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext) {
  const haven = await startFakeHaven();
  const dir = mkdtempSync(join(tmpdir(), 'sf-hv-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  await connectHaven(db, box, { url: haven.origin, token: FAKE_HAVEN.token }, 't');
  setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await haven.close(); rmSync(dir, { recursive: true, force: true }); });
  const circles = () => accounts(db).filter((a) => a.platform === 'haven');
  const draft = (more: Partial<SocialDraft> = {}, which = circles()): SocialDraft => cleanDraft({
    content: 'Fresh bread today!', media: [], scheduledAt: clock() + 2 * HOUR, destinations: which.map((a) => ({ accountId: a.id })), ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => { time += advance; await publisher.tick(); };
  const settle = async (times = 6, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  const video = () => addSocialMedia(db, dir, 'clip.mp4', Readable.from([sampleMp4({ seconds: 5, width: 1080, height: 1920 })]), 't');
  return { haven, db, dir, config, box, clock, circles, draft, schedule, tick, settle, video, set: (to: number) => { time = to; } };
}

test('connecting lists the circles as accounts, keeps the token sealed, and refuses addresses that would expose it', async (t) => {
  const w = await world(t);
  assert.deepEqual(w.circles().map((a) => a.name), ['Family', 'Shop regulars']);
  assert.ok(w.circles().every((a) => a.id > 5e12 && a.canPublish));
  assert.ok(!JSON.stringify(socialStatus(w.db, w.config)).includes(FAKE_HAVEN.token));
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM social').all()).includes(FAKE_HAVEN.token));
  const before = w.circles().map((a) => a.id);
  await refreshHaven(w.db, w.box);
  assert.deepEqual(w.circles().map((a) => a.id), before, 'a circle keeps its number');
  assert.equal(cleanAgentUrl('https://agent.example.com/'), 'https://agent.example.com');
  assert.equal(cleanAgentUrl('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  for (const bad of ['http://agent.example.com', 'ftp://x', 'nonsense', 'https://u:p@agent.example.com']) assert.throws(() => cleanAgentUrl(bad));
  await assert.rejects(connectHaven(w.db, w.box, { url: w.haven.origin, token: 'wrong-token-0123456789' }, 't'), /no longer accepts/);
  assert.equal(w.circles().length, 2, 'a failed connect changes nothing');
});

test('a text post goes to every chosen circle at its time, once each, and not before', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(3);
  assert.equal(w.haven.state.posts.length, 0);
  w.set(at + 1000);
  await w.settle(5);
  assert.deepEqual(w.haven.state.posts.map((p) => p.circle).sort(), ['c-7f3a', 'default']);
  assert.ok(w.haven.state.posts.every((p) => p.text === 'Fresh bread today!' && /^shoutfetti-\d+-\d+$/.test(p.key)));
  assert.equal(getPost(w.db, 1).state, 'published');
  await w.settle(3);
  assert.equal(w.haven.state.posts.length, 2, 'never repeated');
});

test('a lost answer is asked again with the same key and still makes only one post', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }, [w.circles()[0]!]));
  w.haven.faults.push({ on: '/posts', lose: true });
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(3, 10 * MINUTE);
  assert.equal(w.haven.state.posts.length, 1);
  assert.equal(getPost(w.db, 1).state, 'published');
  const keys = w.haven.calls.filter((c) => c.method === 'POST').map((c) => c.key);
  assert.ok(keys.length >= 2 && new Set(keys).size === 1);
});

test('a picture or video can go to only one circle, and does with its bytes', async (t) => {
  const w = await world(t);
  const clip = await w.video();
  const many = checkPost(w.draft({ media: [clip.id] }), accounts(w.db), [getSocialMedia(w.db, clip.id)], w.clock());
  assert.ok(many.problems.some((p) => /only one Haven circle/.test(p.message)));
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [clip.id], scheduledAt: at }, [w.circles()[1]!]));
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(5);
  assert.equal(w.haven.state.posts.length, 1);
  assert.ok(w.haven.state.posts[0]!.media > 1000);
});

test('a wrong token stops and asks to reconnect; a missing circle fails only that circle; an offline agent waits', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.haven.state.circles = w.haven.state.circles.filter((c) => c.id !== 'default');
  w.haven.faults.push({ on: '/posts', status: 503, error: 'offline' });
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(1);
  assert.equal(w.haven.state.posts.length, 0, 'offline: waiting');
  await w.settle(6, 10 * MINUTE);
  const results = JSON.parse(String(w.db.prepare('SELECT results FROM social_posts WHERE id = 1').get()!.results)).destinations;
  assert.deepEqual(results.map((r: any) => r.status).sort(), ['failed', 'published']);
  assert.match(results.find((r: any) => r.status === 'failed').error, /no longer there/);

  const second = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ content: 'Again', scheduledAt: second }, [w.circles()[1]!]));
  await w.settle(2);
  w.haven.state.token = 'rotated-token-0123456789';
  w.set(second + 1000);
  await w.settle(4);
  assert.ok(w.circles().every((a) => a.needsReactivation));
  assert.match(String(socialStatus(w.db, w.config).haven.problem), /Connect Haven again/);
});

test('a time missed by a long way is not posted late, and disconnecting holds waiting posts', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(2);
  w.set(at + 3 * HOUR);
  await w.settle(4);
  assert.equal(w.haven.state.posts.length, 0);
  assert.equal(getPost(w.db, 1).state, 'failed');

  w.set(NOON);
  w.schedule(w.draft({ content: 'Later', scheduledAt: NOON + 5 * HOUR }));
  await w.settle(2);
  disconnectHaven(w.db, 't');
  assert.equal(accounts(w.db).filter((a) => a.platform === 'haven').length, 0);
  assert.equal(getPost(w.db, 2).state, 'held');
});
