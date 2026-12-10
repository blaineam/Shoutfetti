// Posting straight to Facebook and Instagram: signing in, scheduling, publishing at the time, and what happens when things go wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_META, PAGE, startFakeMeta } from '../scripts/fake-meta.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia, getSocialMedia } from '../src/server/social/media.ts';
import { directAccounts, disconnectMeta, finishLogin, saveMetaApp, startLogin } from '../src/server/social/meta-accounts.ts';
import { applyPosts, cancelPost, cleanDraft, getPost, planPosts, reschedule, retryFailed } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { hasFfmpeg } from '../src/server/social/convert.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, setSocialLive, socialStatus, write } from '../src/server/social/settings.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, { live = true } = {}) {
  const meta = await startFakeMeta();
  const dir = mkdtempSync(join(tmpdir(), 'sf-meta-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_META_API: meta.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  meta.state.now = NOON;
  saveMetaApp(db, box, { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret }, 't');
  const state = new URL(startLogin(db, config, clock())).searchParams.get('state')!;
  await finishLogin(db, box, config, FAKE_META.code, state, clock(), 't');
  if (live) setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock });
  t.after(async () => { db.close(); await meta.close(); rmSync(dir, { recursive: true, force: true }); });
  const [fb, ig] = directAccounts(db);
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const jpeg = (width = 1080, height = 1080) => sharp({ create: { width, height, channels: 3, background: '#cc8844' } }).jpeg().toBuffer();
  const draft = (more: Partial<SocialDraft> = {}): SocialDraft => cleanDraft({
    content: 'Fresh bread today!', media: [], destinations: [{ accountId: fb!.id }], scheduledAt: clock() + 2 * HOUR, ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  /** Moves the clock and lets the publisher do one thing. */
  const tick = async (advance = 1000) => {
    time += advance;
    meta.state.now = time;
    await publisher.tick();
  };
  /** Lets it do everything that is due. */
  const settle = async (times = 12, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  const rows = () => db.prepare('SELECT * FROM social_direct ORDER BY post_id, account_id').all();
  return { meta, db, dir, config, box, clock, publisher, fb: fb!, ig: ig!, add, jpeg, draft, schedule, tick, settle, rows, set: (to: number) => { time = to; meta.state.now = to; } };
}

test('signing in with Facebook: only a login this app started, once, and soon, is accepted', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(directAccounts(w.db).length, 2);
  assert.deepEqual(accounts(w.db).filter((a) => a.source === 'meta').map((a) => [a.platform, a.name]), [['facebook', PAGE.name], ['instagram', `@${PAGE.ig.username}`]]);
  assert.ok(!JSON.stringify(socialStatus(w.db, w.config)).includes('PAGE-TOKEN'), 'tokens are never shown');
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM social').all()).includes('PAGE-TOKEN'), 'tokens are sealed');

  await assert.rejects(finishLogin(w.db, w.box, w.config, FAKE_META.code, 'guess', w.clock(), 't'), /too old or was not started/);
  const state = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishLogin(w.db, w.box, w.config, FAKE_META.code, `${state}x`, w.clock(), 't'), /too old or was not started/);
  // The attempt used the state up, even though it failed.
  await assert.rejects(finishLogin(w.db, w.box, w.config, FAKE_META.code, state, w.clock(), 't'), /too old or was not started/);
  const late = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishLogin(w.db, w.box, w.config, FAKE_META.code, late, w.clock() + 11 * MINUTE, 't'), /too old/);
  const bad = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishLogin(w.db, w.box, w.config, 'wrong-code', bad, w.clock(), 't'), /Meta answered 400/);
  assert.equal(directAccounts(w.db).length, 2, 'a failed login changes nothing');
});

test('the app’s details are checked, and the secret is kept when left blank', async (t) => {
  const w = await world(t, { live: false });
  assert.throws(() => saveMetaApp(w.db, w.box, { appId: 'abc', appSecret: FAKE_META.appSecret }, 't'), /number of 8 to 20 digits/);
  assert.throws(() => saveMetaApp(w.db, w.box, { appId: FAKE_META.appId, appSecret: 'short' }, 't'), /32 letters/);
  saveMetaApp(w.db, w.box, { appId: FAKE_META.appId }, 't');
  assert.throws(() => saveMetaApp(w.db, w.box, { appId: '9999999999' }, 't'), /Enter the App Secret/, 'never kept for a different app');
});

test('a post may use SmartPost accounts or direct ones, not both', async (t) => {
  const w = await world(t, { live: false });
  write(w.db, 'accounts', [{ id: 12, name: 'Page', accountType: 'Facebook', platform: 'facebook', canPublish: true, needsReactivation: false }]);
  const mixed = checkPost(w.draft({ destinations: [{ accountId: 12 }, { accountId: w.fb.id }] }), accounts(w.db), [], w.clock());
  assert.ok(mixed.problems.some((p) => /one place/.test(p.message)));
  assert.equal(checkPost(w.draft(), accounts(w.db), [], w.clock()).problems.length, 0);
});

test('what the direct route cannot do is refused before anything is scheduled', async (t) => {
  const w = await world(t, { live: false });
  const png = await w.add(await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#fff' } }).png().toBuffer(), 'a.png');
  const jpg = await w.add(await w.jpeg(), 'a.jpg');
  const media = (id: number) => [{ id, name: '', mime: id === png.id ? 'image/png' : 'image/jpeg', kind: 'image' as const, size: 1000, width: 1080, height: 1080, duration: null }];
  const problems = (d: SocialDraft, m = media(jpg.id)) => checkPost(d, accounts(w.db), m, w.clock()).problems.map((p) => p.message).join(' | ');
  assert.match(problems(w.draft({ destinations: [{ accountId: w.ig.id }], media: [png.id] }), media(png.id)), /JPEG/);
  assert.match(problems(w.draft({ destinations: [{ accountId: w.ig.id }], media: [] }), []), /needs a picture or a video/);
  assert.match(problems(w.draft({ destinations: [{ accountId: w.ig.id }], content: 'x'.repeat(2300), media: [jpg.id] })), /2,200/);
});

test('Facebook holds a post made well ahead for its time, and it is followed until it is out', async (t) => {
  const w = await world(t);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(3);
  const feed = w.meta.calls.find((c) => c.path.endsWith('/feed'))!;
  assert.equal(feed.fields.message, 'Fresh bread today!');
  assert.equal(feed.fields.published, 'false');
  assert.equal(feed.fields.scheduled_publish_time, String(Math.floor(at / 1000)));
  assert.equal(getPost(w.db, 1).state, 'scheduled');
  assert.equal(w.rows()[0]!.state, 'scheduled');

  await w.tick(2 * HOUR);
  await w.settle(3, 3 * MINUTE);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'published');
  assert.match(post.results[0]!.url, /^https:\/\/www\.facebook\.com\//);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/feed')).length, 1, 'asked once');
});

test('a post too close for Facebook to hold waits for its time and is then posted, once', async (t) => {
  const w = await world(t);
  const at = w.clock() + 8 * MINUTE;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(3);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/feed')).length, 0, 'not yet');
  w.set(at + 1000);
  await w.settle(4);
  const feed = w.meta.calls.filter((c) => c.path.endsWith('/feed'));
  assert.equal(feed.length, 1);
  assert.equal(feed[0]!.fields.published, undefined, 'posted now, not held');
  assert.equal(getPost(w.db, 1).state, 'published');
});

test('pictures and video go to Facebook as files, with the words on the post', async (t) => {
  const w = await world(t);
  const one = await w.add(await w.jpeg(), 'one.jpg');
  const two = await w.add(await w.jpeg(900, 900), 'two.jpg');
  const video = await w.add(sampleMp4({ seconds: 15 }), 'clip.mp4');
  w.schedule(
    w.draft({ content: 'One', media: [one.id], scheduledAt: w.clock() + 2 * HOUR }),
    w.draft({ content: 'Two', media: [one.id, two.id], scheduledAt: w.clock() + 3 * HOUR }),
    w.draft({ content: 'Clip', media: [video.id], scheduledAt: w.clock() + 4 * HOUR }),
  );
  await w.settle(8);
  const photo = w.meta.calls.find((c) => c.path.endsWith('/photos') && c.fields.caption === 'One')!;
  assert.equal(photo.files[0]!.name, 'source');
  assert.ok(photo.files[0]!.size > 1000);
  assert.equal(photo.fields.published, 'false');
  const hidden = w.meta.calls.filter((c) => c.path.endsWith('/photos') && c.fields.temporary === 'true');
  assert.equal(hidden.length, 2, 'two pictures were put up unseen');
  const feed = w.meta.calls.find((c) => c.path.endsWith('/feed') && c.fields.message === 'Two')!;
  assert.ok(feed.fields['attached_media[0]'] && feed.fields['attached_media[1]']);
  const clip = w.meta.calls.find((c) => c.path.endsWith('/videos'))!;
  assert.equal(clip.fields.description, 'Clip');
  assert.ok(clip.files[0]!.size > 1000);
});

test('a failed account can be tried again, and the ones that went out are left alone', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 8 * MINUTE;
  w.schedule(w.draft({ destinations: [{ accountId: w.fb.id }, { accountId: w.ig.id }], media: [picture.id], scheduledAt: at }));
  w.set(at - 9 * MINUTE + 1);
  await w.settle(3);
  w.meta.faults.push({ on: '/media_publish', status: 400, code: 100 });
  w.set(at + 1000);
  await w.settle(8);
  assert.equal(getPost(w.db, 1).state, 'partial');
  const facebookPosts = () => w.meta.calls.filter((c) => c.path.endsWith('/photos') || c.path.endsWith('/feed')).length;
  const before = facebookPosts();
  assert.throws(() => retryFailed(w.db, 99, 't', w.clock()), /not found|No post|exist/i);
  retryFailed(w.db, 1, 't', w.clock());
  assert.equal(getPost(w.db, 1).state, 'scheduled');
  await w.settle(12, 5000);
  const after = getPost(w.db, 1);
  assert.equal(after.state, 'published');
  assert.equal(facebookPosts(), before, 'Facebook is not posted to again');
  assert.throws(() => retryFailed(w.db, 1, 't', w.clock()), /Only a post with accounts that failed/);
});

test('when Instagram cannot fetch the picture for a moment, it asks again rather than giving up', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.ig.id }], media: [picture.id], scheduledAt: at }));
  w.meta.faults.push({ on: '/media', status: 400, code: 9004, message: 'The media could not be fetched from this URI' });
  w.set(at - 9 * MINUTE);
  await w.settle(3);
  assert.notEqual(getPost(w.db, 1).state, 'failed', 'one failed fetch does not end it');
  w.set(at + 1000);
  await w.settle(12, 60_000);
  assert.equal(getPost(w.db, 1).state, 'published');
});

test('Instagram is made ready ahead of time and published at the time, once', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.ig.id }], media: [picture.id], scheduledAt: at, content: 'Hello Instagram' }));
  await w.settle(3);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/media')).length, 0, 'nothing is made until shortly before');
  w.set(at - 9 * MINUTE);
  await w.settle(3);
  const container = w.meta.calls.find((c) => c.path.endsWith('/media'))!;
  assert.equal(container.fields.caption, 'Hello Instagram');
  assert.match(container.fields.image_url!, /^http:\/\/localhost:8787\/m\/[A-Za-z0-9_-]+\.jpg$/);
  assert.equal(w.meta.state.published.length, 0, 'not yet its time');
  assert.equal(w.rows()[0]!.state, 'ready');

  w.set(at + 1000);
  await w.settle(4);
  assert.equal(w.meta.state.published.length, 1);
  await w.settle(4);
  assert.equal(w.meta.state.published.length, 1, 'never published twice');
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'published');
  assert.equal(new URL(post.results[0]!.url).hostname.endsWith('instagram.com'), true);
});

test('an Instagram carousel and a Reel are made the way Instagram asks', async (t) => {
  const w = await world(t);
  const a = await w.add(await w.jpeg(), 'a.jpg');
  const b = await w.add(await w.jpeg(1000, 1000), 'b.jpg');
  const video = await w.add(sampleMp4({ seconds: 15, width: 1080, height: 1920 }), 'reel.mp4');
  const at = w.clock() + 2 * HOUR;
  w.schedule(
    w.draft({ destinations: [{ accountId: w.ig.id }], media: [a.id, b.id], scheduledAt: at, content: 'Two' }),
    w.draft({ destinations: [{ accountId: w.ig.id }], media: [video.id], scheduledAt: at + 30 * MINUTE, content: 'Reel' }),
  );
  w.set(at - 9 * MINUTE);
  await w.settle(6);
  const made = w.meta.calls.filter((c) => c.path.endsWith('/media'));
  assert.equal(made.filter((c) => c.fields.is_carousel_item === 'true').length, 2);
  const carousel = made.find((c) => c.fields.media_type === 'CAROUSEL')!;
  assert.equal(carousel.fields.children!.split(',').length, 2);
  assert.equal(carousel.fields.caption, 'Two');
  w.set(at + 21 * MINUTE);
  await w.settle(6);
  const reel = made.length && w.meta.calls.find((c) => c.fields.media_type === 'REELS')!;
  assert.equal(reel && reel.fields.upload_type, 'resumable');
  const upload = w.meta.calls.find((c) => c.path.startsWith('/ig-api-upload/'))!;
  assert.match(upload.auth, /^PAGE-TOKEN/);
  assert.ok([...w.meta.state.containers.values()].some((c) => c.bytes > 1000), 'the video itself was sent');
});

const checkMixed = (w: Awaited<ReturnType<typeof world>>, ids: number[], at: number) =>
  checkPost(w.draft({ destinations: [{ accountId: w.ig.id }], media: ids, scheduledAt: at, content: 'Mixed' }), accounts(w.db), ids.map((id) => getSocialMedia(w.db, id)), w.clock()).problems;

test('a carousel may mix pictures and videos, and a GIF is turned into a video first', { skip: !hasFfmpeg() && 'ffmpeg is not installed here' }, async (t) => {
  const w = await world(t);
  const a = await w.add(await w.jpeg(), 'a.jpg');
  const video = await w.add(sampleMp4({ seconds: 5, width: 1080, height: 1080 }), 'clip.mp4');
  const gif = await w.add(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#2563eb' } }).gif().toBuffer(), 'spin.gif');
  assert.equal(gif.kind, 'gif');
  const at = w.clock() + 2 * HOUR;
  assert.deepEqual(checkMixed(w, [a.id, video.id, gif.id], at), [], 'no longer refused');
  w.schedule(w.draft({ destinations: [{ accountId: w.ig.id }], media: [a.id, video.id, gif.id], scheduledAt: at, content: 'Mixed' }));
  w.set(at - 9 * MINUTE);
  await w.settle(8);
  const made = w.meta.calls.filter((c) => c.path.endsWith('/media'));
  assert.equal(made.filter((c) => c.fields.is_carousel_item === 'true').length, 3);
  assert.equal(made.filter((c) => c.fields.media_type === 'VIDEO').length, 2, 'the video and the GIF, both as videos');
  assert.equal(made.find((c) => c.fields.media_type === 'CAROUSEL')!.fields.children!.split(',').length, 3);
});

test('Instagram’s own processing is waited for', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.meta.state.processingPolls = 3;
  w.schedule(w.draft({ destinations: [{ accountId: w.ig.id }], media: [picture.id], scheduledAt: at }));
  w.set(at - 9 * MINUTE);
  await w.settle(3);
  w.set(at + 1000);
  await w.tick(0);
  assert.equal(w.meta.state.published.length, 0, 'still being processed');
  await w.settle(10, 31_000);
  assert.equal(w.meta.state.published.length, 1);
});

test('a refusal on one account does not stop the other, and a lost sign-in asks for reconnecting', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 8 * MINUTE;
  w.schedule(w.draft({ destinations: [{ accountId: w.fb.id }, { accountId: w.ig.id }], media: [picture.id], scheduledAt: at }));
  w.set(at - 9 * MINUTE + 1);
  await w.settle(3);
  w.meta.faults.push({ on: '/media_publish', status: 400, code: 190 });
  w.set(at + 1000);
  await w.settle(8);
  const post = getPost(w.db, 1);
  assert.equal(post.state, 'partial');
  const states = Object.fromEntries(post.results.map((r) => [r.accountId, r.status]));
  assert.equal(states[w.fb.id], 'published');
  assert.equal(states[w.ig.id], 'failed');
  assert.ok(accounts(w.db).find((a) => a.id === w.ig.id)!.needsReactivation, 'asks to connect again');
});

test('asking Facebook to post with no clear answer is never repeated', async (t) => {
  const w = await world(t);
  const at = w.clock() + 8 * MINUTE;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.tick();
  w.set(at + 1000);
  w.meta.faults.push({ on: '/feed', drop: true });
  await w.settle(8, 2 * MINUTE);
  const row = w.rows()[0]!;
  assert.equal(row.state, 'failed');
  assert.match(String(row.error), /may or may not have been posted/);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/feed')).length, 1, 'asked once and no more');
  assert.equal(getPost(w.db, 1).state, 'failed');
});

test('stopping in the middle of posting is never answered by posting again', async (t) => {
  const w = await world(t);
  const at = w.clock() + 8 * MINUTE;
  w.schedule(w.draft({ scheduledAt: at }));
  await w.settle(2);
  w.db.prepare("UPDATE social_direct SET state = 'publishing'").run();
  const again = new Publisher({ db: w.db, config: w.config, box: w.box, clock: w.clock });
  assert.equal(w.rows()[0]!.state, 'failed');
  assert.match(String(w.rows()[0]!.error), /Check the page itself/);
  w.set(at + 1000);
  await again.tick();
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/feed')).length, 0);
});

test('a time that passed while Shoutfetti was off is not posted late, and neither is one while posting is off', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.ig.id }], media: [picture.id], scheduledAt: at }));
  await w.tick();
  w.set(at + 40 * MINUTE);
  await w.settle(3);
  assert.equal(getPost(w.db, 1).state, 'failed');
  assert.match(getPost(w.db, 1).results[0]!.error, /not posted late/);
  assert.equal(w.meta.state.published.length, 0);

  const off = await world(t);
  const pic = await off.add(await off.jpeg(), 'pic.jpg');
  const when = off.clock() + 2 * HOUR;
  off.schedule(off.draft({ destinations: [{ accountId: off.ig.id }], media: [pic.id], scheduledAt: when }));
  await off.tick();
  off.set(when - 9 * MINUTE);
  await off.settle(3);
  setSocialLive(off.db, false, 't');
  off.set(when + 1000);
  await off.settle(4);
  assert.equal(off.meta.state.published.length, 0, 'switched off, so nothing goes out');
});

test('cancelling takes a held Facebook post back, and moving it sends it again for the new time', async (t) => {
  const w = await world(t);
  w.schedule(w.draft({ scheduledAt: w.clock() + 2 * HOUR }), w.draft({ content: 'Second', scheduledAt: w.clock() + 3 * HOUR }));
  await w.settle(4);
  const held = [...w.meta.state.posts.keys()];
  assert.equal(held.length, 2);
  await cancelPost(w.db, 1, null, 't', { box: w.box, config: w.config });
  assert.equal(getPost(w.db, 1).state, 'cancelled');
  assert.equal(w.meta.state.deleted.length, 1, 'removed at Facebook');

  const moved = await reschedule(w.db, 2, w.clock() + 5 * HOUR, null, 't', w.clock(), { box: w.box, config: w.config });
  assert.equal(moved.state, 'queued');
  assert.equal(w.meta.state.deleted.length, 2);
  await w.settle(4);
  const feeds = w.meta.calls.filter((c) => c.path.endsWith('/feed'));
  assert.equal(feeds.at(-1)!.fields.scheduled_publish_time, String(Math.floor(moved.scheduledAt / 1000)), 'held for the new time');
  assert.equal(getPost(w.db, 2).state, 'scheduled');
});

test('disconnecting forgets everything and holds what was waiting', async (t) => {
  const w = await world(t, { live: false });
  setSocialLive(w.db, true, 't');
  w.schedule(w.draft());
  disconnectMeta(w.db, 't');
  assert.equal(directAccounts(w.db).length, 0);
  assert.equal(getPost(w.db, 1).state, 'held');
  assert.equal(socialStatus(w.db, w.config).meta.appSaved, false);
});

test('Meta sends the browser back to one address that is checked by its state, with no sign-in cookie', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { live: false });
  const app = createApp(w.db, w.config, w.box);
  const go = (query: string) => app.request(`http://localhost:8787/api/social/meta/callback?${query}`, { headers: { host: 'localhost:8787' } });
  disconnectMeta(w.db, 't');
  saveMetaApp(w.db, w.box, { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret }, 't');

  // A stranger with no state, or a wrong one, connects nothing.
  assert.equal((await go(`code=${FAKE_META.code}`)).status, 200);
  assert.equal(directAccounts(w.db).length, 0);
  assert.match(socialStatus(w.db, w.config).meta.problem, /too old or was not started/);
  await go(`code=${FAKE_META.code}&state=forged`);
  assert.equal(directAccounts(w.db).length, 0);

  // A person who said no at Facebook.
  await go('error=access_denied&state=x');
  assert.match(socialStatus(w.db, w.config).meta.problem, /did not give permission/);

  // The real way back.
  const state = new URL(startLogin(w.db, w.config, Date.now())).searchParams.get('state')!;
  const done = await go(`code=${FAKE_META.code}&state=${state}`);
  // Not a redirect: a page of ours that moves on by itself, so the browser keeps the person signed in.
  assert.equal(done.status, 200);
  assert.equal(done.headers.get('location'), null);
  assert.match(await done.text(), /http-equiv="refresh" content="0;url=http:\/\/localhost:8787\/#\/social\/connection"/);
  assert.equal(directAccounts(w.db).length, 2);
  assert.equal(socialStatus(w.db, w.config).meta.problem, '');
  // And the same link cannot be used twice.
  await go(`code=${FAKE_META.code}&state=${state}`);
  assert.match(socialStatus(w.db, w.config).meta.problem, /too old or was not started/);
});

test('only a signed-in person with a passkey can save the app, start a login or disconnect', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { live: false });
  const app = createApp(w.db, w.config, w.box);
  const call = (method: string, path: string, body?: unknown) => app.request(`http://localhost:8787${path}`, {
    method, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await call('PUT', '/api/social/meta/app', { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret })).status, 401);
  assert.equal((await call('POST', '/api/social/meta/login', {})).status, 401);
  assert.equal((await call('DELETE', '/api/social/meta')).status, 401);
  assert.equal(directAccounts(w.db).length, 2);
});

test('an Instagram Story is a picture or a video, made ready ahead and published at its time, with no words', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(1080, 1920), 'story.jpg');
  const video = await w.add(sampleMp4({ seconds: 20, width: 1080, height: 1920 }), 'story.mp4');
  const at = w.clock() + 2 * HOUR;
  w.schedule(
    w.draft({ destinations: [{ accountId: w.ig.id, isStory: true }], media: [picture.id], scheduledAt: at }),
    w.draft({ destinations: [{ accountId: w.ig.id, isStory: true }], media: [video.id], scheduledAt: at + 30 * MINUTE, content: 'ignored words' }),
  );
  w.set(at - 9 * MINUTE);
  await w.settle(4);
  const made = w.meta.calls.filter((c) => c.path.endsWith('/media'));
  const image = made.find((c) => c.fields.image_url)!;
  assert.equal(image.fields.media_type, 'STORIES');
  assert.equal(image.fields.caption, undefined, 'a Story has no words');
  assert.equal(w.meta.state.published.length, 0, 'not yet its time');
  w.set(at + 1000);
  await w.settle(4);
  assert.equal(w.meta.state.published.length, 1);
  w.set(at + 21 * MINUTE);
  await w.settle(5);
  w.set(at + 31 * MINUTE);
  await w.settle(5);
  const clip = w.meta.calls.find((c) => c.fields.media_type === 'STORIES' && c.fields.upload_type === 'resumable')!;
  assert.ok(clip, 'the video is sent in one piece');
  assert.ok([...w.meta.state.containers.values()].some((c) => c.bytes > 1000));
  assert.equal(w.meta.state.published.length, 2);
  assert.ok(w.meta.calls.every((c) => c.fields.caption !== 'ignored words' || c.fields.media_type !== 'STORIES'));
});

test('a Facebook Story is not held ahead: a picture goes up unseen and then becomes the Story at its time, once', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(1080, 1920), 'story.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.fb.id, isStory: true }], media: [picture.id], scheduledAt: at }));
  await w.settle(4);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/photos') || c.path.endsWith('/feed')).length, 0, 'nothing is made ahead of time');
  w.set(at + 1000);
  await w.settle(5);
  const photo = w.meta.calls.find((c) => c.path.endsWith('/photos'))!;
  assert.equal(photo.fields.published, 'false');
  assert.equal(photo.fields.temporary, undefined, 'kept, so the Story can use it');
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/photo_stories')).length, 1);
  await w.settle(4);
  assert.equal(w.meta.state.stories.length, 1, 'never made twice');
  assert.equal(getPost(w.db, 1).state, 'published');
});

test('a Facebook video Story is sent to Meta’s own upload place, and nowhere else', async (t) => {
  const w = await world(t);
  const video = await w.add(sampleMp4({ seconds: 20, width: 1080, height: 1920 }), 'story.mp4');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.fb.id, isStory: true }], media: [video.id], scheduledAt: at }));
  await w.tick();
  w.set(at + 1000);
  await w.settle(5);
  assert.equal(w.meta.state.stories.length, 1);
  assert.ok(w.meta.state.stories[0]!.bytes > 1000, 'the video itself was sent');
  assert.equal(getPost(w.db, 1).state, 'published');

  const wrong = await world(t);
  wrong.meta.state.foreignUpload = true;
  const clip = await wrong.add(sampleMp4({ seconds: 20, width: 1080, height: 1920 }), 'story.mp4');
  const when = wrong.clock() + 2 * HOUR;
  wrong.schedule(wrong.draft({ destinations: [{ accountId: wrong.fb.id, isStory: true }], media: [clip.id], scheduledAt: when }));
  await wrong.tick();
  wrong.set(when + 1000);
  await wrong.settle(6, 2 * MINUTE);
  assert.equal(wrong.meta.state.stories.length, 0);
  assert.equal(wrong.meta.calls.filter((c) => c.path.startsWith('/video-upload/')).length, 0, 'the token was not sent to a stranger’s address');
});

test('asking Facebook for a Story and hearing nothing back is never repeated', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(1080, 1920), 'story.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ destinations: [{ accountId: w.fb.id, isStory: true }], media: [picture.id], scheduledAt: at }));
  await w.tick();
  w.set(at + 1000);
  w.meta.faults.push({ on: '/photo_stories', drop: true });
  await w.settle(6, 2 * MINUTE);
  assert.match(String(w.rows()[0]!.error), /may or may not have been posted/);
  assert.equal(w.meta.calls.filter((c) => c.path.endsWith('/photo_stories')).length, 1);
});

test('a Story needs exactly one picture or video, and says its words will not show', async (t) => {
  const w = await world(t, { live: false });
  const jpg = await w.add(await w.jpeg(1080, 1920), 'a.jpg');
  const jpg2 = await w.add(await w.jpeg(1080, 1920), 'b.jpg');
  const media = (...ids: number[]) => ids.map((id) => ({ id, name: '', mime: 'image/jpeg', kind: 'image' as const, size: 1000, width: 1080, height: 1920, duration: null }));
  const check = (d: SocialDraft, m: ReturnType<typeof media>) => checkPost(d, accounts(w.db), m, w.clock());
  const one = check(w.draft({ destinations: [{ accountId: w.fb.id, isStory: true }], media: [jpg.id] }), media(jpg.id));
  assert.equal(one.problems.length, 0);
  assert.ok(one.warnings.some((x) => /shows no words/.test(x.message)));
  assert.ok(check(w.draft({ destinations: [{ accountId: w.ig.id, isStory: true }], media: [jpg.id, jpg2.id] }), media(jpg.id, jpg2.id)).problems.some((x) => /exactly one/.test(x.message)));
  assert.ok(check(w.draft({ destinations: [{ accountId: w.fb.id, isStory: true }], media: [] }), []).problems.some((x) => /exactly one/.test(x.message)));
});
