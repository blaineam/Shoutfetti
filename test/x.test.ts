// Posting straight to X: signing in with PKCE, renewing the sign-in, posting at the time, and what happens when things go wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_X, startFakeX } from '../scripts/fake-x.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cancelPost, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import { disconnectX, finishXLogin, saveXApp, startXLogin, xAccount, xStatus } from '../src/server/social/x-accounts.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, { live = true } = {}) {
  const x = await startFakeX();
  const dir = mkdtempSync(join(tmpdir(), 'sf-x-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_X_API: x.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  /** Starts a login, and tells the pretend X which code goes with which challenge, as the real one remembers. */
  const login = async (code = 'good-code') => {
    const url = new URL(startXLogin(db, config, clock()));
    x.state.codes.set(code, url.searchParams.get('code_challenge')!);
    return finishXLogin(db, box, config, code, url.searchParams.get('state')!, clock(), 't');
  };
  saveXApp(db, box, { clientId: FAKE_X.clientId, clientSecret: FAKE_X.clientSecret }, 't');
  await login();
  if (live) setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await x.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'x')!;
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const jpeg = () => sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#4488cc' } }).jpeg().toBuffer();
  const draft = (more: Partial<SocialDraft> = {}): SocialDraft => cleanDraft({
    content: 'Fresh bread today!', media: [], destinations: [{ accountId: account.id }], scheduledAt: clock() + 2 * HOUR, ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => { time += advance; await publisher.tick(); };
  const settle = async (times = 8, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  return { x, db, dir, config, box, clock, publisher, account, add, jpeg, draft, schedule, tick, settle, login, set: (to: number) => { time = to; } };
}

test('signing in uses PKCE and a state made here: a wrong verifier, state, or an old login connects nothing', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(xAccount(w.db)!.username, 'fernbakery');
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'x').map((a) => [a.name, a.source]), [['@fernbakery', 'x']]);
  const shown = JSON.stringify(socialStatus(w.db, w.config)) + JSON.stringify(w.db.prepare('SELECT * FROM social').all());
  assert.ok(!/access-|refresh-/.test(shown), 'tokens are never shown, and are kept sealed');

  const start = () => new URL(startXLogin(w.db, w.config, w.clock()));
  const first = start();
  w.x.state.codes.set('code-a', 'a-challenge-that-is-not-ours');
  await assert.rejects(finishXLogin(w.db, w.box, w.config, 'code-a', first.searchParams.get('state')!, w.clock(), 't'), /X answered 400/);
  await assert.rejects(finishXLogin(w.db, w.box, w.config, 'code-a', first.searchParams.get('state')!, w.clock(), 't'), /too old or was not started/);
  const second = start();
  await assert.rejects(finishXLogin(w.db, w.box, w.config, 'code', 'forged', w.clock(), 't'), /too old or was not started/);
  const third = start();
  await assert.rejects(finishXLogin(w.db, w.box, w.config, 'code', third.searchParams.get('state')!, w.clock() + 11 * MINUTE, 't'), /too old/);
  assert.equal(second.searchParams.get('code_challenge_method'), 'S256');
});

test('an expiring sign-in is renewed first, the new refresh token is kept, and the old one is useless', async (t) => {
  const w = await world(t);
  const at = w.clock() + 3 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.tick();
  const before = xAccount(w.db)!.sealedRefresh;
  w.set(at + 1000);
  await w.settle(4);
  assert.equal(w.x.state.refreshes, 1, 'renewed once, because the 2 hours had passed');
  assert.notEqual(xAccount(w.db)!.sealedRefresh, before);
  assert.equal(getPost(w.db, 1).state, 'published');
});

test('a post is made at its time, once, and its link is shown', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at, content: 'Fresh bread today!' }));
  await w.settle(3);
  assert.equal(w.x.state.tweets.length, 0, 'nothing before its time');
  w.set(at + 1000);
  await w.settle(4);
  assert.equal(w.x.state.tweets.length, 1);
  await w.settle(4);
  assert.equal(w.x.state.tweets.length, 1, 'never posted twice');
  assert.equal(w.x.state.tweets[0]!.text, 'Fresh bread today!');
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'published');
  assert.equal(post.results[0]!.url, `https://x.com/fernbakery/status/${w.x.state.tweets[0]!.id}`);
});

test('pictures and video are uploaded to X first, and the post uses them', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const video = await w.add(sampleMp4({ seconds: 20 }), 'clip.mp4');
  const at = w.clock() + 2 * HOUR;
  w.x.state.processingPolls = 2;
  w.schedule(w.draft({ media: [picture.id], scheduledAt: at, content: 'Photo' }), w.draft({ media: [video.id], scheduledAt: at + 30 * MINUTE, content: 'Clip' }));
  await w.tick();
  w.set(at + 1000);
  await w.settle(4);
  w.set(at + 31 * MINUTE);
  await w.settle(6);
  const photo = w.x.state.tweets.find((x) => x.text === 'Photo')!;
  assert.equal(photo.media.length, 1);
  const upload = w.x.calls.find((c) => c.path === '/2/media/upload' && c.method === 'POST')!;
  assert.equal(upload.fields.media_category, 'tweet_image');
  assert.ok(upload.files[0]!.size > 1000);
  const clip = w.x.state.tweets.find((x) => x.text === 'Clip')!;
  assert.equal(clip.media.length, 1);
  assert.equal(w.x.calls.find((c) => c.path === '/2/media/upload/initialize')!.json.media_category, 'tweet_video');
  assert.ok(w.x.calls.some((c) => c.path.endsWith('/finalize')));
  assert.ok(w.x.calls.some((c) => c.method === 'GET' && c.path === '/2/media/upload'), 'waited for X to process the video');
});

test('no credit, a lost sign-in, and a post with no clear answer', async (t) => {
  const none = await world(t);
  const at = none.clock() + 2 * HOUR;
  none.schedule(none.draft({ scheduledAt: at }));
  await none.tick();
  none.set(at + 1000);
  none.x.faults.push({ on: '/2/tweets', status: 402 });
  await none.settle(4);
  assert.equal(getPost(none.db, 1).state, 'failed');
  assert.match(getPost(none.db, 1).results[0]!.error, /no credit left/);

  const lost = await world(t);
  const when = lost.clock() + 2 * HOUR;
  lost.schedule(lost.draft({ scheduledAt: when }));
  await lost.tick();
  lost.set(when + 1000);
  lost.x.faults.push({ on: '/2/tweets', status: 401 });
  await lost.settle(4);
  assert.equal(getPost(lost.db, 1).state, 'failed');
  assert.ok(accounts(lost.db).find((a) => a.platform === 'x')!.needsReactivation, 'asks to connect again');

  const dropped = await world(t);
  const later = dropped.clock() + 2 * HOUR;
  dropped.schedule(dropped.draft({ scheduledAt: later }));
  await dropped.tick();
  dropped.set(later + 1000);
  dropped.x.faults.push({ on: '/2/tweets', drop: true });
  await dropped.settle(6, 2 * MINUTE);
  assert.match(getPost(dropped.db, 1).results[0]!.error, /may or may not have been posted/);
  assert.equal(dropped.x.calls.filter((c) => c.path === '/2/tweets').length, 1, 'asked once and no more');
});

test('a time that passed while Shoutfetti was off is not posted late', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.tick();
  w.set(at + 40 * MINUTE);
  await w.settle(3);
  assert.equal(getPost(w.db, 1).state, 'failed');
  assert.equal(w.x.state.tweets.length, 0);
});

test('the cost is said up front, and X is refused what it cannot take', async (t) => {
  const w = await world(t, { live: false });
  const check = (d: SocialDraft, media: any[] = []) => checkPost(d, accounts(w.db), media, w.clock());
  const result = check(w.draft());
  assert.ok(result.warnings.some((x) => /bills each post/.test(x.message)));
  const big = [{ id: 1, name: '', mime: 'image/jpeg', kind: 'image' as const, size: 6 * 1024 * 1024, width: 1000, height: 1000, duration: null }];
  assert.ok(check(w.draft({ media: [1] }), big).problems.some((x) => /5 MB/.test(x.message)));
});

test('cancelling before its time posts nothing, and disconnecting holds what was waiting', async (t) => {
  const w = await world(t);
  w.schedule(w.draft({ scheduledAt: w.clock() + 2 * HOUR }), w.draft({ content: 'Second', scheduledAt: w.clock() + 3 * HOUR }));
  await w.tick();
  await cancelPost(w.db, 1, null, 't', { box: w.box, config: w.config });
  assert.equal(getPost(w.db, 1).state, 'cancelled');
  assert.equal(w.x.state.tweets.length, 0);
  // A post still waiting to be accepted is held on disconnecting.
  w.schedule(w.draft({ content: 'Third', scheduledAt: w.clock() + 4 * HOUR }));
  disconnectX(w.db, 't');
  assert.equal(xAccount(w.db), null);
  assert.equal(getPost(w.db, 3).state, 'held');
});

test('the app’s details are checked, the secret is kept when blank, and only a passkey session may change them', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { live: false });
  assert.throws(() => saveXApp(w.db, w.box, { clientId: 'x', clientSecret: FAKE_X.clientSecret }, 't'), /Client ID/);
  saveXApp(w.db, w.box, { clientId: FAKE_X.clientId }, 't');
  assert.throws(() => saveXApp(w.db, w.box, { clientId: 'another-client-id-1' }, 't'), /Enter the Client Secret/);
  const app = createApp(w.db, w.config, w.box);
  const call = (method: string, path: string) => app.request(`http://localhost:8787${path}`, { method, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  assert.equal((await call('PUT', '/api/social/x/app')).status, 401);
  assert.equal((await call('POST', '/api/social/x/login')).status, 401);
  assert.equal((await call('DELETE', '/api/social/x')).status, 401);
  // The way back from X is checked by its state, not by a cookie.
  const response = await call('GET', '/api/social/x/callback?code=c&state=forged');
  assert.equal(response.status, 200);
  assert.match(socialStatus(w.db, w.config).x.problem, /too old or was not started/);
});

test('a second X account can be added, posts go out as the one chosen, and each disconnects on its own', async (t) => {
  const w = await world(t);
  w.x.state.user = { id: '777', username: 'second_account', name: 'Second' };
  await w.login('second-code');
  const list = accounts(w.db).filter((a) => a.platform === 'x');
  assert.deepEqual(list.map((a) => a.name), ['@fernbakery', '@second_account']);
  assert.notEqual(list[0]!.id, list[1]!.id);
  assert.equal(xStatus(w.db, w.config).accounts.length, 2);
  // Signing in to one that is already here reconnects it, it does not add a second copy.
  await w.login('again-code');
  assert.equal(accounts(w.db).filter((a) => a.platform === 'x').length, 2);
  // A post to the second account is made with the second account's sign-in.
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at, destinations: [{ accountId: list[1]!.id }] }));
  await w.settle(3);
  w.set(at + 1000);
  await w.settle(4);
  assert.equal(w.x.state.tweets.length, 1);
  assert.equal(getPost(w.db, 1).results[0]!.accountId, list[1]!.id);
  assert.match(getPost(w.db, 1).results[0]!.url, /second_account/);
  // Disconnecting one keeps the other and the app's keys.
  disconnectX(w.db, 't', list[1]!.id);
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'x').map((a) => a.name), ['@fernbakery']);
  assert.equal(xStatus(w.db, w.config).appSaved, true);
  disconnectX(w.db, 't');
  assert.equal(accounts(w.db).filter((a) => a.platform === 'x').length, 0);
});

test('an account saved by the first version, one under one key, is still there', async (t) => {
  const w = await world(t, { live: false });
  const only = w.db.prepare("SELECT value FROM social WHERE key = 'xAccounts'").get()!;
  w.db.prepare("DELETE FROM social WHERE key = 'xAccounts'").run();
  w.db.prepare("INSERT INTO social (key, value) VALUES ('xAccount', ?)").run(JSON.stringify(JSON.parse(String(only.value))[0]));
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'x').map((a) => a.name), ['@fernbakery']);
  assert.equal(w.db.prepare("SELECT 1 FROM social WHERE key = 'xAccount'").get(), undefined, 'moved to the new place');
});
