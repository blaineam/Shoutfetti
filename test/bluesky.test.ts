// Posting straight to Bluesky: signing in with an app password, pictures and links, and what goes wrong.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_BSKY, startFakeBluesky } from '../scripts/fake-bluesky.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { linkFacets } from '../src/server/social/bluesky.ts';
import { blueskyStatus, connectBluesky, disconnectBluesky } from '../src/server/social/bluesky-accounts.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext) {
  const bsky = await startFakeBluesky();
  const dir = mkdtempSync(join(tmpdir(), 'sf-bsky-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_BLUESKY_API: bsky.url });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  await connectBluesky(db, box, config, { handle: `@${FAKE_BSKY.handle}`, appPassword: FAKE_BSKY.password }, 't');
  setSocialLive(db, true, 't');
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  t.after(async () => { db.close(); await bsky.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = accounts(db).find((a) => a.platform === 'bluesky')!;
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const draft = (more: Partial<SocialDraft> = {}) => cleanDraft({ content: 'Fresh bread today!', media: [], destinations: [{ accountId: account.id }], scheduledAt: clock() + 2 * HOUR, ...more });
  const schedule = (d: SocialDraft) => applyPosts(db, planPosts(db, [{ row: 1, draft: d }], 't', clock()).planId, 't', clock())[0]!;
  const tick = async (advance = 1000) => { time += advance; await publisher.tick(); };
  return { bsky, db, box, config, clock, account, add, draft, schedule, tick, set: (to: number) => { time = to; } };
}

test('signing in checks the handle and app password, and the password is never shown or kept in the clear', async (t) => {
  const w = await world(t);
  assert.deepEqual(accounts(w.db).filter((a) => a.platform === 'bluesky').map((a) => [a.name, a.source, a.canPublish]), [[`@${FAKE_BSKY.handle}`, 'bluesky', true]]);
  assert.ok(!JSON.stringify(socialStatus(w.db, w.config)).includes(FAKE_BSKY.password));
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM social').all()).includes(FAKE_BSKY.password), 'sealed');
  await assert.rejects(connectBluesky(w.db, w.box, w.config, { handle: FAKE_BSKY.handle, appPassword: 'aaaa-bbbb-cccc-dddd' }, 't'), /answered 401|no longer accepts|Invalid/);
  await assert.rejects(connectBluesky(w.db, w.box, w.config, { handle: 'nonsense', appPassword: FAKE_BSKY.password }, 't'), /handle/);
  await assert.rejects(connectBluesky(w.db, w.box, w.config, { handle: FAKE_BSKY.handle, appPassword: 'my main password' }, 't'), /app password/);
  assert.equal(blueskyStatus(w.db).accounts.length, 1, 'signing in again does not add a second');
});

test('a post goes out at its time with its pictures made small enough and its links made into links', async (t) => {
  const w = await world(t);
  const big = await w.add(await sharp({ create: { width: 3000, height: 3000, channels: 3, background: '#c026d3' } }).png().toBuffer(), 'big.png');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ content: 'Naïve café ☕ see https://example.com/apps now.', media: [big.id], scheduledAt: at }));
  await w.tick();
  assert.equal(w.bsky.state.posts.length, 0, 'held until its time');
  w.set(at);
  await w.tick();
  await w.tick();
  assert.equal(w.bsky.state.posts.length, 1);
  const post = w.bsky.state.posts[0]!;
  assert.equal(post.images, 1);
  assert.ok(w.bsky.state.blobs[0]! <= 950_000);
  const facet = post.facets[0];
  const bytes = Buffer.from(post.text);
  assert.equal(bytes.subarray(facet.index.byteStart, facet.index.byteEnd).toString(), 'https://example.com/apps');
  assert.equal(getPost(w.db, 1).state, 'published');
  assert.match(getPost(w.db, 1).results[0]!.url, /^https:\/\/bsky\.app\/profile\/fern\.bsky\.social\/post\/3k1$/);
});

test('what Bluesky does not take is refused before it is scheduled', async (t) => {
  const w = await world(t);
  const video = await w.add(sampleMp4({ seconds: 10, width: 1080, height: 1920 }), 'v.mp4');
  const check = (d: SocialDraft) => planPosts(w.db, [{ row: 1, draft: d }], 't', w.clock()).rows[0]!;
  assert.match(check(w.draft({ media: [video.id] })).reason, /pictures only/);
  assert.match(check(w.draft({ content: 'x'.repeat(301) })).reason, /300 characters/);
  assert.equal(check(w.draft({ content: 'é'.repeat(300) })).action, 'schedule');
  assert.deepEqual(linkFacets('no links here'), []);
});

test('a refused sign-in marks the account for reconnecting, and disconnecting holds what was waiting', async (t) => {
  const w = await world(t);
  w.schedule(w.draft({ scheduledAt: w.clock() + 2 * HOUR }));
  await w.tick();
  w.bsky.state.password = 'changed-in-bluesky';
  w.set(w.clock() + 2 * HOUR);
  await w.tick();
  await w.tick();
  assert.equal(getPost(w.db, 1).state, 'failed');
  assert.equal(accounts(w.db).find((a) => a.platform === 'bluesky')!.needsReactivation, true);
  const second = w.schedule(w.draft({ scheduledAt: w.clock() + 3 * HOUR }));
  disconnectBluesky(w.db, 't');
  assert.equal(accounts(w.db).filter((a) => a.platform === 'bluesky').length, 0);
  assert.ok(second);
});
