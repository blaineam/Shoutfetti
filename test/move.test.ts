// Moving what SmartPost holds into the accounts connected directly: matching accounts, copying files,
// scheduling the copies, and cancelling the originals only once each copy is certain.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from '../scripts/fake-smartpost.ts';
import { FAKE_YT, startFakeYoutube } from '../scripts/fake-youtube.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyMove, directFor, toJpeg, movePlan, moveIdle, refreshMove, startFinish, startPreview, xCents, youTubeTitle } from '../src/server/social/move.ts';
import { applyPosts, cleanDraft, getPost, listPosts, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, connect, setSocialLive } from '../src/server/social/settings.ts';
import { finishYoutubeLogin, saveYoutubeApp, startYoutubeLogin } from '../src/server/social/youtube-accounts.ts';
import type { SocialAccount } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOON = Date.parse('2027-03-17T17:00:00Z');
const [FACE, TUBE] = [12, 13];

async function world(t: TestContext) {
  const sp = await startFakeSmartPost();
  const yt = await startFakeYoutube();
  const dir = mkdtempSync(join(tmpdir(), 'sf-move-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_SMARTPOST_API: sp.url, SHOUTFETTI_GOOGLE_API: yt.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  yt.state.now = NOON;
  await connect(db, box, config, FAKE_SMARTPOST_TOKEN, 't', clock());
  saveYoutubeApp(db, box, { clientId: FAKE_YT.clientId, clientSecret: FAKE_YT.clientSecret }, 't');
  const url = new URL(startYoutubeLogin(db, config, clock()));
  yt.state.codes.set('good-code', url.searchParams.get('code_challenge')!);
  await finishYoutubeLogin(db, box, config, 'good-code', url.searchParams.get('state')!, clock(), 't');
  setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await sp.close(); await yt.close(); rmSync(dir, { recursive: true, force: true }); });
  const direct = accounts(db).find((a) => a.platform === 'youtube' && a.source === 'youtube')!;
  const tall = (seconds = 20) => ({ type: 'video/mp4', extension: 'mp4', bytes: sampleMp4({ seconds, width: 1080, height: 1920 }) });
  const preview = async (options = {}, at = clock()) => { startPreview(db, box, config, options, 't', at); await moveIdle(db); return movePlan(db); };
  const tick = async (advance = 1000) => { time += advance; yt.state.now = time; await publisher.tick(); };
  const settle = async (times = 8) => { for (let i = 0; i < times; i++) await tick(); };
  return { sp, yt, db, dir, config, box, clock, direct, tall, preview, tick, settle };
}

const LONG = 'Holiday view too big for one photo? Pano Owl’s guided capture has you aim at a few dots, then stitches the shots into a seamless panorama or a full 360° sphere.\n\nPano Owl: wemiller.com/apps/pano-owl/\n#travelphotography\n\nMore apps by Blaine Miller: wemiller.com/apps\n#Shorts';

test('a title is made from the first sentence and the app’s name, and fits YouTube', () => {
  assert.equal(youTubeTitle(LONG, true), 'Holiday view too big for one photo? | Pano Owl #Shorts');
  assert.equal(youTubeTitle('Just words', false), 'Just words');
  const long = youTubeTitle(`${'word '.repeat(40)}end.\n\nWise Flyer: wemiller.com/apps/wise-flyer/`, true);
  assert.ok(long.length <= 100 && long.endsWith('… | Wise Flyer #Shorts'), long);
});

test('X is billed 1.5 cents for words and 20 for a link', () => {
  assert.equal(xCents('Plain words'), 1.5);
  assert.equal(xCents('See wemiller.com/apps/pano-owl/ now'), 20);
  assert.equal(xCents('https://example.com'), 20);
});

test('the direct account is found by place, then by name, and never guessed', () => {
  const direct = (id: number, platform: SocialAccount['platform'], name: string): SocialAccount => ({ id, platform, name, accountType: platform, canPublish: true, needsReactivation: false, source: 'meta' });
  const from = (id: number, platform: SocialAccount['platform'], name: string): SocialAccount => ({ ...direct(id, platform, name), source: 'smartpost' });
  const known = [direct(1e12 + 1, 'instagram', '@apps.by.blaine'), direct(1e12 + 2, 'instagram', '@blaineamgames'), direct(1e12 + 3, 'x', '@apps_by_blaine')];
  assert.equal((directFor(known, from(5, 'x', 'whatever')) as { account: SocialAccount }).account.id, 1e12 + 3, 'the only one of its kind');
  assert.equal((directFor(known, from(6, 'instagram', 'Apps by Blaine Miller')) as { account: SocialAccount }).account.id, 1e12 + 1, 'the name contains it');
  assert.match((directFor(known, from(7, 'instagram', 'Someone else')) as { problem: string }).problem, /Several accounts/);
  assert.equal((directFor(known, from(7, 'instagram', 'Someone else'), { 7: 1e12 + 2 }) as { account: SocialAccount }).account.id, 1e12 + 2, 'said outright');
  assert.match((directFor(known, from(8, 'facebook', 'Page')) as { problem: string }).problem, /no matching account/);
});

test('a SmartPost post becomes a direct post, and the original is cancelled only after the copy is certain', async (t) => {
  const w = await world(t);
  const at = new Date(w.clock() + 3 * DAY).toISOString();
  const theirs = w.sp.addOutside(LONG, at, [TUBE], [w.tall()]);
  const already = w.sp.addOutside('Out already', new Date(w.clock() + 4 * DAY).toISOString(), [TUBE], [w.tall()]);
  w.sp.publish(already);
  const past = w.sp.addOutside('Missed', new Date(w.clock() - HOUR).toISOString(), [TUBE]);
  w.sp.publish(past);
  const requests = w.sp.state.requests.length;

  const plan = await w.preview();
  assert.equal(plan.phase, 'ready');
  assert.equal(plan.skipped, 2, 'published and past posts are left alone');
  assert.deepEqual(plan.rows.map((r) => [r.key, r.state, r.files]), [[`outside:${theirs}`, 'ready', 1]]);
  const row = plan.rows[0]!;
  assert.deepEqual(row.routes, [{ platform: 'youtube', from: 'Sunny Side TV', to: 'Fern Bakery' }]);
  assert.deepEqual(row.titles, ['Holiday view too big for one photo? | Pano Owl #Shorts']);
  assert.equal(row.draft!.destinations[0]!.youTubeShort, true, 'a tall short video is a Short');
  assert.equal(row.draft!.destinations[0]!.youTubeMadeForKids, false);
  assert.ok(w.sp.state.requests.slice(requests).every((r) => r.method === 'GET'), 'a preview only reads');
  assert.equal(listPosts(w.db).length, 0, 'and schedules nothing');
  assert.equal(w.sp.state.posts.size, 3);

  // Nothing is cancelled before there is a copy.
  assert.throws(() => startFinish(w.db, w.box, w.config, 't'), /No copy is confirmed/);
  assert.throws(() => applyMove(w.db, 'not the digest', 't', w.clock()), /changed after you looked/);
  applyMove(w.db, plan.digest, 't', w.clock());
  let now = movePlan(w.db);
  assert.equal(now.rows[0]!.state, 'copied');
  assert.equal(getPost(w.db, now.rows[0]!.postId!).state, 'queued');
  assert.throws(() => startFinish(w.db, w.box, w.config, 't'), /No copy is confirmed/, 'a copy that has not been accepted is not certain');
  assert.equal(w.sp.state.posts.size, 3);

  await w.settle();
  now = refreshMove(w.db);
  assert.equal(now.rows[0]!.state, 'confirmed', 'Shoutfetti holds it for its time');
  startFinish(w.db, w.box, w.config, 't');
  await moveIdle(w.db);
  now = movePlan(w.db);
  assert.equal(now.rows[0]!.state, 'done');
  assert.equal(w.sp.state.posts.has(theirs), false, 'cancelled in SmartPost');
  assert.equal(w.sp.state.posts.has(already), true, 'the published one is untouched');
  assert.equal(listPosts(w.db).filter((p) => p.state === 'scheduled').length, 1);
});

test('a post that cannot move says why, and is left in SmartPost', async (t) => {
  const w = await world(t);
  const at = new Date(w.clock() + 3 * DAY).toISOString();
  const noPage = w.sp.addOutside('For Facebook', at, [FACE]);
  const soon = w.sp.addOutside(LONG, new Date(w.clock() + 2 * MINUTE).toISOString(), [TUBE], [w.tall()]);
  const plan = await w.preview();
  const by = Object.fromEntries(plan.rows.map((r) => [r.key, r]));
  assert.equal(by[`outside:${noPage}`]!.state, 'problem');
  assert.match(by[`outside:${noPage}`]!.problems.join(), /no matching account connected directly/);
  assert.equal(by[`outside:${soon}`]!.state, 'problem');
  assert.match(by[`outside:${soon}`]!.problems.join(), /at least 5 minutes from now/);
  assert.throws(() => applyMove(w.db, plan.digest, 't', w.clock()), /nothing ready/);
  assert.equal(w.sp.state.posts.size, 2);
});

test('a post made here for SmartPost is pointed at the direct account, and its SmartPost copy is cancelled', async (t) => {
  const w = await world(t);
  const clip = await addSocialMedia(w.db, w.dir, 'tall.mp4', Readable.from([w.tall().bytes]), 't');
  const draft = cleanDraft({
    content: 'Mine', media: [clip.id], scheduledAt: w.clock() + 2 * DAY,
    destinations: [{ accountId: TUBE, youTubeTitle: 'My own title', youTubeCategory: 22, youTubePrivacy: 1, youTubeMadeForKids: true }],
  });
  const made = applyPosts(w.db, planPosts(w.db, [{ row: 1, draft }], 't', w.clock()).planId, 't', w.clock());
  await w.tick(); // the publisher sends it to SmartPost
  const own = made[0]!.postId!;
  const remote = [...w.sp.state.posts.keys()];
  assert.equal(getPost(w.db, own).state, 'scheduled');
  assert.equal(remote.length, 1);

  const plan = await w.preview();
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0]!.key, `own:${own}`);
  assert.equal(plan.rows[0]!.draft!.destinations[0]!.youTubeTitle, 'My own title', 'its own settings carry over');
  assert.equal(plan.rows[0]!.draft!.destinations[0]!.youTubeMadeForKids, true);
  assert.equal(plan.rows[0]!.draft!.destinations[0]!.accountId, w.direct.id);
  assert.equal(plan.rows[0]!.draft!.media[0], clip.id, 'the same file, not a second copy');

  applyMove(w.db, plan.digest, 't', w.clock());
  await w.settle();
  assert.equal(refreshMove(w.db).rows[0]!.state, 'confirmed');
  startFinish(w.db, w.box, w.config, 't');
  await moveIdle(w.db);
  assert.equal(w.sp.state.posts.size, 0);
  assert.equal(getPost(w.db, own).state, 'cancelled');
  assert.equal(listPosts(w.db).filter((p) => p.state === 'scheduled').length, 1, 'only the direct copy is left');
  // Looking again finds nothing more to move, and does not undo what was done.
  const again = await w.preview();
  assert.deepEqual(again.rows.map((r) => r.state), ['done']);
});

test('looking again never makes a second copy of one already scheduled', async (t) => {
  const w = await world(t);
  w.sp.addOutside(LONG, new Date(w.clock() + 3 * DAY).toISOString(), [TUBE], [w.tall()]);
  const first = await w.preview();
  applyMove(w.db, first.digest, 't', w.clock());
  const second = await w.preview({}, w.clock() + 2 * MINUTE);
  assert.deepEqual(second.rows.map((r) => r.state), ['copied']);
  assert.throws(() => applyMove(w.db, second.digest, 't', w.clock()), /nothing ready/);
  assert.equal(listPosts(w.db).length, 1);
});

test('a PNG becomes a JPEG for Instagram, with a see-through background made white', async () => {
  const png = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const jpeg = sharp(await toJpeg(png));
  assert.equal((await jpeg.metadata()).format, 'jpeg');
  assert.deepEqual([...(await jpeg.raw().toBuffer()).subarray(0, 3)].map((n) => n > 250), [true, true, true]);
});
