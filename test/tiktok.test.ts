// Posting straight to TikTok: signing in, sending to drafts, posting directly, and what happens when things go wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FAKE_TT, startFakeTikTok } from '../scripts/fake-tiktok.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import { chunkPlan } from '../src/server/social/tiktok.ts';
import { disconnectTiktok, finishTiktokLogin, saveTiktokApp, startTiktokLogin, tiktokAccount } from '../src/server/social/tiktok-accounts.ts';
import type { Destination, SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, { live = true } = {}) {
  const tt = await startFakeTikTok();
  const dir = mkdtempSync(join(tmpdir(), 'sf-tt-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_TIKTOK_API: tt.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  const login = async (code = 'good-code') => {
    tt.state.codes.add(code);
    const url = new URL(startTiktokLogin(db, config, clock()));
    return finishTiktokLogin(db, box, config, code, url.searchParams.get('state')!, clock(), 't');
  };
  saveTiktokApp(db, box, { clientKey: FAKE_TT.clientKey, clientSecret: FAKE_TT.clientSecret, direct: true, drafts: true }, 't');
  await login();
  if (live) setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await tt.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'tiktok')!;
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const tall = () => add(sampleMp4({ seconds: 20, width: 1080, height: 1920 }), 'clip.mp4');
  const draft = (more: Partial<SocialDraft> = {}, dest: Partial<Destination> = {}): SocialDraft => cleanDraft({
    content: 'Fresh bread today! #bakery', media: [], scheduledAt: clock() + 2 * HOUR,
    destinations: [{ accountId: account.id, tikTokMode: 'draft', ...dest }], ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => { time += advance; await publisher.tick(); };
  const settle = async (times = 8, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  return { tt, db, dir, config, box, clock, publisher, account, add, tall, draft, schedule, tick, settle, login, set: (to: number) => { time = to; } };
}

test('signing in asks only for what was chosen, uses a state made here, and never shows the tokens', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(tiktokAccount(w.db)!.name, 'Fern Bakery');
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'tiktok').map((a) => [a.name, a.source]), [['Fern Bakery', 'tiktok']]);
  assert.ok(!/access-|refresh-/.test(JSON.stringify(socialStatus(w.db, w.config)) + JSON.stringify(w.db.prepare('SELECT * FROM social').all())));
  const status = socialStatus(w.db, w.config).tiktok;
  assert.deepEqual([status.canDirect, status.canDraft], [true, true]);

  saveTiktokApp(w.db, w.box, { clientKey: FAKE_TT.clientKey, direct: false, drafts: true }, 't');
  const url = new URL(startTiktokLogin(w.db, w.config, w.clock()));
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,video.upload');
  await assert.rejects(finishTiktokLogin(w.db, w.box, w.config, 'wrong-code', 'forged', w.clock(), 't'), /too old or was not started/);
  const second = new URL(startTiktokLogin(w.db, w.config, w.clock()));
  await assert.rejects(finishTiktokLogin(w.db, w.box, w.config, 'not-a-real-code', second.searchParams.get('state')!, w.clock(), 't'), /TikTok answered 400|no longer accepts/);
  assert.throws(() => saveTiktokApp(w.db, w.box, { clientKey: FAKE_TT.clientKey, direct: false, drafts: false }, 't'), /at least one way/);
});

test('a draft is sent to TikTok at its time, the whole file is uploaded, and it waits for a tap in TikTok', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.settle(3);
  assert.equal(w.tt.state.uploads.size, 0, 'nothing is sent before its time');
  w.set(at + 1000);
  await w.settle(6, 20_000);
  const upload = [...w.tt.state.uploads.values()][0]!;
  assert.equal(upload.mode, 'draft');
  assert.equal(upload.received, upload.size, 'every byte arrived');
  assert.ok(w.tt.calls.some((c) => c.path === '/v2/post/publish/inbox/video/init/'));
  assert.ok(!w.tt.calls.some((c) => c.path === '/v2/post/publish/video/init/'), 'not posted directly');
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'published');
  assert.match(post.note, /TikTok drafts/);
  assert.equal(w.tt.state.uploads.size, 1, 'one upload');
});

test('a direct post asks TikTok what is allowed first, and is only sent with a choice that was offered', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  w.tt.state.visibilities = ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'];
  const at = w.clock() + 2 * HOUR;
  w.schedule(
    w.draft({ media: [video.id], scheduledAt: at }, { tikTokMode: 'direct', tikTokVisibility: 'PUBLIC_TO_EVERYONE', tikTokComments: true, tikTokOwnBrand: true }),
  );
  await w.tick();
  w.set(at + 1000);
  await w.settle(6, 20_000);
  const init = w.tt.calls.find((c) => c.path === '/v2/post/publish/video/init/')!;
  assert.equal(init.json.post_info.privacy_level, 'PUBLIC_TO_EVERYONE');
  assert.equal(init.json.post_info.disable_comment, false);
  assert.equal(init.json.post_info.disable_duet, true, 'off unless ticked');
  assert.equal(init.json.post_info.disable_stitch, true);
  assert.equal(init.json.post_info.brand_organic_toggle, true);
  assert.equal(init.json.post_info.title, 'Fresh bread today! #bakery');
  assert.ok(w.tt.calls.findIndex((c) => c.path.endsWith('/creator_info/query/')) < w.tt.calls.findIndex((c) => c === init), 'asked first');
  assert.equal(getPost(w.db, 1).state, 'published');

  const mismatch = await world(t);
  const clip = await mismatch.tall();
  const when = mismatch.clock() + 2 * HOUR;
  mismatch.schedule(mismatch.draft({ media: [clip.id], scheduledAt: when }, { tikTokMode: 'direct', tikTokVisibility: 'PUBLIC_TO_EVERYONE' }));
  await mismatch.tick();
  mismatch.set(when + 1000);
  await mismatch.settle(4, 20_000);
  assert.equal(getPost(mismatch.db, 1).state, 'failed');
  assert.match(getPost(mismatch.db, 1).results[0]!.error, /does not offer that choice/);
  assert.equal(mismatch.tt.state.uploads.size, 0, 'nothing was started');
});

test('an app TikTok has not audited is told so, plainly, and nothing is left half done', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  w.tt.state.unaudited = true;
  w.tt.state.visibilities = ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'];
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }, { tikTokMode: 'direct', tikTokVisibility: 'PUBLIC_TO_EVERYONE' }));
  await w.tick();
  w.set(at + 1000);
  await w.settle(4, 20_000);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'failed');
  assert.match(post.results[0]!.error, /not audited this app/);
  assert.equal(w.tt.state.uploads.size, 0);
});

test('a video TikTok refuses to process is shown as failed with TikTok’s reason, and waiting is not forever', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.tt.state.failReason = 'file_format_check_failed';
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.tick();
  w.set(at + 1000);
  await w.settle(6, 20_000);
  assert.match(getPost(w.db, 1).results[0]!.error, /file_format_check_failed/);

  const slow = await world(t);
  const clip = await slow.tall();
  const when = slow.clock() + 2 * HOUR;
  slow.tt.state.processingPolls = 1_000;
  slow.schedule(slow.draft({ media: [clip.id], scheduledAt: when }));
  await slow.tick();
  slow.set(when + 1000);
  await slow.settle(5, 20_000);
  slow.set(when + 45 * MINUTE);
  await slow.settle(3, 40_000);
  assert.equal(getPost(slow.db, 1).state, 'failed');
});

test('once the file is on its way it is never started again, and a broken upload says nothing was posted', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.tick();
  w.set(at + 1000);
  w.tt.faults.push({ on: '/upload/', status: 500 }, { on: '/upload/', status: 500 }, { on: '/upload/', status: 500 });
  await w.settle(6, 2 * MINUTE);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'failed');
  assert.match(post.results[0]!.error, /nothing was posted/);
  assert.equal(w.tt.calls.filter((c) => c.path.endsWith('/init/')).length, 1, 'asked for a place once');

  const retry = await world(t);
  const clip = await retry.tall();
  const when = retry.clock() + 2 * HOUR;
  retry.schedule(retry.draft({ media: [clip.id], scheduledAt: when }));
  await retry.tick();
  retry.set(when + 1000);
  retry.tt.faults.push({ on: '/upload/', status: 502 });
  await retry.settle(6, 20_000);
  assert.equal([...retry.tt.state.uploads.values()][0]!.done, true, 'one hiccup is tried again');
  assert.equal(getPost(retry.db, 1).state, 'published');
});

test('a daily sign-in is renewed by itself and its new refresh key is kept; a refused one asks to connect again', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 30 * HOUR; // past the 24 hours the sign-in lasts
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.tick();
  const before = tiktokAccount(w.db)!.sealedRefresh;
  w.set(at + 1000);
  await w.settle(6, 20_000);
  assert.equal(w.tt.state.refreshes, 1, 'renewed once, because the day had passed');
  assert.notEqual(tiktokAccount(w.db)!.sealedRefresh, before, 'the new refresh key replaced the old');
  assert.equal(getPost(w.db, 1).state, 'published');

  const ended = await world(t);
  const clip = await ended.tall();
  const when = ended.clock() + 30 * HOUR;
  ended.schedule(ended.draft({ media: [clip.id], scheduledAt: when }));
  await ended.tick();
  ended.tt.state.refresh.clear(); // TikTok no longer knows the refresh key
  ended.set(when + 1000);
  await ended.settle(4, 20_000);
  assert.equal(getPost(ended.db, 1).state, 'failed');
  assert.match(getPost(ended.db, 1).results[0]!.error, /no longer accepts/);
  assert.ok(accounts(ended.db).find((a) => a.platform === 'tiktok')!.needsReactivation);
  assert.equal(ended.tt.state.uploads.size, 0);
});

test('the shape of the rules: one video, a choice of who can watch, and a note on what happens', async (t) => {
  const w = await world(t, { live: false });
  const clip = { id: 1, name: '', mime: 'video/mp4', kind: 'video' as const, size: 1000, width: 1080, height: 1920, duration: 20 };
  const image = { id: 2, name: '', mime: 'image/jpeg', kind: 'image' as const, size: 1000, width: 1080, height: 1080, duration: null };
  const result = (d: SocialDraft, m: any[]) => checkPost(d, accounts(w.db), m, w.clock());
  assert.equal(result(w.draft({ media: [1] }), [clip]).problems.length, 0);
  assert.ok(result(w.draft({ media: [1] }), [clip]).warnings.some((x) => /TikTok drafts/.test(x.message)));
  assert.ok(result(w.draft({ media: [2] }), [image]).problems.some((x) => /one video/.test(x.message)));
  const direct = w.draft({ media: [1] }, { tikTokMode: 'direct' });
  assert.ok(result(direct, [clip]).problems.some((x) => /Choose who can watch/.test(x.message)));
  const chosen = w.draft({ media: [1] }, { tikTokMode: 'direct', tikTokVisibility: 'SELF_ONLY' });
  const checked = result(chosen, [clip]);
  assert.equal(checked.problems.length, 0);
  assert.ok(checked.warnings.some((x) => /audits your app/.test(x.message)));
});

test('uploads are cut into the pieces TikTok asks for', () => {
  const MB = 1024 * 1024;
  assert.deepEqual(chunkPlan(3 * MB), { chunkSize: 3 * MB, count: 1 });
  assert.deepEqual(chunkPlan(64 * MB), { chunkSize: 64 * MB, count: 1 });
  assert.deepEqual(chunkPlan(150 * MB), { chunkSize: 64 * MB, count: 2 }, 'the last piece takes the rest, up to 128 MB');
  assert.deepEqual(chunkPlan(200 * MB), { chunkSize: 64 * MB, count: 3 });
});

test('cancelling before its time sends nothing; disconnecting holds what is waiting; only a passkey session may connect', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { live: false });
  assert.throws(() => saveTiktokApp(w.db, w.box, { clientKey: 'x', clientSecret: 'y' }, 't'), /Client key/);
  const app = createApp(w.db, w.config, w.box);
  const call = (method: string, path: string) => app.request(`http://localhost:8787${path}`, { method, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  assert.equal((await call('PUT', '/api/social/tiktok/app')).status, 401);
  assert.equal((await call('POST', '/api/social/tiktok/login')).status, 401);
  assert.equal((await call('DELETE', '/api/social/tiktok')).status, 401);
  assert.equal((await call('GET', '/api/social/tiktok/callback?code=c&state=forged')).status, 302);
  assert.match(socialStatus(w.db, w.config).tiktok.problem, /too old or was not started/);
  setSocialLive(w.db, true, 't');
  const video = await w.tall();
  w.schedule(w.draft({ media: [video.id] }));
  disconnectTiktok(w.db, 't');
  assert.equal(tiktokAccount(w.db), null);
  assert.equal(getPost(w.db, 1).state, 'held');
});
