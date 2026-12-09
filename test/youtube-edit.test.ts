// YouTube videos waiting for their time can have their title and made-for-kids answer changed, one at a time or all at once.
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
import { editVideo, setAllKids, waitingVideos } from '../src/server/social/youtube-edit.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, setSocialLive } from '../src/server/social/settings.ts';
import { finishYoutubeLogin, saveYoutubeApp, startYoutubeLogin } from '../src/server/social/youtube-accounts.ts';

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

test('a waiting video can be retitled and its kids answer changed, and the change is what gets uploaded', async (t) => {
  const w = await world(t);
  const id = w.post(NOON + 2 * HOUR);
  w.post(NOON + 3 * HOUR);
  let list = waitingVideos(w.db);
  assert.equal(list.length, 2);
  assert.equal(list[0]!.title, 'T');
  list = editVideo(w.db, id, w.account.id, { title: '  A   better title  ', madeForKids: true }, 't');
  assert.equal(list[0]!.title, 'A better title');
  assert.equal(list[0]!.madeForKids, true);
  assert.throws(() => editVideo(w.db, id, w.account.id, { title: '   ' }, 't'), /needs a title/);
  assert.throws(() => editVideo(w.db, id, w.account.id, { madeForKids: 'yes' }, 't'), /made for kids/);
  assert.equal(setAllKids(w.db, false, 't').every((v) => v.madeForKids === false), true);
  assert.equal(getPost(w.db, id).destinations[0]!.youTubeTitle, 'A better title');
  // Once it is sent it cannot be changed here.
  await w.advance(NOON + 1000);
  await w.advance(NOON + 2 * HOUR + MINUTE);
  await w.advance(NOON + 2 * HOUR + 2 * MINUTE);
  assert.throws(() => editVideo(w.db, id, w.account.id, { title: 'Too late' }, 't'), /no longer be changed/);
  assert.equal(waitingVideos(w.db).length, 1);
});
