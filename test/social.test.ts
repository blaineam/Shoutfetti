import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from '../scripts/fake-smartpost.ts';
import { sampleMp4, sampleWebm } from '../scripts/sample-video.ts';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { createBackup, restoreBackup } from '../src/server/backup.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { savePlan } from '../src/server/plans.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia, deleteSocialMedia, mediaDir } from '../src/server/social/media.ts';
import { applyPosts, cancelPost, check, cleanDraft, getPost, listPosts, planDrafts, planPosts, reschedule, resolvePost, saveDraft, saveDrafts, unschedule } from '../src/server/social/posts.ts';
import { cancelOutside, FRESH_MS, outsideFile, outsidePosts, prepareEdit, remoteTime } from '../src/server/social/outside.ts';
import { probeVideo } from '../src/server/social/probe.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { checkPost } from '../src/server/social/rules.ts';
import { accounts, connect, disconnect, setAutoFill, setSlotLimit, setSocialLive, smartpost, socialIsLive, socialStatus } from '../src/server/social/settings.ts';
import { platformOf, type SocialAccount, type SocialDraft, type SocialMedia } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');
const [FACE, TUBE, SKY] = [12, 13, 15];

async function world(t: TestContext, { live = true } = {}) {
  const fake = await startFakeSmartPost();
  const dir = mkdtempSync(join(tmpdir(), 'sf-social-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_SMARTPOST_API: fake.url });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  await connect(db, box, config, FAKE_SMARTPOST_TOKEN, 't', clock());
  if (live) setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock });
  t.after(async () => {
    db.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const draft = (more: Partial<SocialDraft> = {}): SocialDraft => cleanDraft({
    content: 'Spring is here!', media: [], destinations: [{ accountId: FACE }], scheduledAt: clock() + 2 * HOUR, ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => {
    time += advance;
    await publisher.tick();
  };
  return { fake, db, dir, config, box, clock, add, draft, schedule, tick, publisher, set: (to: number) => (time = to) };
}

const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c026d3' } }).jpeg().toBuffer();

test('account types are recognized loosely, and unknown ones stay unknown', () => {
  assert.equal(platformOf('InstagramBusiness'), 'instagram');
  assert.equal(platformOf('facebook_page'), 'facebook');
  assert.equal(platformOf('Twitter'), 'x');
  assert.equal(platformOf('x'), 'x');
  assert.equal(platformOf('GoogleBusinessProfile'), 'google');
  assert.equal(platformOf('Myspace'), 'other');
});

test('video length and shape are read from the file itself', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-video-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = (data: Buffer) => {
    writeFileSync(join(dir, 'v'), data);
    return probeVideo(join(dir, 'v'));
  };
  assert.deepEqual(read(sampleMp4({ seconds: 42.5 })), { container: 'mp4', duration: 42.5, width: 1080, height: 1920 });
  assert.equal(read(sampleMp4({ brand: 'qt  ' }))!.container, 'mov');
  // Phones often put the index after the video data, and store upright video sideways.
  assert.deepEqual(read(sampleMp4({ indexLast: true, turned: true, width: 1920, height: 1080 })),
    { container: 'mp4', duration: 15, width: 1080, height: 1920 });
  assert.deepEqual(read(sampleWebm({ seconds: 9 })), { container: 'webm', duration: 9, width: 1280, height: 720 });
  assert.equal(read(Buffer.from('this is not a video at all, just words')), null);
  assert.equal(read(sampleMp4().subarray(0, 60)), null);
  for (let i = 0; i < 200; i++) assert.doesNotThrow(() => read(Buffer.concat([sampleMp4().subarray(0, 24), randomBytes(300)])));
  for (let i = 0; i < 200; i++) assert.doesNotThrow(() => read(Buffer.concat([sampleWebm().subarray(0, 12), randomBytes(300)])));
});

test('uploads are judged by their contents, kept on disk, and not duplicated', async (t) => {
  const w = await world(t);
  const video = await w.add(sampleMp4(), '../../My clip!.jpg');
  assert.equal(video.kind, 'video');
  assert.equal(video.duration, 15);
  assert.equal(video.name, 'My clip.mp4');
  assert.equal((await w.add(sampleMp4(), 'again.mp4')).id, video.id);
  const photo = await w.add(await picture(1080, 1350), 'photo.png');
  assert.equal(photo.mime, 'image/jpeg');
  await assert.rejects(w.add(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.png'), /Use a JPEG/);
  assert.equal(readdirSync(mediaDir(w.dir)).length, 2, 'rejected files leave nothing behind');
  w.schedule(w.draft({ media: [video.id] }));
  assert.throws(() => deleteSocialMedia(w.db, w.dir, video.id, 't'), /not finished/);
  deleteSocialMedia(w.db, w.dir, photo.id, 't');
  assert.equal(readdirSync(mediaDir(w.dir)).length, 1);
});

const everyAccount: SocialAccount[] = (['instagram', 'facebook', 'youtube', 'tiktok', 'bluesky', 'pinterest', 'x', 'google', 'linkedin', 'threads', 'other'] as const)
  .map((platform, i) => ({ id: i + 1, name: platform, accountType: platform, platform, canPublish: true, needsReactivation: false }));
const idOf = (platform: string) => everyAccount.find((a) => a.platform === platform)!.id;
const item = (kind: SocialMedia['kind'], more: Partial<SocialMedia> = {}): SocialMedia =>
  ({ id: 1, name: 'a', mime: 'x', kind, size: 1, width: 1080, height: 1350, duration: kind === 'video' ? 30 : null, ...more });
const problemsFor = (platform: string, media: SocialMedia[], more: Partial<SocialDraft['destinations'][0]> = {}, content = 'Hello') =>
  checkPost({ content, media: media.map((_, i) => i), destinations: [{ accountId: idOf(platform), ...more }], scheduledAt: NOON + HOUR },
    everyAccount, media, NOON).problems.map((p) => p.message).join(' | ');

test('each network’s rules are checked before anything is scheduled', () => {
  const [video, image, gif] = [item('video'), item('image'), item('gif')];
  assert.equal(problemsFor('facebook', []), '');
  assert.equal(problemsFor('instagram', [video]), '');
  assert.match(problemsFor('instagram', []), /needs a picture or a video/);
  assert.equal(problemsFor('youtube', [], { youTubeTitle: 'T', youTubeCategory: 22 }), 'YouTube needs one video.');
  assert.match(problemsFor('facebook', [], {}, '  '), /needs words, a picture or a video/);
  assert.match(problemsFor('instagram', [item('video', { duration: 2 })]), /at least 3 seconds/);
  assert.match(problemsFor('facebook', [video, image]), /only attachment/);
  assert.match(problemsFor('facebook', [gif, image]), /only attachment/);
  assert.match(problemsFor('facebook', [item('video', { duration: 301 })]), /5 minutes/);
  assert.equal(problemsFor('facebook', [item('video', { duration: 300 })]), '');
  assert.match(problemsFor('bluesky', [item('video', { duration: 61 })]), /60 seconds/);
  assert.match(problemsFor('bluesky', [image, image, image, image, image]), /at most 4/);
  assert.match(problemsFor('pinterest', [video]), /does not take videos/);
  assert.match(problemsFor('linkedin', [gif]), /does not take GIFs/);
  assert.match(problemsFor('google', [video]), /does not take videos/);
  assert.match(problemsFor('youtube', [image], { youTubeTitle: 'T', youTubeCategory: 22 }), /one video/);
  assert.match(problemsFor('youtube', [video]), /needs a title.*category number/);
  assert.equal(problemsFor('youtube', [video], { youTubeTitle: 'T', youTubeCategory: 22 }), '');
  assert.match(problemsFor('tiktok', [video]), /privacy number/);
  assert.equal(problemsFor('tiktok', [video], { tikTokPrivacy: 0 }), '');
  assert.match(problemsFor('facebook', [item('video', { duration: 61 })], { isStory: true }), /3 to 60/);
  assert.match(problemsFor('facebook', [], { isStory: true }), /exactly one/);
  assert.match(problemsFor('linkedin', [image], { isStory: true }), /only on Facebook/);
  assert.match(problemsFor('instagram', [item('gif', { width: 500, height: 1000 })]), /4:5/);
  assert.match(problemsFor('facebook', [], {}, 'Hi {first_name}!'), /placeholder/);
  assert.match(problemsFor('facebook', [], { caption: 'Hi [name]' }), /placeholder/);
  assert.equal(problemsFor('other', []), '');
});

test('nothing reaches SmartPost without a connection, posting switched on, and an approved plan', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(socialStatus(w.db, w.config).accounts.length, 5);
  assert.throws(() => planPosts(w.db, [{ row: 1, draft: w.draft() }], 't', w.clock()), /posting is off/);
  saveDraft(w.db, w.draft(), 't');
  await w.tick(3 * HOUR);
  assert.equal(w.fake.state.creates, 0);
  setSocialLive(w.db, true, 't');
  const soon = planPosts(w.db, [{ row: 1, draft: w.draft({ scheduledAt: w.clock() + MINUTE }) }], 't', w.clock());
  assert.equal(soon.rows[0]!.action, 'fail');
  const plan = planPosts(w.db, [{ row: 1, draft: w.draft() }], 't', w.clock());
  await w.tick();
  assert.equal(w.fake.state.creates, 0, 'previewing sends nothing');
  applyPosts(w.db, plan.planId, 't', w.clock());
  assert.throws(() => applyPosts(w.db, plan.planId, 't', w.clock()), /already used/);
});

test('a wrong token is refused and never saved; the real token never goes to the upload address', async (t) => {
  const w = await world(t);
  await assert.rejects(connect(w.db, w.box, w.config, 'some-other-token', 't', w.clock()), /refused the token/);
  assert.equal(socialIsLive(w.db), true, 'a failed change leaves the working connection alone');
  const raw = JSON.stringify(w.db.prepare('SELECT * FROM social').all());
  assert.ok(!raw.includes(FAKE_SMARTPOST_TOKEN), 'the token is stored encrypted');
  const video = await w.add(sampleMp4(), 'a.mp4');
  w.schedule(w.draft({ media: [video.id], destinations: [{ accountId: TUBE, youTubeTitle: 'Look', youTubeCategory: 22 }] }));
  await w.tick();
  const puts = w.fake.state.requests.filter((r) => r.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0]!.authorized, false);
  const stored = [...w.fake.state.posts.values()][0]!;
  assert.deepEqual([...w.fake.state.uploads.values()][0]!.bytes, sampleMp4(), 'the video arrives byte for byte');
  assert.equal(stored.sent.destinations[0].youTubeTitle, 'Look');
  assert.equal(stored.sent.state, 'scheduled');
  assert.throws(() => loadConfig({ SHOUTFETTI_SMARTPOST_API: 'https://evil.example' }), /simulator on this computer/);
});

test('a post is scheduled once, followed until it publishes, and partial failures are shown', async (t) => {
  const w = await world(t);
  const [one] = w.schedule(w.draft({ destinations: [{ accountId: FACE }, { accountId: SKY, caption: 'Short one' }] }));
  await w.tick();
  await w.tick();
  assert.equal(w.fake.state.creates, 1);
  assert.equal(getPost(w.db, one!.postId!).state, 'scheduled');
  const remote = [...w.fake.state.posts.keys()][0]!;
  w.fake.publish(remote, [SKY]);
  await w.tick(3 * HOUR);
  const done = getPost(w.db, one!.postId!);
  assert.equal(done.state, 'partial');
  assert.equal(done.results.find((r) => r.accountId === SKY)!.error, 'The network refused it.');
  assert.match(done.results.find((r) => r.accountId === FACE)!.url, /^https:/);
});

test('the same post cannot be scheduled twice, even by running a file again', async (t) => {
  const w = await world(t);
  const rows = [w.draft(), w.draft({ content: 'Another' }), w.draft()];
  assert.deepEqual(w.schedule(...rows).map((r) => r.action), ['done', 'done', 'skip']);
  assert.deepEqual(w.schedule(...rows).map((r) => r.action), ['skip', 'skip', 'skip']);
  assert.equal(listPosts(w.db).length, 2);
});

test('an unclear answer is checked against SmartPost and never sent again by itself', async (t) => {
  const w = await world(t);
  w.fake.state.postFaults.push('accept-then-hang-up');
  const [saved] = w.schedule(w.draft());
  await w.tick();
  assert.equal(getPost(w.db, saved!.postId!).state, 'scheduled', 'it was found in the list');
  assert.equal(w.fake.state.creates, 1);

  w.fake.state.postFaults.push('hang-up');
  const [lost] = w.schedule(w.draft({ content: 'Lost one' }));
  await w.tick();
  assert.equal(getPost(w.db, lost!.postId!).state, 'unknown');
  for (let i = 0; i < 20; i++) await w.tick(10 * MINUTE);
  assert.equal(w.fake.state.creates, 2, 'never retried on its own');
  await assert.rejects(cancelPost(w.db, lost!.postId!, null, 't'), /decide/);
  setSocialLive(w.db, false, 't');
  assert.throws(() => resolvePost(w.db, lost!.postId!, 'retry', 't'), /posting is off/);
});

test('when SmartPost cannot be asked either, the post waits for a person', async (t) => {
  const w = await world(t);
  w.fake.state.postFaults.push('accept-then-hang-up');
  w.fake.state.listDown = true;
  const [saved] = w.schedule(w.draft());
  await w.tick();
  assert.equal(getPost(w.db, saved!.postId!).state, 'unknown');
  resolvePost(w.db, saved!.postId!, 'found', 't');
  for (let i = 0; i < 5; i++) await w.tick(10 * MINUTE);
  assert.equal(w.fake.state.creates, 1);
});

test('stopping mid-send leaves it unclear; stopping mid-upload starts over', async (t) => {
  const w = await world(t);
  const [a, b] = w.schedule(w.draft(), w.draft({ content: 'Two' }));
  w.db.prepare("UPDATE social_posts SET state = 'sending' WHERE id = ?").run(a!.postId!);
  w.db.prepare("UPDATE social_posts SET state = 'uploading' WHERE id = ?").run(b!.postId!);
  new Publisher({ db: w.db, config: w.config, box: w.box, clock: w.clock });
  assert.equal(getPost(w.db, a!.postId!).state, 'unknown');
  assert.equal(getPost(w.db, b!.postId!).state, 'queued');
});

test('busy answers and broken uploads wait and try again; refusals stop', async (t) => {
  const w = await world(t);
  w.fake.state.postFaults.push('busy');
  const [busy] = w.schedule(w.draft());
  await w.tick();
  await w.tick(9 * MINUTE);
  assert.equal(w.fake.state.creates, 1, 'waits as long as it was told');
  await w.tick(2 * MINUTE);
  assert.equal(getPost(w.db, busy!.postId!).state, 'scheduled');

  const video = await w.add(sampleMp4(), 'a.mp4');
  w.fake.state.uploadFaults.push(500);
  const [upload] = w.schedule(w.draft({ content: 'Video', media: [video.id], scheduledAt: w.clock() + 5 * HOUR }));
  await w.tick();
  assert.equal(getPost(w.db, upload!.postId!).state, 'queued');
  assert.equal(w.fake.state.creates, 2, 'no post until the video is there');
  await w.tick(5 * MINUTE);
  await w.tick();
  assert.equal(getPost(w.db, upload!.postId!).state, 'scheduled');

  w.fake.state.postFaults.push('reject');
  const [refused] = w.schedule(w.draft({ content: 'Refused' }));
  await w.tick();
  assert.equal(getPost(w.db, refused!.postId!).state, 'failed');
  assert.match(getPost(w.db, refused!.postId!).note, /simulator refused/);
});

test('a post whose time passed is held, and so is everything waiting when posting is switched off', async (t) => {
  const w = await world(t);
  const [late] = w.schedule(w.draft({ scheduledAt: w.clock() + HOUR }));
  await w.tick(2 * HOUR);
  assert.equal(getPost(w.db, late!.postId!).state, 'held');
  const [waiting] = w.schedule(w.draft({ content: 'Waiting' }));
  setSocialLive(w.db, false, 't');
  assert.equal(getPost(w.db, waiting!.postId!).state, 'held');
  setSocialLive(w.db, true, 't');
  await w.tick();
  assert.equal(w.fake.state.creates, 0, 'switching back on does not release them');
  await reschedule(w.db, waiting!.postId!, w.clock() + HOUR, smartpost(w.db, w.box, w.config), 't', w.clock());
  await w.tick();
  assert.equal(w.fake.state.creates, 1);
});

test('switching posting off in the middle of a send never leaves it to go out later', async (t) => {
  const w = await world(t);
  const video = await w.add(sampleMp4(), 'a.mp4');
  for (const [step, fail] of [['upload', false], ['upload', true], ['create', true]] as const) {
    setSocialLive(w.db, true, 't');
    if (fail && step === 'upload') w.fake.state.uploadFaults.push(500);
    if (fail && step === 'create') w.fake.state.postFaults.push('busy');
    const [saved] = w.schedule(w.draft({ content: `${step} ${fail}`, media: [video.id], scheduledAt: w.clock() + 20 * HOUR }));
    w.fake.state.during = (now) => {
      if (now === step) setSocialLive(w.db, false, 't');
    };
    await w.tick(20 * MINUTE);
    assert.equal(getPost(w.db, saved!.postId!).state, 'held', `${step} ${fail}`);
  }
  assert.equal(w.fake.state.posts.size, 0);
});

test('a waiting post is not sent while posting is off, and a new token holds it', async (t) => {
  const w = await world(t, { live: false });
  const video = await w.add(sampleMp4(), 'a.mp4');
  const idea = saveDraft(w.db, w.draft({ media: [video.id] }), 't');
  w.db.prepare("UPDATE social_posts SET state = 'queued' WHERE id = ?").run(idea.id);
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
  assert.equal(w.fake.state.uploads.size, 0, 'not even the video leaves this computer');
  await connect(w.db, w.box, w.config, FAKE_SMARTPOST_TOKEN, 't', w.clock());
  assert.equal(getPost(w.db, idea.id).state, 'held');
});

test('rules are checked again just before sending', async (t) => {
  const w = await world(t);
  const [saved] = w.schedule(w.draft());
  w.db.prepare("UPDATE social SET value = ? WHERE key = 'accounts'")
    .run(JSON.stringify(accounts(w.db).map((a) => ({ ...a, needsReactivation: true }))));
  await w.tick();
  assert.equal(getPost(w.db, saved!.postId!).state, 'failed');
  assert.equal(w.fake.state.creates, 0);
});

test('moving or cancelling a scheduled post changes it in SmartPost too', async (t) => {
  const w = await world(t);
  const [saved] = w.schedule(w.draft());
  await w.tick();
  const client = smartpost(w.db, w.box, w.config)!;
  const later = w.clock() + 26 * HOUR;
  await reschedule(w.db, saved!.postId!, later, client, 't', w.clock());
  assert.equal(Date.parse([...w.fake.state.posts.values()][0]!.postTime), later);
  assert.equal(w.fake.state.posts.size, 1);
  await assert.rejects(cancelPost(w.db, saved!.postId!, null, 't'), /Connect SmartPost/);
  await cancelPost(w.db, saved!.postId!, client, 't');
  assert.equal(w.fake.state.posts.size, 0);
  assert.equal(getPost(w.db, saved!.postId!).state, 'cancelled');
});

test('a restore never sends a post again', async (t) => {
  const w = await world(t);
  const dir = mkdtempSync(join(tmpdir(), 'sf-social-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_SMARTPOST_API: w.fake.url });
  const db = openDb(dir);
  const box = SecretBox.fromDataDir(dir);
  await connect(db, box, config, FAKE_SMARTPOST_TOKEN, 't', w.clock());
  setSocialLive(db, true, 't');
  const plan = planPosts(db, [{ row: 1, draft: w.draft() }], 't', w.clock());
  applyPosts(db, plan.planId, 't', w.clock());
  saveDraft(db, w.draft({ content: 'Idea' }), 't');
  const file = createBackup(db, dir, join(dir, 'backups'));
  db.close();
  restoreBackup(file, dir);
  const restored = openDb(dir);
  t.after(() => restored.close());
  assert.equal(socialIsLive(restored), false);
  assert.deepEqual(listPosts(restored).map((p) => p.state).sort(), ['cancelled', 'draft']);
  setSocialLive(restored, true, 't');
  await new Publisher({ db: restored, config, box, clock: w.clock }).tick();
  assert.equal(w.fake.state.creates, 0);
});

test('disconnecting forgets the token and holds what was waiting', async (t) => {
  const w = await world(t);
  const [saved] = w.schedule(w.draft());
  disconnect(w.db, 't');
  assert.equal(smartpost(w.db, w.box, w.config), null);
  assert.equal(getPost(w.db, saved!.postId!).state, 'held');
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
});

test('drafts can be edited and checked, and become a post once', async (t) => {
  const w = await world(t);
  const idea = saveDraft(w.db, w.draft({ destinations: [] }), 't');
  assert.match(check(w.db, idea, w.clock()).problems[0]!.message, /at least one account/);
  const better = saveDraft(w.db, w.draft({ content: 'Ready' }), 't', idea.id);
  const plan = planPosts(w.db, [{ row: 1, draft: better }], 't', w.clock());
  applyPosts(w.db, plan.planId, 't', w.clock(), idea.id);
  assert.deepEqual(listPosts(w.db).map((p) => p.state), ['queued']);
});

test('the web API protects connecting, and takes a video upload with playable ranges', async (t) => {
  const w = await world(t);
  const app = createApp(w.db, w.config, w.box, undefined, undefined, w.clock);
  const host = new URL(w.config.origin).host;
  const call = (path: string, init: RequestInit & { token?: string } = {}) =>
    app.request(path, { ...init, headers: { host, ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.headers as object) } });
  assert.equal((await call('/api/social')).status, 401);
  const reader = createToken(w.db, { name: 'r', scopes: ['read'] }).token;
  const editor = createToken(w.db, { name: 'e', scopes: ['read', 'edit'] }).token;
  const json = (token: string, method: string, body: unknown) => ({ token, method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  assert.equal((await call('/api/social', { token: reader })).status, 200);
  assert.ok(!(await (await call('/api/social', { token: reader })).text()).includes(FAKE_SMARTPOST_TOKEN));
  for (const [path, method] of [['/api/social/token', 'PUT'], ['/api/social/live', 'POST'], ['/api/social/token', 'DELETE']] as const) {
    assert.equal((await call(path, json(editor, method, { on: true, token: 'x' }))).status, 401, path);
  }
  for (const path of ['/api/social/plan', '/api/social/apply']) {
    assert.equal((await call(path, json(editor, 'POST', {}))).status, 403, path);
  }
  const video = sampleMp4({ seconds: 8 });
  assert.equal((await call('/api/social/media?name=a.mp4', { token: reader, method: 'POST', body: new Uint8Array(video) })).status, 403);
  const uploaded = await call('/api/social/media?name=a.mp4', { token: editor, method: 'POST', body: new Uint8Array(video) });
  assert.equal(uploaded.status, 201);
  const { id } = (await uploaded.json()) as { id: number };
  const whole = await call(`/api/social/media/${id}/file`, { token: reader });
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), video);
  const part = await call(`/api/social/media/${id}/file`, { token: reader, headers: { range: 'bytes=4-7' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'ftyp');
  assert.equal(part.headers.get('content-range'), `bytes 4-7/${video.length}`);
  assert.equal((await call(`/api/social/media/${id}/file`, { token: reader, headers: { range: 'bytes=999999-' } })).status, 416);
  assert.ok(existsSync(mediaDir(w.dir)));
});

test('a CSV file can be previewed, scheduled and safely run again from the command line', async (t) => {
  const w = await world(t);
  const app = createApp(w.db, w.config, w.box, undefined, undefined, w.clock);
  const { serve } = await import('@hono/node-server');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { token } = createToken(w.db, { name: 'cli', scopes: ['read', 'edit', 'send'] });
  writeFileSync(join(w.dir, 'clip.mp4'), sampleMp4());
  const when = new Date(w.clock() + 3 * HOUR).toISOString();
  writeFileSync(join(w.dir, 'posts.csv'), `when,accounts,text,media,youtube_title,youtube_category\n${when},facebook;13,Watch this,clip.mp4,Watch,22\n${when},facebook,"Hello, all",,,\n`);
  writeFileSync(join(w.dir, 'typo.csv'), `when,accounts,text\n${when},facebook,Fine\ntomorrow,facebook,Oops\n`);
  // The server only answers to its configured host name, so the host is rewritten on the way in.
  let port = 0;
  const server = await new Promise<ReturnType<typeof serve>>((done) => {
    const started = serve({
      fetch: (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set('host', new URL(w.config.origin).host);
        return app.fetch(new Request(request.url, { method: request.method, headers, body: request.body, duplex: 'half' } as RequestInit));
      },
      port: 0, hostname: '127.0.0.1',
    }, (info) => {
      port = info.port;
      setImmediate(() => done(started));
    });
  });
  t.after(() => server.close());
  const shoutfetti = async (...args: string[]) => {
    try {
      const done = await promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', 'bin/shoutfetti.js', ...args],
        { env: { ...process.env, SHOUTFETTI_URL: `http://127.0.0.1:${port}`, SHOUTFETTI_TOKEN: token, XDG_CONFIG_HOME: w.dir } });
      return { code: 0, out: done.stdout, err: done.stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, out: failed.stdout, err: failed.stderr };
    }
  };
  assert.match((await shoutfetti('social', 'accounts')).out, /instagram/);
  const typo = await shoutfetti('social', 'schedule', join(w.dir, 'typo.csv'));
  assert.equal(typo.code, 2);
  assert.match(typo.err, /Row 3/);
  const preview = await shoutfetti('social', 'schedule', join(w.dir, 'posts.csv'), '--json');
  assert.equal(preview.code, 0, preview.err);
  const { planId } = JSON.parse(preview.out);
  assert.equal(listPosts(w.db).length, 0, 'previewing schedules nothing');
  const applied = await shoutfetti('social', 'schedule', '--apply', '--plan', planId);
  assert.equal(applied.code, 0, applied.err);
  assert.equal(listPosts(w.db).length, 2);
  const again = JSON.parse((await shoutfetti('social', 'schedule', join(w.dir, 'posts.csv'), '--json')).out);
  assert.deepEqual(again.rows.map((r: { action: string }) => r.action), ['skip', 'skip']);
  assert.equal((await shoutfetti('social', 'cancel', String(listPosts(w.db)[0]!.id))).code, 0);
  assert.match((await shoutfetti('social', 'posts')).out, /cancelled/);

  // The same file format as drafts, with the made-for-kids column.
  const later = new Date(w.clock() + 50 * HOUR).toISOString();
  writeFileSync(join(w.dir, 'ideas.csv'), `when,accounts,text,media,youtube_title,youtube_category,youtube_made_for_kids\n${later},13,An idea,clip.mp4,Idea,22,no\n`);
  const before = listPosts(w.db).length;
  const look = await shoutfetti('social', 'drafts', join(w.dir, 'ideas.csv'));
  assert.equal(look.code, 0, look.err);
  assert.match(look.out, /No drafts were saved/);
  assert.equal(listPosts(w.db).length, before);
  assert.equal((await shoutfetti('social', 'drafts', join(w.dir, 'ideas.csv'), '--apply')).code, 0);
  assert.equal(listPosts(w.db).at(-1)!.destinations[0]!.youTubeMadeForKids, false);
  const drafts = await shoutfetti('social', 'schedule', '--drafts', '--json');
  assert.equal(drafts.code, 0, drafts.err);
  assert.equal((await shoutfetti('social', 'schedule', '--apply', '--plan', JSON.parse(drafts.out).planId)).code, 0);
  assert.deepEqual(listPosts(w.db).filter((p) => p.content === 'An idea').map((p) => p.state), ['queued']);
});

test('with a limit set, posts wait for room in SmartPost and go earliest first', async (t) => {
  const w = await world(t);
  setSlotLimit(w.db, 3, 't');
  const two = [{ accountId: FACE }, { accountId: SKY }];
  w.schedule(
    w.draft({ content: 'First', destinations: two, scheduledAt: w.clock() + 5 * HOUR }),
    w.draft({ content: 'Second', destinations: two, scheduledAt: w.clock() + 30 * HOUR }),
    w.draft({ content: 'Third, small', scheduledAt: w.clock() + 40 * HOUR }),
  );
  await w.tick();
  await w.tick();
  assert.equal(w.fake.state.creates, 1);
  const [, second, third] = listPosts(w.db);
  assert.equal(second!.state, 'queued');
  assert.match(second!.note, /holding/);
  // The smaller one would fit, but it waits its turn.
  assert.equal(third!.state, 'queued');
  for (let i = 0; i < 4; i++) await w.tick();
  assert.equal(w.fake.state.creates, 1);
  assert.equal(w.fake.state.uploads.size, 0);
  w.fake.publish([...w.fake.state.posts.keys()][0]!);
  for (let i = 0; i < 6; i++) await w.tick(61 * MINUTE);
  assert.equal(w.fake.state.creates, 3);
});

test('not being able to look for room sends nothing and does not use up tries', async (t) => {
  const w = await world(t);
  setSlotLimit(w.db, 10, 't');
  w.schedule(w.draft({ scheduledAt: w.clock() + 20 * HOUR }));
  w.fake.state.listDown = true;
  for (let i = 0; i < 10; i++) await w.tick(16 * MINUTE);
  assert.equal(w.fake.state.creates, 0);
  assert.equal(listPosts(w.db)[0]!.state, 'queued');
  w.fake.state.listDown = false;
  await w.tick(16 * MINUTE);
  assert.equal(listPosts(w.db)[0]!.state, 'scheduled');
});

test('the limit must be a whole number, and clearing it sends straight away', async (t) => {
  const w = await world(t);
  for (const bad of [-1, 1.5, 'lots']) assert.throws(() => setSlotLimit(w.db, bad, 't'));
  setSlotLimit(w.db, 1, 't');
  w.schedule(w.draft({ destinations: [{ accountId: FACE }, { accountId: SKY }] }));
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
  setSlotLimit(w.db, '', 't');
  await w.tick();
  assert.equal(w.fake.state.creates, 1);
});

test('many drafts are previewed, saved once, then scheduled in place of themselves', async (t) => {
  const w = await world(t, { live: false });
  const rows = [w.draft({ content: 'One' }), w.draft({ content: 'Two' }), w.draft({ content: 'One' })].map((draft, i) => ({ row: i + 1, draft }));
  assert.deepEqual(saveDrafts(w.db, rows, 't', w.clock(), false).map((r) => r.action), ['save', 'save', 'skip']);
  assert.equal(listPosts(w.db).length, 0);
  assert.deepEqual(saveDrafts(w.db, rows, 't', w.clock(), true).map((r) => r.action), ['done', 'done', 'skip']);
  assert.deepEqual(saveDrafts(w.db, rows, 't', w.clock(), true).map((r) => r.action), ['skip', 'skip', 'skip']);
  assert.equal(listPosts(w.db).length, 2);
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
  setSocialLive(w.db, true, 't');
  const plan = planDrafts(w.db, 't', w.clock());
  assert.deepEqual(plan.rows.map((r) => r.action), ['schedule', 'schedule']);
  applyPosts(w.db, plan.planId, 't', w.clock());
  assert.deepEqual(listPosts(w.db).map((p) => p.state), ['queued', 'queued']);
  assert.throws(() => planDrafts(w.db, 't', w.clock()), /no drafts/);
});

test('a draft edited after the preview is not scheduled with its old words', async (t) => {
  const w = await world(t);
  const kept = saveDraft(w.db, w.draft({ content: 'Old words' }), 't');
  const plan = planDrafts(w.db, 't', w.clock());
  saveDraft(w.db, w.draft({ content: 'New words' }), 't', kept.id);
  assert.throws(() => applyPosts(w.db, plan.planId, 't', w.clock()));
  assert.deepEqual(listPosts(w.db).map((p) => [p.state, p.content]), [['draft', 'New words']]);
});

test('YouTube’s made-for-kids answer is sent only when someone gave it', async (t) => {
  const w = await world(t);
  const video = await w.add(sampleMp4(), 'v.mp4');
  const tube = (more: object) => w.draft({ media: [video.id], destinations: [{ accountId: TUBE, youTubeTitle: 'T', youTubeCategory: 22, ...more }] });
  w.schedule(tube({ youTubeMadeForKids: false }));
  await w.tick();
  w.schedule({ ...tube({}), content: 'Another' });
  await w.tick(10_000);
  const sent = [...w.fake.state.posts.values()].map((p) => p.sent.destinations[0]);
  assert.equal(sent[0].youTubeMadeForKids, false);
  assert.ok(!('youTubeMadeForKids' in sent[1]));
});

const lists = (w: Awaited<ReturnType<typeof world>>) => w.fake.state.requests.filter((r) => r.method === 'GET' && r.path === '/v1/public/posts').length;

test('posts made in SmartPost are shown, without repeating the ones made here', async (t) => {
  const w = await world(t);
  w.schedule(w.draft({ content: 'Made here' }));
  await w.tick();
  const later = new Date(w.clock() + 5 * HOUR).toISOString();
  const theirs = w.fake.addOutside('Made over there', later, [FACE, SKY]);
  const done = w.fake.addOutside('Already out', new Date(w.clock() - HOUR).toISOString(), [FACE]);
  w.fake.publish(done);
  const before = w.fake.state.requests.length;
  const found = await outsidePosts(w.db, w.box, w.config, w.clock());
  assert.deepEqual(found.posts.map((p) => [p.content, p.state, p.ids]), [['Already out', 'published', [done]], ['Made over there', 'scheduled', [theirs]]]);
  assert.deepEqual(found.posts[1]!.destinations.map((d) => d.platform), ['facebook', 'bluesky']);
  assert.match(found.posts[0]!.destinations[0]!.url, /^https:/);
  assert.equal(found.checkedAt, w.clock());
  assert.ok(w.fake.state.requests.slice(before).every((r) => r.method === 'GET'), 'only reading');
  assert.equal(listPosts(w.db).length, 1, 'nothing is copied into the posts made here');
});

test('one post kept as one per account is shown once', async (t) => {
  const w = await world(t);
  const at = new Date(w.clock() + HOUR).toISOString();
  const ids = [w.fake.addOutside('Same words', at, [FACE]), w.fake.addOutside('Same words', at, [SKY])];
  w.fake.publish(ids[0]!);
  const found = await outsidePosts(w.db, w.box, w.config, w.clock());
  assert.deepEqual(found.posts.map((p) => [p.ids, p.destinations.length, p.state]), [[ids, 2, 'scheduled']]);
});

test('SmartPost is not asked again until the list is old, or someone asks', async (t) => {
  const w = await world(t);
  const at = new Date(w.clock() + 5 * HOUR).toISOString();
  await outsidePosts(w.db, w.box, w.config, w.clock());
  const first = lists(w);
  w.fake.addOutside('New over there', at, [FACE]);
  assert.equal((await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS - 1)).posts.length, 0);
  await outsidePosts(w.db, w.box, w.config, w.clock() + 1000, true);
  assert.equal(lists(w), first, 'the button cannot be hammered');
  assert.equal((await outsidePosts(w.db, w.box, w.config, w.clock() + 2 * MINUTE, true)).posts.length, 1);
  const second = lists(w);
  await Promise.all([1, 2, 3].map(() => outsidePosts(w.db, w.box, w.config, w.clock() + 2 * HOUR)));
  assert.equal(lists(w), second + first, 'several screens asking at once make one look');
});

test('when SmartPost cannot be read, the last list stays and says why', async (t) => {
  const w = await world(t);
  w.fake.addOutside('Kept', new Date(w.clock() + HOUR).toISOString(), [FACE]);
  await outsidePosts(w.db, w.box, w.config, w.clock());
  w.fake.state.listDown = true;
  const found = await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS);
  assert.equal(found.posts.length, 1);
  assert.match(found.problem, /SmartPost answered 503/);
  const asked = lists(w);
  await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS + MINUTE);
  assert.equal(lists(w), asked, 'a failure is not retried straight away');
  w.fake.state.listDown = false;
  assert.equal((await outsidePosts(w.db, w.box, w.config, w.clock() + 2 * FRESH_MS)).problem, '');
});

test('disconnecting or changing the token forgets SmartPost’s list', async (t) => {
  const w = await world(t);
  w.fake.addOutside('Old account', new Date(w.clock() + HOUR).toISOString(), [FACE]);
  await outsidePosts(w.db, w.box, w.config, w.clock());
  await connect(w.db, w.box, w.config, FAKE_SMARTPOST_TOKEN, 't', w.clock());
  w.fake.state.listDown = true;
  assert.deepEqual((await outsidePosts(w.db, w.box, w.config, w.clock() + 1)).posts, []);
  w.fake.state.listDown = false;
  await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS + 1);
  disconnect(w.db, 't');
  assert.deepEqual(await outsidePosts(w.db, w.box, w.config, w.clock() + 3 * FRESH_MS), { posts: [], checkedAt: null, olderLeftOut: false, problem: '' });
});

test('a long history is read from its newer end, whichever way SmartPost sorts it', async (t) => {
  const w = await world(t);
  for (const direction of [1, -1]) {
    w.fake.state.posts.clear();
    for (let i = 0; i < 420; i++) {
      const age = direction === 1 ? 420 - i : i + 1;
      w.fake.publish(w.fake.addOutside(`Age ${age}`, new Date(w.clock() - age * HOUR).toISOString(), [FACE]));
    }
    const { items, leftOut } = await smartpost(w.db, w.box, w.config)!.finished();
    assert.equal(leftOut, true);
    const texts = new Set(items.map((p) => p.content));
    assert.ok(texts.has('Age 1') && texts.has('Age 200'), `the newest are there (${direction})`);
    assert.ok(items.length <= 300, 'and the number of requests is limited');
  }
});

test('a preview’s ID can always be typed after --plan', () => {
  const db = openDb(':memory:');
  for (let i = 0; i < 600; i++) assert.match(savePlan(db, 'social', [], i, 't').planId, /^[0-9a-f]{24}$/);
  db.close();
});

test('a time from SmartPost without a zone is read as UTC', () => {
  assert.equal(remoteTime('2027-05-01T10:00:00'), Date.parse('2027-05-01T10:00:00Z'));
  assert.equal(remoteTime('2027-05-01T10:00:00.123'), Date.parse('2027-05-01T10:00:00.123Z'));
  assert.equal(remoteTime('2027-05-01T10:00:00+02:00'), Date.parse('2027-05-01T08:00:00Z'));
});

type World = Awaited<ReturnType<typeof world>>;
const clip = () => ({ type: 'video/mp4', extension: 'mp4', bytes: sampleMp4() });
const bytes = async (body: ReadableStream) => Buffer.from(await new Response(body).arrayBuffer());

/** A video post made in SmartPost, already read into the saved list. */
async function overThere(w: World, content = 'Over there', accountsFor = [FACE]) {
  const id = w.fake.addOutside(content, new Date(w.clock() + 5 * HOUR).toISOString(), accountsFor, [clip()]);
  await outsidePosts(w.db, w.box, w.config, w.clock());
  return id;
}
const puts = (w: World) => w.fake.state.requests.filter((r) => r.method === 'PUT' && r.path.startsWith('/v1/'));

test('a SmartPost video can be watched here, without its address or the token leaving the server', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  const [post] = (await outsidePosts(w.db, w.box, w.config, w.clock())).posts;
  assert.deepEqual(post!.media, [{ kind: 'video', path: `/api/social/outside/${id}/media/0` }]);
  const before = w.fake.state.requests.length;
  const whole = await outsideFile(w.db, w.box, w.config, id, 0);
  assert.equal(whole.headers['Content-Type'], 'video/mp4');
  assert.deepEqual(await bytes(whole.body), sampleMp4());
  const part = await outsideFile(w.db, w.box, w.config, id, 0, 'bytes=2-5');
  assert.equal(part.status, 206);
  assert.deepEqual(await bytes(part.body), sampleMp4().subarray(2, 6));
  assert.ok(w.fake.state.requests.slice(before).every((r) => !r.authorized));
  await assert.rejects(outsideFile(w.db, w.box, w.config, id, 1), /not available/);
  await assert.rejects(outsideFile(w.db, w.box, w.config, 9999, 0), /not available/);
});

test('an expired file address is read again, and only pictures and video are passed on', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  w.fake.state.expiredReads = 1;
  assert.equal((await outsideFile(w.db, w.box, w.config, id, 0)).status, 200);
  const page = w.fake.addOutside('Page', new Date(w.clock() + HOUR).toISOString(), [FACE], [{ type: 'text/html', extension: 'html', bytes: Buffer.from('<script>1</script>') }]);
  await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS);
  await assert.rejects(outsideFile(w.db, w.box, w.config, page, 0), /not available/);
});

test('a list saved without file addresses is read again at once', async (t) => {
  const w = await world(t);
  await overThere(w);
  w.db.prepare("UPDATE social SET value = ? WHERE key = 'outside'")
    .run(JSON.stringify({ items: [{ id: 1, content: 'x', at: w.clock(), mediaCount: 1, destinations: [] }], checkedAt: w.clock(), olderLeftOut: false }));
  const found = await outsidePosts(w.db, w.box, w.config, w.clock() + 1);
  assert.deepEqual(found.posts.map((p) => p.content), ['Over there']);
});

test('editing a SmartPost post replaces it, after a preview, and never makes a second one', async (t) => {
  const w = await world(t);
  w.fake.state.renumberOnChange = true;
  const id = await overThere(w);
  const draft = await prepareEdit(w.db, w.box, w.config, id, 't');
  assert.deepEqual([draft.content, draft.replaces, draft.destinations, draft.media.length], ['Over there', id, [{ accountId: FACE }], 1]);
  assert.equal(puts(w).length, 0, 'getting ready changes nothing');
  assert.throws(() => saveDraft(w.db, draft, 't'), /cannot be saved as a draft/);
  w.schedule(cleanDraft({ ...draft, content: 'New words' }));
  assert.equal(puts(w).length, 0);
  // While it waits, only the new version is shown, and a second change is refused.
  assert.deepEqual((await outsidePosts(w.db, w.box, w.config, w.clock())).posts, []);
  assert.match(w.schedule(cleanDraft({ ...draft, content: 'Other words' }))[0]!.reason, /not finished/);
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
  const [stored, ...more] = [...w.fake.state.posts.values()];
  assert.equal(more.length, 0);
  assert.equal(stored!.content, 'New words');
  assert.notEqual(stored!.id, id);
  const [mine] = listPosts(w.db);
  assert.deepEqual([mine!.state, mine!.remoteId, mine!.replaces], ['scheduled', stored!.id, undefined]);
  assert.deepEqual((await outsidePosts(w.db, w.box, w.config, w.clock() + FRESH_MS)).posts, []);
});

test('a refused change leaves the original, which stays on the calendar', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  const draft = await prepareEdit(w.db, w.box, w.config, id, 't');
  w.schedule(cleanDraft({ ...draft, content: 'New words' }));
  w.fake.state.putFaults.push('reject');
  await w.tick();
  assert.equal(listPosts(w.db)[0]!.state, 'failed');
  assert.match(listPosts(w.db)[0]!.note, /refused this change/);
  assert.equal(w.fake.state.posts.get(id)!.content, 'Over there');
  assert.equal(w.fake.state.creates, 0);
  assert.equal((await outsidePosts(w.db, w.box, w.config, w.clock())).posts.length, 1);
});

test('a change is not sent if the original has gone out or been removed meanwhile', async (t) => {
  for (const happens of ['published', 'removed']) {
    const w = await world(t);
    const id = await overThere(w);
    w.schedule(cleanDraft({ ...(await prepareEdit(w.db, w.box, w.config, id, 't')), content: 'New words' }));
    // It happens while the video is uploading, the longest step.
    w.fake.state.during = (step) => { if (step === 'upload') happens === 'removed' ? w.fake.state.posts.delete(id) : w.fake.publish(id); };
    await w.tick();
    assert.equal(listPosts(w.db)[0]!.state, 'failed', happens);
    assert.match(listPosts(w.db)[0]!.note, /nothing was changed/);
    assert.equal(puts(w).length, 0);
    assert.equal(w.fake.state.creates, 0);
  }
});

test('a post that has started publishing cannot be edited or cancelled', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  w.fake.publish(id);
  await assert.rejects(prepareEdit(w.db, w.box, w.config, id, 't'), /started publishing/);
  await assert.rejects(cancelOutside(w.db, w.box, w.config, id, 't'), /started publishing/);
  assert.ok(w.fake.state.posts.has(id));
});

test('a SmartPost post can be cancelled, but only one from the list', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  const unseen = w.fake.addOutside('Not read yet', new Date(w.clock() + HOUR).toISOString(), [FACE]);
  await assert.rejects(cancelOutside(w.db, w.box, w.config, unseen, 't'), /no longer in SmartPost/);
  await cancelOutside(w.db, w.box, w.config, id, 't');
  assert.deepEqual([...w.fake.state.posts.keys()], [unseen]);
  assert.deepEqual((await outsidePosts(w.db, w.box, w.config, w.clock())).posts, []);
});

test('an unclear change is not resent by itself, and "found" retires the old version', async (t) => {
  const w = await world(t);
  w.schedule(w.draft({ content: 'First words' }));
  await w.tick();
  const [first] = listPosts(w.db);
  // Only the account's words differ, which still counts as a change.
  w.schedule(cleanDraft({ ...first!, destinations: [{ accountId: FACE, caption: 'Just here' }], replaces: first!.remoteId! }));
  w.fake.state.putFaults.push('accept-then-hang-up');
  await w.tick(10_000);
  const change = listPosts(w.db).find((p) => p.replaces)!;
  assert.equal(change.state, 'unknown');
  await w.tick(HOUR / 2);
  assert.equal(puts(w).length, 1);
  resolvePost(w.db, change.id, 'found', 't');
  assert.deepEqual(listPosts(w.db).map((p) => [p.id === change.id, p.state]).sort(), [[false, 'cancelled'], [true, 'scheduled']]);
});

test('a change needs posting on, a real target and no more room in SmartPost', async (t) => {
  const w = await world(t);
  const id = await overThere(w);
  const draft = await prepareEdit(w.db, w.box, w.config, id, 't');
  assert.match(w.schedule(cleanDraft({ ...draft, replaces: 424242 }))[0]!.reason, /can no longer be changed/);
  setSlotLimit(w.db, 1, 't');
  w.schedule(cleanDraft({ ...draft, content: 'Full queue' }));
  await w.tick();
  assert.equal(w.fake.state.posts.get(w.fake.state.posts.keys().next().value!)!.content, 'Full queue');
  setSocialLive(w.db, false, 't');
  assert.throws(() => planPosts(w.db, [{ row: 1, draft }], 't', w.clock()), /posting is off/i);
});

test('a post not yet in SmartPost goes back to a draft to be edited', async (t) => {
  const w = await world(t);
  w.schedule(w.draft());
  const [post] = listPosts(w.db);
  assert.equal(unschedule(w.db, post!.id, 't').state, 'draft');
  await w.tick();
  assert.equal(w.fake.state.creates, 0);
  w.schedule(w.draft({ content: 'Again' }));
  await w.tick(10_000);
  assert.throws(() => unschedule(w.db, listPosts(w.db).find((p) => p.content === 'Again')!.id, 't'), /no longer be changed/);
});

test('drafts are never sent unless scheduling by themselves is switched on, and that needs a number', async (t) => {
  const w = await world(t);
  assert.throws(() => setAutoFill(w.db, true, 't'), /how many posts/);
  saveDraft(w.db, w.draft({ content: 'Idea' }), 't');
  setSlotLimit(w.db, 5, 't');
  for (let i = 0; i < 4; i++) await w.tick(31 * MINUTE);
  assert.equal(w.fake.state.creates, 0);
  assert.equal(listPosts(w.db)[0]!.state, 'draft');
  setAutoFill(w.db, true, 't');
  assert.equal(socialStatus(w.db, w.config).autoFill, true);
  // Without a number there is no way to tell when there is room, so it switches itself off.
  setSlotLimit(w.db, '', 't');
  assert.equal(socialStatus(w.db, w.config).autoFill, false);
});

test('with scheduling by themselves on, drafts fill the room earliest first and wait for more', async (t) => {
  const w = await world(t);
  setSlotLimit(w.db, 3, 't');
  const two = [{ accountId: FACE }, { accountId: SKY }];
  const at = (hours: number) => w.clock() + hours * HOUR;
  saveDraft(w.db, w.draft({ content: 'Third, small', scheduledAt: at(300) }), 't');
  saveDraft(w.db, w.draft({ content: 'First', destinations: two, scheduledAt: at(100) }), 't');
  saveDraft(w.db, w.draft({ content: 'Second', destinations: two, scheduledAt: at(200) }), 't');
  setAutoFill(w.db, true, 't');
  for (let i = 0; i < 4; i++) await w.tick(31 * MINUTE);
  // Two accounts used 2 of 3. The second needs 2, so it waits, and the smaller third waits behind it.
  assert.equal(w.fake.state.creates, 1);
  const states = Object.fromEntries(listPosts(w.db).map((p) => [p.content, p.state]));
  assert.deepEqual(states, { First: 'scheduled', Second: 'draft', 'Third, small': 'draft' });
  w.fake.publish([...w.fake.state.posts.keys()][0]!);
  for (let i = 0; i < 6; i++) await w.tick(31 * MINUTE);
  assert.equal(w.fake.state.creates, 3);
  assert.ok(listPosts(w.db).every((p) => p.state === 'scheduled'));
});

test('a draft that fails a check is left alone with the reason, and later drafts still go', async (t) => {
  const w = await world(t);
  setSlotLimit(w.db, 10, 't');
  saveDraft(w.db, w.draft({ content: 'Too far', scheduledAt: w.clock() + 362 * 24 * HOUR }), 't');
  saveDraft(w.db, w.draft({ content: 'Fine', scheduledAt: w.clock() + 50 * HOUR }), 't');
  saveDraft(w.db, w.draft({ content: 'Broken', destinations: [{ accountId: 999 }], scheduledAt: w.clock() + 20 * HOUR }), 't');
  setAutoFill(w.db, true, 't');
  for (let i = 0; i < 4; i++) await w.tick(31 * MINUTE);
  const posts = Object.fromEntries(listPosts(w.db).map((p) => [p.content, p]));
  assert.equal(posts.Fine!.state, 'scheduled');
  // Too far ahead for now: it waits without a complaint. The broken one says why.
  assert.equal(posts['Too far']!.state, 'draft');
  assert.equal(posts.Broken!.state, 'draft');
  assert.match(posts.Broken!.note, /Not scheduled automatically/);
});
