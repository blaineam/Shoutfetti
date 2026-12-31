// Release campaigns: one yes for all the posts of a version, then each waits for its stores. Nothing goes out without the yes, before
// the store has it, or after what was approved has changed.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia, deleteSocialMedia } from '../src/server/social/media.ts';
import { fillDirect, listPosts, planDrafts } from '../src/server/social/posts.ts';
import { approveRelease, cancelRelease, chooseAccount, getRelease, listReleases, LOOK_EVERY, markLive, nextRoom, runReleases, saveRelease } from '../src/server/social/releases.ts';
import { setSocialLive, write } from '../src/server/social/settings.ts';
import { atLeast, cleanGate, type Fetcher, storeVersion } from '../src/server/social/stores.ts';
import type { SocialAccount } from '../src/shared/social.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 9 in the morning in Los Angeles is 17:00 UTC in January. */
const NOON = Date.parse('2027-01-11T20:00:00Z');
const account = (id: number, platform: SocialAccount['platform'], name: string = platform): SocialAccount => ({ id, name, accountType: platform, platform, canPublish: true, needsReactivation: false });

async function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-release-'));
  const db = openDb(':memory:');
  let time = NOON;
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  write(db, 'token', 'made up');
  write(db, 'accounts', [account(1, 'x'), account(2, 'facebook'), account(3, 'instagram')]);
  setSocialLive(db, true, 't');
  const clip = await addSocialMedia(db, dir, 'c.mp4', Readable.from([sampleMp4({ seconds: 12, width: 1080, height: 1350 })]), 't');
  const tall = await addSocialMedia(db, dir, 'tall.mp4', Readable.from([sampleMp4({ seconds: 12, width: 1080, height: 1920 })]), 't');
  const post = (more = {}) => ({ key: 'news', name: 'News', platforms: ['windows'], afterDays: 0, parts: [{ network: 'x', text: 'Out now', media: [clip.id] }, { network: 'facebook', text: 'Out now, with more words', media: [clip.id] }, { network: 'instagram', text: 'Out now', media: [tall.id] }], ...more });
  const campaign = (more = {}) => ({ app: 'Demo', version: '1.2.0', gates: { windows: { store: 'github', id: 'me/demo', files: ['windows'] } }, hour: 9, timeZone: 'America/Los_Angeles', gapHours: 24, posts: [post()], ...more });
  /** A pretend GitHub: which plain and test versions exist. */
  const store = { tags: [] as string[], prerelease: [] as string[], files: ['demo-windows.zip'], asked: [] as string[], down: false };
  const fetcher: Fetcher = async (url) => {
    store.asked.push(url);
    if (store.down) return new Response('no', { status: 503 });
    return Response.json([...store.prerelease.map((tag_name) => ({ tag_name, draft: false, prerelease: true, assets: store.files.map((name) => ({ name })) })), ...store.tags.map((tag_name) => ({ tag_name, draft: false, prerelease: false, assets: store.files.map((name) => ({ name })) }))]);
  };
  const run = (at = time) => { time = at; return runReleases(db, at, fetcher); };
  const approve = (id: number) => approveRelease(db, id, getRelease(db, id, time).digest, 't', time);
  return { db, dir, clip, tall, post, campaign, store, fetcher, run, approve, clock: () => time };
}

test('nothing is scheduled without a yes, even when the store has the version', async (t) => {
  const w = await world(t);
  saveRelease(w.db, w.campaign(), 'ci', NOON);
  w.store.tags = ['v1.2.0'];
  assert.equal(await w.run(), 0);
  assert.deepEqual(listPosts(w.db), []);
  assert.deepEqual(w.store.asked, [], 'the stores are not even asked');
  // And nothing that schedules drafts by itself can see it.
  assert.equal(fillDirect(w.db, 't', NOON), 0);
  assert.throws(() => planDrafts(w.db, 't', NOON), /no drafts/);
});

test('after the yes it waits for the store, never for a test build, then goes on the calendar once', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  w.approve(id);
  w.store.prerelease = ['v1.2.0-rc.3', 'v1.2.0'];
  w.store.tags = ['v1.1.0', 'v1.2.0-rc.4'];
  assert.equal(await w.run(NOON), 0);
  assert.equal(await w.run(NOON + LOOK_EVERY), 0);
  w.store.tags = ['v1.2.0'];
  assert.equal(await w.run(NOON + LOOK_EVERY + 60_000), 0, 'not asked again before the half hour');
  assert.equal(await w.run(NOON + 2 * LOOK_EVERY + 60_000), 1);
  const made = listPosts(w.db);
  assert.equal(made.length, 2, 'one for each set of files');
  assert.ok(made.every((p) => p.state === 'queued' && p.scheduledAt === Date.parse('2027-01-12T17:00:00Z')), 'the next 9 in the morning there');
  assert.deepEqual(made.flatMap((p) => p.destinations.map((d) => [d.accountId, d.caption || p.content])).sort(), [[1, 'Out now'], [2, 'Out now, with more words'], [3, 'Out now']]);
  assert.equal(getRelease(w.db, id, w.clock()).state, 'done');
  assert.equal(await w.run(NOON + DAY), 0);
  assert.equal(listPosts(w.db).length, 2);
});

test('a release without the platform’s file does not count, and a store that cannot be read is tried again', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  w.approve(id);
  w.store.tags = ['v1.2.0'];
  w.store.files = ['demo-linux.deb'];
  assert.equal(await w.run(NOON), 0);
  w.store.down = true;
  assert.equal(await w.run(NOON + DAY), 0);
  assert.match(getRelease(w.db, id, NOON).note, /windows could not be checked: HTTP 503/);
  w.store.down = false;
  w.store.files = ['Demo-Windows-x64.zip'];
  assert.equal(await w.run(NOON + 2 * DAY), 1);
});

test('the yes covers exactly what was shown', async (t) => {
  const w = await world(t);
  const first = saveRelease(w.db, w.campaign(), 'ci', NOON);
  assert.throws(() => approveRelease(w.db, first.id, 'something else', 't', NOON), /changed while you were looking/);
  w.approve(first.id);
  // The same campaign sent again keeps the yes. A changed word loses it.
  assert.equal(saveRelease(w.db, w.campaign(), 'ci', NOON).state, 'approved');
  const changed = saveRelease(w.db, w.campaign({ posts: [w.post({ parts: [{ network: 'x', text: 'Different', media: [w.clip.id] }] })] }), 'ci', NOON);
  assert.equal(changed.id, first.id);
  assert.equal(changed.state, 'waiting');
  assert.match(changed.note, /needs a new one/);
  w.store.tags = ['v1.2.0'];
  assert.equal(await w.run(), 0);
  // Changed behind its back, in the database itself: still nothing.
  w.approve(first.id);
  w.db.prepare("UPDATE social_releases SET body = replace(body, 'Different', 'Tampered')").run();
  assert.equal(await w.run(), 0);
  assert.equal(getRelease(w.db, first.id, NOON).state, 'waiting');
  assert.deepEqual(listPosts(w.db), []);
});

test('switching posting off takes the yes back', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  w.approve(id);
  setSocialLive(w.db, false, 't');
  assert.equal(getRelease(w.db, id, NOON).state, 'waiting');
  assert.throws(() => w.approve(id), /off/);
  setSocialLive(w.db, true, 't');
  w.store.tags = ['v1.2.0'];
  assert.equal(await w.run(), 0);
  assert.deepEqual(listPosts(w.db), []);
});

test('posts of different apps are kept apart, and first posts go before follow-ups', async (t) => {
  const w = await world(t);
  const two = saveRelease(w.db, w.campaign({ posts: [w.post(), w.post({ key: 'more', name: 'More', afterDays: 1, parts: [{ network: 'x', text: 'And this', media: [w.clip.id] }] })] }), 'ci', NOON);
  const other = saveRelease(w.db, w.campaign({ app: 'Other', posts: [w.post({ parts: [{ network: 'x', text: 'Other is out', media: [w.clip.id] }] })] }), 'ci', NOON);
  w.approve(two.id);
  w.approve(other.id);
  w.store.tags = ['v1.2.0'];
  assert.equal(await w.run(), 2);
  assert.equal(getRelease(w.db, two.id, NOON).state, 'approved', 'its follow-up is not due yet');
  assert.equal(await w.run(NOON + DAY), 1);
  const times = [getRelease(w.db, two.id, NOON).made.news!.at, getRelease(w.db, other.id, NOON).made.news!.at, getRelease(w.db, two.id, NOON).made.more!.at];
  assert.deepEqual(times.map((x) => new Date(x).toISOString()), ['2027-01-12T17:00:00.000Z', '2027-01-13T17:00:00.000Z', '2027-01-14T17:00:00.000Z']);
});

test('a post keeps clear of what is already on the same accounts, and is let go once it is old news', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  const room = { hours: [9], timeZone: 'America/Los_Angeles', gapHours: 24 };
  const at = Date.parse('2027-01-12T17:00:00Z');
  w.db.prepare("INSERT INTO social_posts (workspace_id, content, media, destinations, scheduled_at, state, row_key, actor, created_at) VALUES (1, 'x', '[]', '[{\"accountId\":1}]', ?, 'queued', 'k', 't', '')").run(at + HOUR);
  assert.equal(nextRoom(w.db, room, [1], NOON, NOON + 5 * DAY), at + DAY);
  assert.equal(nextRoom(w.db, room, [2], NOON, NOON + 5 * DAY), at, 'another account is free');
  assert.equal(nextRoom(w.db, room, [1], NOON, NOON + DAY), 0);
  w.approve(id);
  markLive(w.db, id, 'windows', 'ci', NOON - 50 * DAY);
  await w.run();
  assert.match(getRelease(w.db, id, NOON).made.news!.note, /still news/);
  assert.equal(listPosts(w.db).length, 1);
});

test('a network with no account, or several, stops the yes until it is settled', async (t) => {
  const w = await world(t);
  write(w.db, 'accounts', [account(1, 'x', '@one'), account(4, 'x', '@two'), account(2, 'facebook'), account(3, 'instagram')]);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  assert.match(getRelease(w.db, id, NOON).problems.join(), /Choose which X account/);
  assert.throws(() => w.approve(id), /Choose which X account/);
  assert.throws(() => chooseAccount(w.db, id, 'x', 2, 't', NOON), /not connected/);
  const before = getRelease(w.db, id, NOON).digest;
  assert.notEqual(chooseAccount(w.db, id, 'x', 4, 't', NOON).digest, before, 'the account is part of the yes');
  w.approve(id);
  assert.throws(() => chooseAccount(w.db, id, 'x', 1, 't', NOON), /no longer waiting/);
  // The plan can name the account itself.
  const named = saveRelease(w.db, w.campaign({ version: '1.3.0', posts: [w.post({ parts: [{ network: 'x', text: 'Hi', media: [], account: 'TWO' }] })] }), 'ci', NOON);
  assert.equal(named.posts[0]!.parts[0]!.accountId, 4);
  write(w.db, 'accounts', [account(2, 'facebook')]);
  assert.match(saveRelease(w.db, w.campaign({ app: 'New' }), 'ci', NOON).problems.join(), /No X account is connected/);
});

test('a campaign can go to every account of a network, each once, and the yes covers which', async (t) => {
  const w = await world(t);
  const pages = [account(2, 'facebook', 'Page one'), account(5, 'facebook', 'Page two'), account(6, 'facebook', 'Page three')];
  write(w.db, 'accounts', [account(1, 'x'), ...pages, account(3, 'instagram')]);
  const parts = [{ network: 'x', text: 'Out now', media: [w.clip.id], account: 'all' }, { network: 'facebook', text: 'Out now', media: [w.clip.id], account: 'all' }];
  const body = w.campaign({ posts: [w.post({ parts })] });
  const { id } = saveRelease(w.db, body, 'ci', NOON);
  assert.deepEqual(getRelease(w.db, id, NOON).problems, []);
  assert.deepEqual(getRelease(w.db, id, NOON).posts[0]!.parts.map((p) => p.accountId), [1, 2, 5, 6]);
  w.approve(id);
  // The same campaign again changes nothing. One more page connected since does, so it needs a new yes.
  assert.equal(saveRelease(w.db, body, 'ci', NOON).state, 'approved');
  w.store.tags = ['v1.2.0'];
  await w.run();
  assert.deepEqual(listPosts(w.db).flatMap((p) => p.destinations.map((d) => d.accountId)).sort(), [1, 2, 5, 6]);
  const next = saveRelease(w.db, w.campaign({ version: '1.3.0', posts: [w.post({ parts })] }), 'ci', NOON);
  assert.deepEqual(chooseAccount(w.db, next.id, 'facebook', 5, 't', NOON).posts[0]!.parts.map((p) => p.accountId), [1, 5]);
  write(w.db, 'accounts', [account(1, 'x')]);
  assert.match(saveRelease(w.db, w.campaign({ app: 'New', posts: [w.post({ parts })] }), 'ci', NOON).problems.join(), /No Facebook account is connected/);
});

test('a newer version’s yes stops what is left of the older one, and a cancelled campaign stays quiet', async (t) => {
  const w = await world(t);
  const old = saveRelease(w.db, w.campaign(), 'ci', NOON);
  w.approve(old.id);
  const next = saveRelease(w.db, w.campaign({ version: '1.10.0' }), 'ci', NOON);
  assert.match(next.warnings.join(), /what is left of version 1\.2\.0/);
  w.approve(next.id);
  assert.equal(getRelease(w.db, old.id, NOON).state, 'cancelled');
  cancelRelease(w.db, next.id, 't', NOON);
  w.store.tags = ['v1.10.0'];
  assert.equal(await w.run(), 0);
  assert.throws(() => cancelRelease(w.db, next.id, 't', NOON), /already finished/);
  assert.equal(listReleases(w.db, NOON).length, 2);
});

test('files of a waiting campaign cannot be deleted', async (t) => {
  const w = await world(t);
  const { id } = saveRelease(w.db, w.campaign(), 'ci', NOON);
  assert.throws(() => deleteSocialMedia(w.db, w.dir, w.clip.id, 't'), /not finished/);
  cancelRelease(w.db, id, 't', NOON);
  deleteSocialMedia(w.db, w.dir, w.clip.id, 't');
});

test('what a campaign may hold is checked', async (t) => {
  const w = await world(t);
  const refuse = (more: object, why: RegExp) => assert.throws(() => saveRelease(w.db, w.campaign(more), 'ci', NOON), why);
  refuse({ version: '1.2.0-rc.1' }, /numbers with dots/);
  refuse({ gates: { windows: { store: 'github', id: '../../etc' } } }, /store Shoutfetti can check/);
  refuse({ gates: { windows: { store: 'http://example.com', id: 'x' } } }, /store Shoutfetti can check/);
  refuse({ timeZone: 'Mars/Base' }, /time zone/);
  refuse({ posts: [] }, /1 to 12 posts/);
  refuse({ posts: [w.post(), w.post()] }, /name of its own/);
  refuse({ posts: [w.post({ platforms: ['mac'] })] }, /wait for at least one/);
  refuse({ posts: [w.post({ parts: [{ network: 'myspace', text: 'a' }] })] }, /each network once/);
});

test('each store is read from its own page', async () => {
  const answer = (body: string, status = 200): Fetcher => async () => new Response(body, { status });
  const gate = (store: string, id: string, more = {}) => cleanGate({ store, id, ...more }, '1.2.0');
  assert.equal(await storeVersion(gate('apple', '123456789'), answer('{"results":[{"version":"1.2.0"}]}')), '1.2.0');
  assert.equal(await storeVersion(gate('apple', '123456789'), answer('{"results":[]}')), '');
  let asked = '';
  const priced = (price?: number): Fetcher => async () => Response.json({ results: [{ version: '2.0.0', price }] });
  assert.equal(await storeVersion(gate('apple', '123456789', { free: true }), priced(4.99)), '');
  assert.equal(await storeVersion(gate('apple', '123456789', { free: true }), priced()), '');
  assert.equal(await storeVersion(gate('apple', '123456789', { free: true }), priced(0)), '2.0.0');
  assert.equal(await storeVersion(gate('apple', '123456789'), priced(4.99)), '2.0.0');
  await storeVersion(gate('apple', 'com.example.demo', { mac: true }), async (url) => { asked = url; return Response.json({ results: [] }); });
  assert.match(asked, /^https:\/\/itunes\.apple\.com\/lookup\?bundleId=com\.example\.demo&country=us&entity=macSoftware/);
  assert.equal(await storeVersion(gate('play', 'com.example.demo'), answer('x [[["1.2.0"]],[[[34]]] y')), '1.2.0');
  assert.equal(await storeVersion(gate('play', 'com.example.demo'), answer('', 404)), '');
  assert.equal(await storeVersion(gate('microsoft', '9NBLGGH4NNS1'), answer('{"PackageFullName":"Me.Demo_1.1.9.0_x64__8w"},{"PackageFullName":"Me.Demo_1.2.0.0_x64__8w"}')), '1.2.0.0');
  assert.equal(await storeVersion(gate('manual', ''), answer('nothing')), '');
  assert.ok(atLeast('1.2.0.0', '1.2.0') && atLeast('1.10.0', '1.9.9') && atLeast('2.0', '1.9.9'));
  assert.ok(!atLeast('1.2.0', '1.2.1') && !atLeast('1.2', '1.2.1'));
});

test('a token that can only edit can bring a campaign, and cannot approve it', async (t) => {
  const w = await world(t);
  const config = loadConfig({ SHOUTFETTI_DATA: w.dir, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const app = createApp(w.db, config, new SecretBox(randomBytes(32)), undefined, undefined, w.clock);
  const token = (scopes: Array<'read' | 'edit' | 'send'>) => createToken(w.db, { name: scopes.join(), scopes }).token;
  const call = (as: string, method: string, path: string, body?: unknown) =>
    app.request(`/api/social/releases${path}`, { method, headers: { host: 'localhost:8787', authorization: `Bearer ${as}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const editor = token(['read', 'edit']);
  assert.equal((await call(token(['read']), 'POST', '', w.campaign())).status, 403);
  const saved = await call(editor, 'POST', '', w.campaign());
  assert.equal(saved.status, 201);
  const { id, digest } = (await saved.json()) as { id: number; digest: string };
  assert.equal((await call(editor, 'POST', `/${id}/approve`, { digest })).status, 403);
  assert.equal((await call(editor, 'POST', `/${id}/live`, { platform: 'windows' })).status, 200);
  assert.equal(await w.run(), 0, 'out in the store, and still waiting for the yes');
  assert.equal((await call(token(['read', 'send']), 'POST', `/${id}/approve`, { digest })).status, 200);
  assert.equal(await w.run(), 1);
});

test('a YouTube part carries its title and a category, so nothing is left to ask', async (t) => {
  const w = await world(t);
  write(w.db, 'accounts', [account(9, 'youtube')]);
  const parts = [{ network: 'youtube', text: 'Out now', media: [w.tall.id] }];
  const { id } = saveRelease(w.db, w.campaign({ posts: [w.post({ parts, youTubeTitle: 'Demo 1.2.0', madeForKids: false })] }), 'ci', NOON);
  assert.equal(getRelease(w.db, id, NOON).posts[0]!.youTubeCategory, 28);
  assert.deepEqual(getRelease(w.db, id, NOON).problems, []);
  const digest = getRelease(w.db, id, NOON).digest;
  saveRelease(w.db, w.campaign({ posts: [w.post({ parts, youTubeTitle: 'Demo 1.2.0', madeForKids: false, youTubeCategory: 20 })] }), 'ci', NOON);
  assert.notEqual(getRelease(w.db, id, NOON).digest, digest, 'another category needs another yes');
});
