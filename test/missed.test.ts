// A direct post whose time went by is shown as missed, can be moved to the next open time, and the owner is told.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { FAKE_YT, startFakeYoutube } from '../scripts/fake-youtube.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { saveEmailSettings, saveServer } from '../src/server/email/settings.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { missedPosts, nextSlot, noteBeat, noteStart, recentDowntime, notifyMissed, rescheduleAllMissed, rescheduleMissed } from '../src/server/social/missed.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, setSocialLive } from '../src/server/social/settings.ts';
import { finishYoutubeLogin, saveYoutubeApp, startYoutubeLogin } from '../src/server/social/youtube-accounts.ts';
import { saveWakeAddress } from '../src/server/texting/phone-wake.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext) {
  const yt = await startFakeYoutube();
  const dir = mkdtempSync(join(tmpdir(), 'sf-missed-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_GOOGLE_API: yt.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  yt.state.now = NOON;
  saveYoutubeApp(db, box, { clientId: FAKE_YT.clientId, clientSecret: FAKE_YT.clientSecret }, 't');
  const url = new URL(startYoutubeLogin(db, config, clock()));
  yt.state.codes.set('good-code', url.searchParams.get('code_challenge')!);
  await finishYoutubeLogin(db, box, config, 'good-code', url.searchParams.get('state')!, clock(), 't');
  setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await yt.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'youtube')!;
  const clip = await addSocialMedia(db, dir, 'c.mp4', Readable.from([sampleMp4({ seconds: 20, width: 1080, height: 1920 })]), 't');
  const post = (at: number) => {
    const draft = cleanDraft({ content: `At ${at}`, media: [clip.id], scheduledAt: at, destinations: [{ accountId: account.id, youTubeTitle: 'T', youTubeMadeForKids: false }] });
    return applyPosts(db, planPosts(db, [{ row: 1, draft }], 't', clock()).planId, 't', clock())[0]!.postId!;
  };
  const advance = async (to: number) => { time = to; yt.state.now = to; await publisher.tick(); };
  return { db, box, clock, account, post, advance, publisher };
}

test('a post whose time went by while Shoutfetti was off is shown as missed, then moved to the next open time', async (t) => {
  const w = await world(t);
  const at = NOON + 2 * HOUR;
  const id = w.post(at);
  await w.advance(NOON + 1000); // accepted and waiting
  assert.equal(getPost(w.db, id).state, 'scheduled');
  assert.deepEqual(missedPosts(w.db, w.clock()), []);

  // Shoutfetti was off until well after the time.
  await w.advance(at + 40 * MINUTE);
  assert.equal(getPost(w.db, id).state, 'failed');
  const [missed] = missedPosts(w.db, w.clock());
  assert.equal(missed!.id, id);
  assert.match(missed!.reason, /time passed/);
  assert.equal(missed!.suggestedAt, Math.ceil((w.clock() + 10 * MINUTE) / (5 * MINUTE)) * (5 * MINUTE));

  rescheduleMissed(w.db, id, 't', w.clock());
  const moved = getPost(w.db, id);
  assert.equal(moved.state, 'scheduled');
  assert.equal(moved.scheduledAt, missed!.suggestedAt);
  assert.deepEqual(missedPosts(w.db, w.clock()), [], 'no longer missed');
  assert.throws(() => rescheduleMissed(w.db, id, 't', w.clock()), /not missed/);
  // And it goes out at the new time.
  await w.advance(moved.scheduledAt + MINUTE);
  await w.advance(moved.scheduledAt + 2 * MINUTE);
  assert.ok(['scheduled', 'published'].includes(getPost(w.db, id).state));
  assert.notEqual(getPost(w.db, id).state, 'failed');
});

test('the next open time keeps clear of other posts on the same account, even missed ones moved together', async (t) => {
  const w = await world(t);
  const first = w.post(NOON + 2 * HOUR);
  const second = w.post(NOON + 2 * HOUR + 5 * MINUTE);
  await w.advance(NOON + 1000);
  await w.advance(NOON + 2000);
  const late = NOON + 2 * HOUR + 40 * MINUTE;
  await w.advance(late);
  await w.advance(late + 1000);
  assert.deepEqual(missedPosts(w.db, w.clock()).map((m) => m.id), [first, second]);
  const blocker = w.post(Math.ceil((w.clock() + 10 * MINUTE) / (5 * MINUTE)) * (5 * MINUTE) + 5 * MINUTE);
  const free = nextSlot(w.db, first, w.clock());
  assert.ok(Math.abs(free - getPost(w.db, blocker).scheduledAt) >= 30 * MINUTE, 'not close to the one already there');
  assert.equal(rescheduleAllMissed(w.db, 't', w.clock()), 2);
  const [a, b] = [getPost(w.db, first).scheduledAt, getPost(w.db, second).scheduledAt];
  assert.ok(Math.abs(a - b) >= 30 * MINUTE && Math.abs(a - getPost(w.db, blocker).scheduledAt) >= 30 * MINUTE);
  assert.deepEqual(missedPosts(w.db, w.clock()), []);
});

test('the owner is told once for each missed post, through the mail already set up', async (t) => {
  const w = await world(t);
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const id = w.post(NOON + 2 * HOUR);
  await w.advance(NOON + 1000);
  await w.advance(NOON + 2 * HOUR + 40 * MINUTE);
  assert.equal(await notifyMissed({ db: w.db, box: w.box, clock: w.clock }), 0, 'nothing to send with no mail set up');
  saveServer(w.db, w.box, 'smtp', { host: '127.0.0.1', port: smtp.port, security: 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password }, 't');
  saveEmailSettings(w.db, { fromAddress: 'owner@sunny.example' }, 't');
  saveWakeAddress(w.db, 'owner@example.com', 't');
  await w.advance(w.clock() + 2 * MINUTE); // the publisher's own pass tells the owner
  assert.equal(smtp.received.length, 1);
  assert.equal(smtp.received[0]!.header('subject'), 'Shoutfetti: posts were missed');
  assert.equal(await notifyMissed({ db: w.db, box: w.box, clock: () => w.clock() + 5 * MINUTE }), 0, 'only once');
  assert.ok(id);
});

test('a gap between one start and the last sign of life is kept as time Shoutfetti was off', async (t) => {
  const w = await world(t);
  noteBeat(w.db, NOON);
  noteStart(w.db, NOON + 5 * MINUTE); // an ordinary restart
  assert.deepEqual(recentDowntime(w.db, NOON + 5 * MINUTE), []);
  noteBeat(w.db, NOON + 10 * MINUTE);
  noteStart(w.db, NOON + 3 * HOUR);
  assert.deepEqual(recentDowntime(w.db, NOON + 3 * HOUR), [{ from: NOON + 10 * MINUTE, to: NOON + 3 * HOUR }]);
  assert.deepEqual(recentDowntime(w.db, NOON + 10 * 24 * HOUR), [], 'old ones are forgotten');
});
