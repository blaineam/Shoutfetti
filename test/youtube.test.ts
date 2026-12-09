// Posting straight to YouTube: signing in with Google, uploading ahead with a publish time, Shorts, and what happens when things go wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FAKE_YT, startFakeYoutube } from '../scripts/fake-youtube.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cancelPost, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import { disconnectYoutube, finishYoutubeLogin, saveYoutubeApp, noteYoutubeAudit, startYoutubeLogin, youtubeAccount, youtubeStatus } from '../src/server/social/youtube-accounts.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, { live = true } = {}) {
  const yt = await startFakeYoutube();
  const dir = mkdtempSync(join(tmpdir(), 'sf-yt-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_GOOGLE_API: yt.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  yt.state.now = NOON;
  const login = async (code = 'good-code') => {
    const url = new URL(startYoutubeLogin(db, config, clock()));
    yt.state.codes.set(code, url.searchParams.get('code_challenge')!);
    return finishYoutubeLogin(db, box, config, code, url.searchParams.get('state')!, clock(), 't');
  };
  saveYoutubeApp(db, box, { clientId: FAKE_YT.clientId, clientSecret: FAKE_YT.clientSecret }, 't');
  await login();
  if (live) setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await yt.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'youtube')!;
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const tall = () => add(sampleMp4({ seconds: 20, width: 1080, height: 1920 }), 'short.mp4');
  const wide = () => add(sampleMp4({ seconds: 20, width: 1920, height: 1080 }), 'wide.mp4');
  const draft = (more: Partial<SocialDraft> & { short?: boolean } = {}): SocialDraft => {
    const { short, ...rest } = more;
    return cleanDraft({
      content: 'Fresh bread today!', media: [], scheduledAt: clock() + 2 * HOUR,
      destinations: [{ accountId: account.id, youTubeTitle: 'Fresh bread', youTubeMadeForKids: false, youTubeShort: short }], ...rest,
    });
  };
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => { time += advance; yt.state.now = time; await publisher.tick(); };
  const settle = async (times = 8, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  return { yt, db, dir, config, box, clock, publisher, account, add, tall, wide, draft, schedule, tick, settle, login, set: (to: number) => { time = to; yt.state.now = to; } };
}

test('signing in uses PKCE and a state made here, and the tokens are never shown', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(youtubeAccount(w.db)!.title, 'Fern Bakery');
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'youtube').map((a) => [a.name, a.source]), [['Fern Bakery', 'youtube']]);
  assert.ok(!/access-|refresh-/.test(JSON.stringify(socialStatus(w.db, w.config)) + JSON.stringify(w.db.prepare('SELECT * FROM social').all())));
  const url = new URL(startYoutubeLogin(w.db, w.config, w.clock()));
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  w.yt.state.codes.set('bad-code', 'not-our-challenge');
  await assert.rejects(finishYoutubeLogin(w.db, w.box, w.config, 'bad-code', url.searchParams.get('state')!, w.clock(), 't'), /YouTube answered 400|no longer accepts/);
  await assert.rejects(finishYoutubeLogin(w.db, w.box, w.config, 'x', 'forged', w.clock(), 't'), /too old or was not started/);
});

test('the video is kept here until its time, then uploaded as public', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.settle(4);
  assert.equal(w.yt.state.videos.size, 0, 'nothing is on YouTube before the time');
  assert.equal(getPost(w.db, 1).state, 'scheduled');
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(4, 31_000);
  assert.equal(w.yt.state.videos.size, 1);
  const start = w.yt.calls.find((c) => c.path === '/upload/youtube/v3/videos')!;
  assert.equal(start.json.snippet.title, 'Fresh bread');
  assert.equal(start.json.snippet.categoryId, '22', 'a sensible default');
  assert.equal(start.json.status.privacyStatus, 'public');
  assert.equal(start.json.status.publishAt, undefined, 'YouTube is not used to schedule');
  assert.equal(start.json.status.selfDeclaredMadeForKids, false);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'published');
  assert.match(post.results[0]!.url, /^https:\/\/youtu\.be\/vid\d+$/);
});

test('a Short is checked for shape and length, gets #Shorts, and links to the Shorts page', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at, short: true }));
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(3, 31_000);
  assert.match(w.yt.calls.find((c) => c.path === '/upload/youtube/v3/videos')!.json.snippet.description, /\n\n#Shorts$/);
  w.set(at + 4 * MINUTE);
  await w.settle(3);
  assert.match(getPost(w.db, 1).results[0]!.url, /^https:\/\/www\.youtube\.com\/shorts\//);

  const rules = await world(t, { live: false });
  const wide = await rules.wide();
  const check = (d: SocialDraft, m: any[]) => checkPost(d, accounts(rules.db), m, rules.clock()).problems.map((p) => p.message).join(' | ');
  const clip = (over: object) => ({ id: 1, name: '', mime: 'video/mp4', kind: 'video' as const, size: 1000, width: 1080, height: 1920, duration: 20, ...over });
  assert.match(check(rules.draft({ media: [wide.id], short: true }), [clip({ width: 1920, height: 1080 })]), /square or tall/);
  assert.match(check(rules.draft({ media: [1], short: true }), [clip({ duration: 200 })]), /3 minutes at most/);
  assert.equal(check(rules.draft({ media: [1], short: true }), [clip({})]), '');
  const warned = checkPost(rules.draft({ media: [1] }), accounts(rules.db), [clip({})], rules.clock()).warnings.map((x) => x.message).join(' | ');
  assert.match(warned, /treat this tall, short video as a Short/);
  assert.match(warned, /not been audited/);
});

test('YouTube insists on the made-for-kids answer', async (t) => {
  const w = await world(t, { live: false });
  const clip = { id: 1, name: '', mime: 'video/mp4', kind: 'video' as const, size: 1000, width: 1080, height: 1920, duration: 20 };
  const check = (d: SocialDraft) => checkPost(d, accounts(w.db), [clip], w.clock()).problems.map((p) => p.message).join(' | ');
  const base = w.draft({ media: [1] });
  assert.equal(check(base), '');
  assert.match(check({ ...base, destinations: [{ ...base.destinations[0]!, youTubeMadeForKids: null }] }), /made for kids/);
  assert.match(check({ ...base, destinations: [{ ...base.destinations[0]!, youTubeTitle: '' }] }), /needs a title/);
});

test('a broken connection carries on from where it got to, and a lost answer never makes a second video', async (t) => {
  const broken = await world(t);
  const video = await broken.tall();
  broken.yt.state.dropFirstUpload = true;
  broken.schedule(broken.draft({ media: [video.id] }));
  await broken.settle(2);
  broken.set(broken.clock() + 2 * HOUR + 1000);
  await broken.settle(5, 31_000);
  assert.equal(broken.yt.state.videos.size, 1);
  assert.equal(broken.yt.calls.filter((c) => c.path === '/upload/youtube/v3/videos').length, 1, 'one upload was started');
  assert.equal(getPost(broken.db, 1).state, 'published');

  const lost = await world(t);
  const clip = await lost.tall();
  lost.yt.state.dropAnswer = true;
  lost.schedule(lost.draft({ media: [clip.id] }));
  await lost.settle(2);
  lost.set(lost.clock() + 2 * HOUR + 1000);
  await lost.settle(5, 31_000);
  assert.equal(lost.yt.state.videos.size, 1, 'it arrived once, and was found afterwards');
  assert.equal(lost.yt.calls.filter((c) => c.path === '/upload/youtube/v3/videos').length, 1);
  assert.equal(getPost(lost.db, 1).state, 'published');
});

test('a Google project that has not been audited keeps the video private, and that is said', async (t) => {
  const w = await world(t);
  w.yt.state.locked = true;
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(4, 31_000);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'failed');
  assert.match(post.results[0]!.error, /kept the video private/);
});

test('the unaudited warning is said until a video has gone public at its time, then no more', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const warned = () => planPosts(w.db, [{ row: 1, draft: w.draft({ media: [video.id] }) }], 't', w.clock()).rows[0]!.warnings.some((m) => /has not been audited/.test(m));
  assert.equal(warned(), true, 'nothing is assumed at first');
  assert.equal(youtubeStatus(w.db, w.config).audited, false);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at }));
  await w.settle(3);
  w.set(at + 4 * MINUTE);
  await w.settle(3, 31_000);
  assert.equal(getPost(w.db, 1).state, 'published');
  assert.equal(youtubeStatus(w.db, w.config).audited, true, 'a video that went public shows the project is audited');
  assert.equal(accounts(w.db).find((a) => a.platform === 'youtube')!.audited, true);
  assert.equal(warned(), false, 'so the warning goes');
});

test('a video held private does not undo an audit that has been seen, but does keep the warning when none has', async (t) => {
  const w = await world(t);
  noteYoutubeAudit(w.db, 'passed');
  noteYoutubeAudit(w.db, 'private');
  assert.equal(youtubeStatus(w.db, w.config).audited, true);
  const fresh = await world(t);
  noteYoutubeAudit(fresh.db, 'private');
  assert.equal(youtubeStatus(fresh.db, fresh.config).audited, false);
});

test('the Google sign-in is renewed by itself, and one that has ended asks to connect again', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  const at = w.clock() + 3 * HOUR;
  w.set(w.clock() + 2 * HOUR);
  w.schedule(w.draft({ media: [video.id], scheduledAt: at + 2 * HOUR }));
  await w.settle(2);
  w.set(at + 2 * HOUR + 1000);
  await w.settle(3, 31_000);
  assert.equal(w.yt.state.refreshes, 1, 'renewed, because the hour had passed');
  assert.equal(w.yt.state.videos.size, 1);

  const ended = await world(t);
  const clip = await ended.tall();
  ended.yt.state.revoked = true;
  ended.set(ended.clock() + 2 * HOUR);
  ended.schedule(ended.draft({ media: [clip.id], scheduledAt: ended.clock() + 2 * HOUR }));
  await ended.settle(2);
  ended.set(ended.clock() + 2 * HOUR + 1000);
  await ended.settle(4, 31_000);
  assert.equal(getPost(ended.db, 1).state, 'failed');
  assert.match(getPost(ended.db, 1).results[0]!.error, /Testing/);
  assert.ok(accounts(ended.db).find((a) => a.platform === 'youtube')!.needsReactivation);
});

test('a daily limit waits and tries again, and an upload address that is not Google’s is never used', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  w.yt.faults.push({ on: '/upload/youtube/v3/videos', status: 403, reason: 'quotaExceeded' });
  w.schedule(w.draft({ media: [video.id] }));
  await w.settle(2);
  w.set(w.clock() + 2 * HOUR + 1000);
  await w.settle(3, 31_000);
  assert.equal(getPost(w.db, 1).state, 'scheduled', 'still waiting, not failed');
  assert.equal(w.yt.state.videos.size, 0);
  await w.settle(7, 6 * MINUTE);
  // Nothing is held on YouTube any more, so a limit that lasts past the time ends as a failure, never as a silent miss.
  assert.equal(getPost(w.db, 1).state, 'failed');
  assert.equal(w.yt.state.videos.size, 0);

  const strange = await world(t);
  strange.yt.state.foreignSession = true;
  const clip = await strange.tall();
  strange.schedule(strange.draft({ media: [clip.id] }));
  await strange.settle(2);
  strange.set(strange.clock() + 2 * HOUR + 1000);
  await strange.settle(8, 5 * MINUTE);
  assert.equal(strange.yt.state.videos.size, 0);
  assert.equal(strange.yt.calls.filter((c) => c.method === 'PUT').length, 0, 'the video and the token went nowhere else');
});

test('cancelling needs nothing from YouTube, and disconnecting holds what is waiting', async (t) => {
  const w = await world(t);
  const video = await w.tall();
  w.schedule(w.draft({ media: [video.id] }));
  await w.settle(3);
  await cancelPost(w.db, 1, null, 't', { box: w.box, config: w.config });
  assert.equal(getPost(w.db, 1).state, 'cancelled');
  assert.equal(w.yt.state.deleted.length, 0);
  assert.equal(w.yt.state.videos.size, 0);
  const second = await w.add(sampleMp4({ seconds: 9, width: 720, height: 1280 }), 'two.mp4');
  w.schedule(w.draft({ media: [second.id], content: 'Second', scheduledAt: w.clock() + 5 * HOUR }));
  disconnectYoutube(w.db, 't');
  assert.equal(youtubeAccount(w.db), null);
  assert.equal(getPost(w.db, 2).state, 'held');
});

test('the sign-in asks Google only to upload and read', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(new URL(startYoutubeLogin(w.db, w.config, w.clock())).searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly');
});

test('only a signed-in passkey session may change the app or sign in, and the way back is checked by its state', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { live: false });
  assert.throws(() => saveYoutubeApp(w.db, w.box, { clientId: 'x', clientSecret: 'y' }, 't'), /Client ID/);
  saveYoutubeApp(w.db, w.box, { clientId: FAKE_YT.clientId }, 't');
  assert.throws(() => saveYoutubeApp(w.db, w.box, { clientId: 'another-client-id.apps.googleusercontent.com' }, 't'), /Enter the Client Secret/);
  const app = createApp(w.db, w.config, w.box);
  const call = (method: string, path: string) => app.request(`http://localhost:8787${path}`, { method, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  assert.equal((await call('PUT', '/api/social/youtube/app')).status, 401);
  assert.equal((await call('POST', '/api/social/youtube/login')).status, 401);
  assert.equal((await call('DELETE', '/api/social/youtube')).status, 401);
  assert.equal((await call('GET', '/api/social/youtube/callback?code=c&state=forged')).status, 200);
  assert.match(socialStatus(w.db, w.config).youtube.problem, /too old or was not started/);
});

test('a second channel can be added, the video goes to the one chosen, and each disconnects on its own', async (t) => {
  const w = await world(t);
  w.yt.state.channel = { id: 'UCsecondchan02', title: 'Second Channel' };
  await w.login('second-code');
  const list = accounts(w.db).filter((a) => a.platform === 'youtube');
  assert.deepEqual(list.map((a) => a.name), ['Fern Bakery', 'Second Channel']);
  assert.equal(youtubeStatus(w.db, w.config).accounts.length, 2);
  const video = await w.tall();
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [video.id], scheduledAt: at, destinations: [{ accountId: list[1]!.id, youTubeTitle: 'Second', youTubeMadeForKids: false }] }));
  await w.settle(2);
  w.set(at + 1000);
  await w.settle(4, 31_000);
  assert.equal(getPost(w.db, 1).state, 'published');
  assert.equal(getPost(w.db, 1).results[0]!.accountId, list[1]!.id);
  disconnectYoutube(w.db, 't', list[1]!.id);
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'youtube').map((a) => a.name), ['Fern Bakery']);
  assert.equal(youtubeStatus(w.db, w.config).appSaved, true);
});
