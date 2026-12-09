// SmartPost stays supported, but a person with their own accounts connected never depends on it: its limits and errors
// cannot touch a direct post, it is not asked about when nothing is routed through it, and drafts go straight out.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from '../scripts/fake-smartpost.ts';
import { FAKE_YT, startFakeYoutube } from '../scripts/fake-youtube.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { FRESH_MS, outsidePosts, QUIET_MS } from '../src/server/social/outside.ts';
import { applyPosts, cleanDraft, fillDirect, getPost, listPosts, planPosts, saveDraft, sendThroughOwn, smartpostDrafts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, connect, setAutoFill, setSlotLimit, setSocialLive } from '../src/server/social/settings.ts';
import { finishYoutubeLogin, saveYoutubeApp, startYoutubeLogin } from '../src/server/social/youtube-accounts.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOON = Date.parse('2027-03-17T17:00:00Z');
const TUBE = 13;

async function world(t: TestContext, { direct = true } = {}) {
  const sp = await startFakeSmartPost();
  const yt = await startFakeYoutube();
  const dir = mkdtempSync(join(tmpdir(), 'sf-apart-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_SMARTPOST_API: sp.url, SHOUTFETTI_GOOGLE_API: yt.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  yt.state.now = NOON;
  await connect(db, box, config, FAKE_SMARTPOST_TOKEN, 't', clock());
  if (direct) {
    saveYoutubeApp(db, box, { clientId: FAKE_YT.clientId, clientSecret: FAKE_YT.clientSecret }, 't');
    const url = new URL(startYoutubeLogin(db, config, clock()));
    yt.state.codes.set('good-code', url.searchParams.get('code_challenge')!);
    await finishYoutubeLogin(db, box, config, 'good-code', url.searchParams.get('state')!, clock(), 't');
  }
  setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await sp.close(); await yt.close(); rmSync(dir, { recursive: true, force: true }); });
  const clip = await addSocialMedia(db, dir, 'c.mp4', Readable.from([sampleMp4({ seconds: 20, width: 1080, height: 1920 })]), 't');
  const dest = (accountId: number) => ({ accountId, youTubeTitle: 'T', youTubeMadeForKids: false, youTubeCategory: 22, youTubePrivacy: 1 });
  const draft = (accountId: number, at: number) => cleanDraft({ content: 'Words', media: [clip.id], scheduledAt: at, destinations: [dest(accountId)] });
  const schedule = (d: ReturnType<typeof draft>) => applyPosts(db, planPosts(db, [{ row: 1, draft: d }], 't', clock()).planId, 't', clock())[0]!.postId!;
  const tick = async (advance = 1000) => { time += advance; yt.state.now = time; await publisher.tick(); };
  const directAccount = () => accounts(db).find((a) => a.source === 'youtube')!;
  return { sp, yt, db, box, config, clock, clip, draft, schedule, tick, publisher, directAccount, set: (to: number) => { time = to; yt.state.now = to; } };
}

test('a SmartPost limit or outage never delays or fails a direct post', async (t) => {
  const w = await world(t);
  const own = w.schedule(w.draft(w.directAccount().id, NOON + 2 * HOUR));
  const routed = w.schedule(w.draft(TUBE, NOON + 3 * HOUR));
  // SmartPost refuses everything, as when its limit is reached.
  w.sp.state.postFaults.push('busy', 'busy', 'busy', 'busy', 'busy');
  w.sp.state.listDown = true;
  for (let i = 0; i < 6; i++) await w.tick();
  assert.equal(getPost(w.db, own).state, 'scheduled', 'accepted and held for its time');
  await w.tick(2 * HOUR);
  for (let i = 0; i < 12; i++) await w.tick(40_000);
  assert.equal(getPost(w.db, own).state, 'published', 'went out on time while SmartPost was refusing');
  assert.notEqual(getPost(w.db, routed).state, 'published');
});

test('with their own accounts and nothing routed through SmartPost, SmartPost is not asked at all', async (t) => {
  const w = await world(t);
  const own = w.schedule(w.draft(w.directAccount().id, NOON + 2 * HOUR));
  setSlotLimit(w.db, 150, 't');
  setAutoFill(w.db, true, 't');
  const before = w.sp.state.requests.length;
  for (let i = 0; i < 20; i++) await w.tick(10_000);
  assert.equal(w.sp.state.requests.length, before, 'no call to SmartPost');
  assert.ok(own);
  // Looking at its own list is rare, and a refresh pressed by hand still works.
  await outsidePosts(w.db, w.box, w.config, NOON);
  const first = w.sp.state.requests.length;
  await outsidePosts(w.db, w.box, w.config, NOON + 2 * FRESH_MS);
  assert.equal(w.sp.state.requests.length, first, 'not within the long wait');
  await outsidePosts(w.db, w.box, w.config, NOON + QUIET_MS + MINUTE);
  assert.ok(w.sp.state.requests.length > first);
});

test('without their own accounts, SmartPost is used as before', async (t) => {
  const w = await world(t, { direct: false });
  w.schedule(w.draft(TUBE, NOON + 3 * HOUR));
  const before = w.sp.state.requests.length;
  await w.tick();
  await w.tick();
  assert.ok(w.sp.state.requests.length > before);
});

test('drafts go straight to the direct accounts, whichever kind of account they name, with no SmartPost limit', async (t) => {
  const w = await world(t);
  setSlotLimit(w.db, 1, 't');
  setAutoFill(w.db, true, 't');
  saveDraft(w.db, w.draft(TUBE, NOON + 2 * DAY), 't');
  saveDraft(w.db, w.draft(w.directAccount().id, NOON + 3 * DAY), 't');
  saveDraft(w.db, w.draft(TUBE, NOON + 90 * DAY), 't');
  assert.equal(smartpostDrafts(w.db, NOON).length, 0, 'every draft has a direct stand-in');
  assert.equal(fillDirect(w.db, 't', NOON), 2, 'the two inside the window, past the one-post limit');
  const posts = listPosts(w.db);
  assert.deepEqual(posts.map((p) => p.state).sort(), ['draft', 'queued', 'queued']);
  assert.ok(posts.filter((p) => p.state === 'queued').every((p) => p.destinations[0]!.accountId === w.directAccount().id));
  const before = w.sp.state.requests.length;
  await w.tick();
  assert.equal(w.sp.state.requests.length, before);
});

test('a failed post routed through SmartPost can be sent through the own accounts', async (t) => {
  const w = await world(t);
  const failed = w.schedule(w.draft(TUBE, NOON + 3 * HOUR));
  w.db.prepare("UPDATE social_posts SET state = 'failed', source = 'smartpost' WHERE id = ?").run(failed);
  const result = sendThroughOwn(w.db, failed, 't', NOON);
  assert.equal(result.action, 'scheduled');
  assert.equal(getPost(w.db, failed).state, 'cancelled');
  const copy = getPost(w.db, result.postId);
  assert.equal(copy.state, 'queued');
  assert.equal(copy.destinations[0]!.accountId, w.directAccount().id);
  assert.equal(copy.scheduledAt, NOON + 3 * HOUR, 'keeps its time while it is still ahead');
  assert.throws(() => sendThroughOwn(w.db, result.postId, 't', NOON), /Only a failed or held/);
});
