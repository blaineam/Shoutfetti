// Instagram signed in to directly ("Instagram Login"): no Facebook Page, its own app, its own 60 day sign-in.
// Tried only against the stand-in in scripts/fake-meta.ts.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_INSTAGRAM, FAKE_META, IG_USER, PAGE, startFakeMeta } from '../scripts/fake-meta.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import {
  checkInstagram, directAccounts, disconnectInstagram, disconnectMeta, finishInstagramLogin, finishLogin, saveInstagramApp, saveMetaApp, startInstagramLogin, startLogin,
} from '../src/server/social/meta-accounts.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { Publisher } from '../src/server/social/publisher.ts';
import { accounts, setSocialLive, socialStatus, write } from '../src/server/social/settings.ts';
import type { SocialDraft } from '../src/shared/social.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOON = Date.parse('2027-03-17T17:00:00Z');

async function world(t: TestContext, { signedIn = true } = {}) {
  const meta = await startFakeMeta();
  const dir = mkdtempSync(join(tmpdir(), 'sf-iglogin-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_META_API: meta.origin, SHOUTFETTI_ORIGIN: 'http://localhost:8787' });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  let time = NOON;
  const clock = () => time;
  meta.state.now = NOON;
  const login = async (code = FAKE_INSTAGRAM.code) => {
    const state = new URL(startInstagramLogin(db, config, clock())).searchParams.get('state')!;
    return finishInstagramLogin(db, box, config, code, state, clock(), 't');
  };
  saveInstagramApp(db, box, { appId: FAKE_INSTAGRAM.appId, appSecret: FAKE_INSTAGRAM.appSecret }, 't');
  if (signedIn) {
    await login();
    setSocialLive(db, true, 't');
  }
  const publisher = new Publisher({ db, config, box, clock });
  t.after(async () => { db.close(); await meta.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (data: Buffer, name: string) => addSocialMedia(db, dir, name, Readable.from([data]), 't');
  const jpeg = () => sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#cc8844' } }).jpeg().toBuffer();
  const mine = () => directAccounts(db).find((a) => a.login === 'instagram')!;
  const draft = (more: Partial<SocialDraft> = {}): SocialDraft => cleanDraft({
    content: 'New app out today', media: [], destinations: [{ accountId: mine().id }], scheduledAt: clock() + 2 * HOUR, ...more,
  });
  const schedule = (...drafts: SocialDraft[]) => {
    const plan = planPosts(db, drafts.map((d, i) => ({ row: i + 1, draft: d })), 't', clock());
    return applyPosts(db, plan.planId, 't', clock());
  };
  const tick = async (advance = 1000) => {
    time += advance;
    meta.state.now = time;
    await publisher.tick();
  };
  const settle = async (times = 12, advance = 1000) => { for (let i = 0; i < times; i++) await tick(advance); };
  return { meta, db, dir, config, box, clock, add, jpeg, draft, schedule, tick, settle, mine, login, set: (to: number) => { time = to; meta.state.now = to; } };
}

test('Instagram signs in on its own: no Facebook Page, the code is cleaned, and the token is sealed', async (t) => {
  const w = await world(t);
  const found = w.mine();
  assert.equal(found.igId, IG_USER.id);
  assert.equal(found.pageId, '', 'no Page is involved');
  assert.equal(found.name, `@${IG_USER.username}`);
  assert.ok(found.expiresAt! > NOON + 50 * DAY, 'it lasts about 60 days');
  assert.deepEqual(accounts(w.db).filter((a) => a.source === 'meta').map((a) => [a.platform, a.name]), [['instagram', `@${IG_USER.username}`]]);
  assert.ok(!JSON.stringify(socialStatus(w.db, w.config)).includes('IG-LONG'), 'tokens are never shown');
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM social').all()).includes('IG-LONG'), 'tokens are sealed');
  const status = socialStatus(w.db, w.config).meta;
  assert.equal(status.instagram.connected, 1);
  assert.equal(status.connected, 0, 'the Facebook way is not connected');
  assert.equal(status.instagram.redirectUri, 'http://localhost:8787/api/social/instagram/callback');
  // The code Instagram sent ended in "#_"; the exchange asked for the clean one.
  const exchange = w.meta.calls.find((c) => c.path === '/oauth/access_token' && c.fields.client_id === FAKE_INSTAGRAM.appId)!;
  assert.equal(exchange.fields.code, FAKE_INSTAGRAM.code);
  assert.equal(exchange.fields.grant_type, 'authorization_code');
});

test('only a sign-in this app started, once, and soon, is accepted; a refusal changes nothing', async (t) => {
  const w = await world(t, { signedIn: false });
  await assert.rejects(finishInstagramLogin(w.db, w.box, w.config, FAKE_INSTAGRAM.code, 'guess', w.clock(), 't'), /too old or was not started/);
  const state = new URL(startInstagramLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishInstagramLogin(w.db, w.box, w.config, FAKE_INSTAGRAM.code, `${state}x`, w.clock(), 't'), /too old or was not started/);
  await assert.rejects(finishInstagramLogin(w.db, w.box, w.config, FAKE_INSTAGRAM.code, state, w.clock(), 't'), /too old or was not started/, 'a failed try uses the state up');
  const late = new URL(startInstagramLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishInstagramLogin(w.db, w.box, w.config, FAKE_INSTAGRAM.code, late, w.clock() + 11 * MINUTE, 't'), /too old/);
  const bad = new URL(startInstagramLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await assert.rejects(finishInstagramLogin(w.db, w.box, w.config, 'wrong-code', bad, w.clock(), 't'), /Invalid authorization code/);
  assert.equal(directAccounts(w.db).length, 0);
});

test('the app’s details are checked, kept when the secret is left blank, and needed before signing in', async (t) => {
  const w = await world(t, { signedIn: false });
  assert.throws(() => saveInstagramApp(w.db, w.box, { appId: 'abc', appSecret: FAKE_INSTAGRAM.appSecret }, 't'), /number of 8 to 20 digits/);
  assert.throws(() => saveInstagramApp(w.db, w.box, { appId: FAKE_INSTAGRAM.appId, appSecret: 'short' }, 't'), /32 letters/);
  saveInstagramApp(w.db, w.box, { appId: FAKE_INSTAGRAM.appId }, 't');
  assert.throws(() => saveInstagramApp(w.db, w.box, { appId: '9999999999' }, 't'), /Enter the App Secret/, 'never kept for a different app');
  disconnectInstagram(w.db, 't');
  assert.throws(() => startInstagramLogin(w.db, w.config, w.clock()), /Enter your Instagram app/);
});

test('a wrong secret is refused with what Instagram said, and nothing is connected', async (t) => {
  const w = await world(t, { signedIn: false });
  saveInstagramApp(w.db, w.box, { appId: FAKE_INSTAGRAM.appId, appSecret: 'c'.repeat(32) }, 't');
  await assert.rejects(w.login(), /Invalid client_secret/);
  assert.equal(directAccounts(w.db).length, 0);
});

test('a picture is posted through Instagram’s own address with its own token, ready ahead and published once', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [picture.id], scheduledAt: at, content: 'Hello from Instagram Login' }));
  w.set(at - 9 * MINUTE);
  await w.settle(3);
  const container = w.meta.calls.find((c) => c.path === `/${IG_USER.id}/media`)!;
  assert.equal(container.fields.caption, 'Hello from Instagram Login');
  assert.equal(container.auth, FAKE_INSTAGRAM.long, 'the Instagram token, not a Facebook one');
  w.set(at + 1000);
  await w.settle(6);
  assert.equal(w.meta.state.published.length, 1);
  assert.equal(w.meta.state.published[0]!.ig, IG_USER.id);
  assert.equal(getPost(w.db, 1).state, 'published');
});

test('a sign-in near its end is renewed before it is used, and the new one is kept', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const accountsNow = directAccounts(w.db);
  accountsNow[0]!.expiresAt = w.clock() + 3 * DAY;
  write(w.db, 'metaAccounts', accountsNow);
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [picture.id], scheduledAt: at }));
  w.set(at - 9 * MINUTE);
  await w.settle(3);
  assert.equal(w.meta.calls.filter((c) => c.path === '/refresh_access_token').length, 1);
  assert.equal(w.meta.calls.find((c) => c.path === `/${IG_USER.id}/media`)!.auth, FAKE_INSTAGRAM.renewed);
  assert.ok(w.mine().expiresAt! > w.clock() + 50 * DAY);
  w.set(at + 1000);
  await w.settle(6);
  assert.equal(w.meta.calls.filter((c) => c.path === '/refresh_access_token').length, 1, 'not renewed again while it is fresh');
  assert.equal(w.meta.state.published.length, 1);
});

test('a sign-in Instagram no longer accepts asks to be connected again, and posts nothing', async (t) => {
  const w = await world(t);
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  const at = w.clock() + 2 * HOUR;
  w.schedule(w.draft({ media: [picture.id], scheduledAt: at }));
  w.meta.state.igToken = 'SOMETHING-ELSE';
  w.set(at - 9 * MINUTE);
  await w.settle(4);
  assert.equal(w.mine().needsReactivation, true);
  assert.match(socialStatus(w.db, w.config).meta.instagram.problem, /no longer accepts/);
  assert.equal(w.meta.state.published.length, 0);
  assert.equal(socialStatus(w.db, w.config).meta.problem, '', 'the Facebook side is not blamed');
});

test('checking again notices a lost sign-in and renews one that is close to its end', async (t) => {
  const w = await world(t);
  await checkInstagram(w.db, w.box, w.config, w.clock());
  assert.equal(w.mine().needsReactivation, false);
  w.meta.state.igToken = 'SOMETHING-ELSE';
  await checkInstagram(w.db, w.box, w.config, w.clock());
  assert.equal(w.mine().needsReactivation, true);
});

test('the Facebook sign-in and this one live side by side, and neither removes the other', async (t) => {
  const w = await world(t);
  saveMetaApp(w.db, w.box, { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret }, 't');
  const state = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await finishLogin(w.db, w.box, w.config, FAKE_META.code, state, w.clock(), 't');
  // The Page, the Page's own Instagram account, and the one signed in to directly.
  assert.deepEqual(directAccounts(w.db).map((a) => [a.platform, a.name]).sort(), [['facebook', PAGE.name], ['instagram', `@${IG_USER.username}`], ['instagram', `@${PAGE.ig.username}`]].sort());
  const status = socialStatus(w.db, w.config).meta;
  assert.equal(status.connected, 2);
  assert.equal(status.instagram.connected, 1);

  disconnectMeta(w.db, 't');
  assert.deepEqual(directAccounts(w.db).map((a) => a.login), ['instagram'], 'Instagram stays when Facebook goes');
  assert.equal(socialStatus(w.db, w.config).meta.instagram.appSaved, true);
});

test('the same Instagram account found through a Page gives way to the direct sign-in, not listed twice', async (t) => {
  const w = await world(t, { signedIn: false });
  // The fake Page's Instagram account is the one that signs in directly this time.
  w.meta.state.pages = [{ ...PAGE, ig: { id: IG_USER.id, username: IG_USER.username } }];
  saveMetaApp(w.db, w.box, { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret }, 't');
  const state = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await finishLogin(w.db, w.box, w.config, FAKE_META.code, state, w.clock(), 't');
  assert.equal(directAccounts(w.db).filter((a) => a.platform === 'instagram').length, 1);
  await w.login();
  const igs = directAccounts(w.db).filter((a) => a.platform === 'instagram');
  assert.equal(igs.length, 1);
  assert.equal(igs[0]!.login, 'instagram');
  // And a Facebook sign-in afterwards does not bring the old one back.
  const again = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await finishLogin(w.db, w.box, w.config, FAKE_META.code, again, w.clock(), 't');
  assert.deepEqual(directAccounts(w.db).filter((a) => a.platform === 'instagram').map((a) => a.login), ['instagram']);
});

test('disconnecting Instagram forgets its app and sign-in, holds what was waiting, and leaves Facebook alone', async (t) => {
  const w = await world(t);
  saveMetaApp(w.db, w.box, { appId: FAKE_META.appId, appSecret: FAKE_META.appSecret }, 't');
  const state = new URL(startLogin(w.db, w.config, w.clock())).searchParams.get('state')!;
  await finishLogin(w.db, w.box, w.config, FAKE_META.code, state, w.clock(), 't');
  const picture = await w.add(await w.jpeg(), 'pic.jpg');
  w.schedule(w.draft({ media: [picture.id] }));
  disconnectInstagram(w.db, 't');
  assert.equal(directAccounts(w.db).some((a) => a.login === 'instagram'), false);
  assert.equal(directAccounts(w.db).length, 2, 'the Page and its own Instagram stay');
  assert.equal(getPost(w.db, 1).state, 'held');
  assert.equal(socialStatus(w.db, w.config).meta.instagram.appSaved, false);
});

test('Instagram sends the browser back to one address that is checked by its state, with no sign-in cookie', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t, { signedIn: false });
  const app = createApp(w.db, w.config, w.box);
  const go = (query: string) => app.request(`http://localhost:8787/api/social/instagram/callback?${query}`, { headers: { host: 'localhost:8787' } });
  await go(`code=${FAKE_INSTAGRAM.code}`);
  assert.equal(directAccounts(w.db).length, 0);
  assert.match(socialStatus(w.db, w.config).meta.instagram.problem, /too old or was not started/);
  await go('error=access_denied&state=x');
  assert.match(socialStatus(w.db, w.config).meta.instagram.problem, /did not give permission/);
  const state = new URL(startInstagramLogin(w.db, w.config, Date.now())).searchParams.get('state')!;
  // Instagram adds "#_" after the code; a browser never sends a fragment, but a stray one is tolerated.
  const done = await go(`code=${FAKE_INSTAGRAM.code}%23_&state=${state}`);
  assert.equal(done.status, 200);
  assert.match(await done.text(), /http-equiv="refresh" content="0;url=http:\/\/localhost:8787\/#\/social\/connection"/);
  assert.equal(directAccounts(w.db).length, 1);
  assert.equal(socialStatus(w.db, w.config).meta.instagram.problem, '');
  await go(`code=${FAKE_INSTAGRAM.code}&state=${state}`);
  assert.match(socialStatus(w.db, w.config).meta.instagram.problem, /too old or was not started/);
});

test('only a signed-in person with a passkey can save the app, start a login, check or disconnect', async (t) => {
  const { createApp } = await import('../src/server/app.ts');
  const w = await world(t);
  const app = createApp(w.db, w.config, w.box);
  const call = (method: string, path: string, body?: unknown) => app.request(`http://localhost:8787${path}`, {
    method, headers: { host: 'localhost:8787', origin: 'http://localhost:8787', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await call('PUT', '/api/social/instagram/app', { appId: FAKE_INSTAGRAM.appId, appSecret: FAKE_INSTAGRAM.appSecret })).status, 401);
  assert.equal((await call('POST', '/api/social/instagram/login', {})).status, 401);
  assert.equal((await call('POST', '/api/social/instagram/check', {})).status, 401);
  assert.equal((await call('DELETE', '/api/social/instagram')).status, 401);
  assert.equal(directAccounts(w.db).length, 1);
});
