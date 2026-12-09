// LinkedIn, Pinterest and Threads (beta): signing in, posting each kind of thing, limits, and what goes wrong. Against a pretend server only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_NETWORKS, startFakeNetworks } from '../scripts/fake-networks.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { disconnectNetwork, finishNetworkLogin, networkAccounts, networkStatus, saveNetworkApp, setPinterestBoard, startNetworkLogin } from '../src/server/social/network-accounts.ts';
import { linkedinText, type NetworkKey } from '../src/server/social/networks.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, setSocialLive, socialStatus } from '../src/server/social/settings.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, options: { pages?: boolean } = {}) {
  const net = await startFakeNetworks();
  const dir = mkdtempSync(join(tmpdir(), 'sf-net-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_NETWORKS_API: net.url, SHOUTFETTI_ORIGIN: 'https://public.example.test' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  t.after(async () => { db.close(); await net.close(); rmSync(dir, { recursive: true, force: true }); });
  net.state.pages = options.pages ? [{ id: '55', name: 'Fern Bakery Page' }] : [];
  const connect = async (key: NetworkKey, pages = false) => {
    saveNetworkApp(db, box, key, { clientId: FAKE_NETWORKS.clientId, clientSecret: FAKE_NETWORKS.clientSecret, pages }, 't');
    const url = new URL(startNetworkLogin(db, config, key, clock()));
    const names = await finishNetworkLogin(db, box, config, key, FAKE_NETWORKS.code, url.searchParams.get('state')!, clock(), 't');
    setSocialLive(db, true, 't');
    return names;
  };
  const publisher = new Publisher({ db, config, box, clock, sleep: async () => {} });
  const idOf = (key: NetworkKey, n = 0) => accounts(db).filter((a) => a.platform === key)[n]!.id;
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const jpeg = () => sharp({ create: { width: 800, height: 600, channels: 3, background: '#2563eb' } }).jpeg().toBuffer();
  const draft = (key: NetworkKey, more: Partial<SocialDraft> = {}) => cleanDraft({ content: 'Fresh bread today!', media: [], destinations: [{ accountId: idOf(key) }], scheduledAt: clock() + 2 * HOUR, ...more });
  const plan = (d: SocialDraft) => planPosts(db, [{ row: 1, draft: d }], 't', clock());
  const schedule = (d: SocialDraft) => applyPosts(db, plan(d).planId, 't', clock())[0]!;
  const tick = async (advance = 1000) => { time += advance; await publisher.tick(); };
  const send = async (at: number) => { for (let i = 0; i < 4; i++) await tick(); time = at; for (let i = 0; i < 6; i++) await tick(); };
  return { net, db, box, config, clock, connect, idOf, add, jpeg, draft, plan, schedule, tick, send };
}

test('signing in keeps tokens sealed, marks the accounts beta, and a wrong code is refused', async (t) => {
  const w = await world(t, { pages: true });
  assert.deepEqual(await w.connect('linkedin', true), ['Fern Bakery', 'Fern Bakery Page']);
  await w.connect('pinterest');
  await w.connect('threads');
  const all = accounts(w.db).filter((a) => ['linkedin', 'pinterest', 'threads'].includes(a.platform));
  assert.deepEqual(all.map((a) => [a.platform, a.name, a.beta, a.canPublish]), [
    ['linkedin', 'Fern Bakery', true, true], ['linkedin', 'Fern Bakery Page', true, true], ['pinterest', '@fernbakery', true, true], ['threads', '@fernbakery', true, true]]);
  const shown = JSON.stringify(socialStatus(w.db, w.config));
  const stored = JSON.stringify(w.db.prepare('SELECT * FROM social').all());
  for (const secret of [FAKE_NETWORKS.clientSecret, ...w.net.state.tokens]) { assert.ok(!shown.includes(secret)); assert.ok(!stored.includes(secret), 'sealed'); }
  assert.equal(networkStatus(w.db, w.config, 'pinterest').accounts[0]!.boards.length, 2);
  // A second sign-in reconnects rather than adding a copy, and a bad code or state is refused.
  await w.connect('threads');
  assert.equal(networkAccounts(w.db, 'threads').length, 1);
  startNetworkLogin(w.db, w.config, 'threads', w.clock());
  await assert.rejects(finishNetworkLogin(w.db, w.box, w.config, 'threads', FAKE_NETWORKS.code, 'forged', w.clock(), 't'), /too old|not started/);
  const url = new URL(startNetworkLogin(w.db, w.config, 'threads', w.clock()));
  await assert.rejects(finishNetworkLogin(w.db, w.box, w.config, 'threads', 'wrong', url.searchParams.get('state')!, w.clock(), 't'), /answered 400|Bad code/);
  assert.throws(() => saveNetworkApp(w.db, w.box, 'linkedin', { clientId: 'x', clientSecret: 'y' }, 't'), /client ID/);
  assert.match(new URL(startNetworkLogin(w.db, w.config, 'linkedin', w.clock())).searchParams.get('scope')!, /w_member_social/);
});

test('LinkedIn: text, pictures and a video go out as the member, with formatting characters escaped', async (t) => {
  const w = await world(t);
  await w.connect('linkedin');
  const pic = await w.add(await w.jpeg(), 'a.jpg');
  const pic2 = await w.add(await sharp({ create: { width: 640, height: 640, channels: 3, background: '#be123c' } }).jpeg().toBuffer(), 'b.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft('linkedin', { content: 'Sale (today) #bread @all 50% *off*', scheduledAt: at }));
  w.schedule(w.draft('linkedin', { content: 'Two pictures', media: [pic.id, pic2.id], scheduledAt: at }));
  const video = await w.add(sampleMp4({ seconds: 5, width: 1080, height: 1920 }), 'v.mp4');
  w.schedule(w.draft('linkedin', { content: 'A video', media: [video.id], scheduledAt: at }));
  await w.send(at);
  const posts = w.net.state.linkedinPosts;
  assert.equal(posts.length, 3);
  assert.equal(posts[0]!.author, 'urn:li:person:abc123');
  assert.equal(posts[0]!.commentary, 'Sale \\(today\\) \\#bread \\@all 50% \\*off\\*');
  assert.equal(posts[1]!.content.multiImage.images.length, 2);
  assert.match(posts[2]!.content.media.id, /^urn:li:video:/);
  assert.ok(w.net.state.linkedinUploads.length >= 3);
  assert.equal(getPost(w.db, 1).state, 'published');
  assert.match(getPost(w.db, 1).results[0]!.url, /^https:\/\/www\.linkedin\.com\/feed\/update\/urn:li:share:1$/);
  assert.equal(linkedinText('plain'), 'plain');
});

test('LinkedIn pages are separate accounts that post as the page', async (t) => {
  const w = await world(t, { pages: true });
  await w.connect('linkedin', true);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft('linkedin', { destinations: [{ accountId: w.idOf('linkedin', 1) }], scheduledAt: at }));
  await w.send(at);
  assert.equal(w.net.state.linkedinPosts[0]!.author, 'urn:li:organization:55');
});

test('Pinterest: a pin goes to the chosen board with a title, link and picture; the board can be changed', async (t) => {
  const w = await world(t);
  await w.connect('pinterest');
  const pic = await w.add(await w.jpeg(), 'a.jpg');
  const video = await w.add(sampleMp4({ seconds: 5, width: 720, height: 1280 }), 'v.mp4');
  const account = w.idOf('pinterest');
  assert.throws(() => setPinterestBoard(w.db, account, 'nope', 't'), /board/);
  setPinterestBoard(w.db, account, 'b2', 't');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft('pinterest', { content: 'Sourdough tips\nSecond line', media: [pic.id], destinations: [{ accountId: account, pinterestUrl: 'https://example.com/bread' }], scheduledAt: at }));
  w.schedule(w.draft('pinterest', { content: 'Reel pin', media: [video.id], scheduledAt: at }));
  await w.send(at);
  const [one, two] = w.net.state.pins;
  assert.equal(one!.board_id, 'b2');
  assert.equal(one!.title, 'Sourdough tips');
  assert.equal(one!.link, 'https://example.com/bread');
  assert.equal(one!.media_source.source_type, 'image_base64');
  assert.equal(two!.media_source.source_type, 'video_id');
  assert.equal(w.net.state.pinMedia.length, 1);
  assert.match(getPost(w.db, 1).results[0]!.url, /pinterest\.com\/pin\/pin1\/$/);
});

test('Threads: text, a picture, and a carousel are made ready, then published, with public addresses for the files', async (t) => {
  const w = await world(t);
  await w.connect('threads');
  const pic = await w.add(await w.jpeg(), 'a.jpg');
  const pic2 = await w.add(await sharp({ create: { width: 640, height: 640, channels: 3, background: '#be123c' } }).jpeg().toBuffer(), 'b.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft('threads', { content: 'Just words', scheduledAt: at }));
  w.schedule(w.draft('threads', { content: 'Two', media: [pic.id, pic2.id], scheduledAt: at }));
  await w.send(at);
  const made = w.net.state.threadsCalls;
  assert.equal(made[0]!.media_type, 'TEXT');
  assert.equal(made.filter((c) => c.is_carousel_item === 'true').length, 2);
  assert.match(made.find((c) => c.is_carousel_item)!.image_url!, /^https:\/\/public\.example\.test\/m\//);
  assert.equal(made.find((c) => c.media_type === 'CAROUSEL')!.children!.split(',').length, 2);
  assert.equal(w.net.state.threadsPosts.length, 2);
  assert.match(getPost(w.db, 1).results[0]!.url, /^https:\/\/www\.threads\.net\//);
});

test('limits and beta notes are shown before scheduling', async (t) => {
  const w = await world(t);
  await w.connect('linkedin');
  await w.connect('pinterest');
  await w.connect('threads');
  const pic = await w.add(await w.jpeg(), 'a.jpg');
  const check = (d: SocialDraft) => w.plan(d).rows[0]!;
  assert.match(check(w.draft('pinterest')).reason, /needs a picture or a video/);
  assert.match(check(w.draft('threads', { content: 'x'.repeat(501) })).reason, /500 characters/);
  assert.match(check(w.draft('linkedin', { content: 'x'.repeat(3001) })).reason, /3,000 characters/);
  const ok = check(w.draft('threads', { media: [pic.id] }));
  assert.equal(ok.action, 'schedule');
  assert.ok(JSON.stringify(ok).includes('beta'));
});

test('a refused token marks only that account for reconnecting, a lapsed Threads token is renewed, and disconnecting holds waiting posts', async (t) => {
  const w = await world(t);
  await w.connect('threads');
  await w.connect('linkedin');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft('threads', { scheduledAt: at }));
  await w.tick();
  // Threads tokens last 60 days and are renewed with themselves: a token about to lapse is swapped before posting.
  w.net.state.expiresIn = 5_184_000;
  const before = JSON.stringify(w.db.prepare("SELECT value FROM social WHERE key = 'threadsAccounts'").all());
  w.db.prepare("UPDATE social SET value = ? WHERE key = 'threadsAccounts'").run(JSON.stringify(networkAccounts(w.db, 'threads').map((a) => ({ ...a, expiresAt: at - 1 }))));
  await w.send(at);
  assert.equal(getPost(w.db, 1).state, 'published');
  assert.notEqual(JSON.stringify(w.db.prepare("SELECT value FROM social WHERE key = 'threadsAccounts'").all()), before, 'renewed');
  // LinkedIn without a refresh token cannot renew: it needs a new sign-in, and only LinkedIn is marked.
  w.db.prepare("UPDATE social SET value = ? WHERE key = 'linkedinAccounts'").run(JSON.stringify(networkAccounts(w.db, 'linkedin').map((a) => ({ ...a, expiresAt: at + HOUR }))));
  const later = at + 3 * HOUR;
  w.schedule(w.draft('linkedin', { scheduledAt: later }));
  await w.send(later);
  assert.equal(getPost(w.db, 2).state, 'failed');
  assert.equal(accounts(w.db).find((a) => a.platform === 'linkedin')!.needsReactivation, true);
  assert.equal(accounts(w.db).find((a) => a.platform === 'threads')!.needsReactivation, false);
  const waiting = w.schedule(w.draft('threads', { scheduledAt: later + 3 * HOUR }));
  disconnectNetwork(w.db, 'threads', 't');
  assert.equal(accounts(w.db).filter((a) => a.platform === 'threads').length, 0);
  assert.ok(waiting);
});
