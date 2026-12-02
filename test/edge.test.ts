// The Cloudflare Worker (edge/worker.ts) run for real against a database and the real app,
// with nothing at Cloudflare itself: D1 is stood in for by node:sqlite.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import worker, { type Env } from '../edge/worker.ts';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';
import { createApp } from '../src/server/app.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { EdgeSync } from '../src/server/edge/sync.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { saveCredentials, saveTextingSettings } from '../src/server/texting/settings.ts';
import { flyerImage } from '../src/server/flyers.ts';
import { prepareFlyer } from '../src/server/render.ts';
import { joinTextLink, makeSignupSigns } from '../src/server/texting/signup-sign.ts';
import { formatSheet, registrationSheet } from '../src/server/texting/registration.ts';
import { makeContext, setLive, testConnection } from '../src/server/texting/status.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const NOON = Date.parse('2027-03-17T17:00:00Z');

/** Cloudflare's D1 and KV, as far as the Worker uses them. */
function fakeCloudflare() {
  const sql = new DatabaseSync(':memory:');
  const statement = (text: string, values: Array<string | number | null> = []) => ({
    bind: (...next: Array<string | number | null>) => statement(text, next),
    run: async () => sql.prepare(text).run(...values),
    first: async () => (sql.prepare(text).get(...values) ?? null) as never,
    all: async () => ({ results: sql.prepare(text).all(...values) as never[] }),
  });
  const files = new Map<string, { value: ArrayBuffer; metadata: { type: string } }>();
  const env: Env = {
    DB: {
      prepare: (text: string) => statement(text) as never,
      batch: async (list) => { const out: unknown[] = []; for (const s of list as Array<{ run(): Promise<unknown> }>) out.push(await s.run()); return out; },
    },
    FILES: {
      put: async (key, value, options) => { files.set(key, { value, metadata: options.metadata }); },
      getWithMetadata: async (key) => ({ value: files.get(key)?.value ?? null, metadata: (files.get(key)?.metadata ?? null) as never }),
    },
    EDGE_KEY: KEY,
  };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${EDGE}${path}`, init), env);
  const rows = (text: string) => sql.prepare(text).all() as Array<Record<string, any>>;
  return { env, call, rows, files, sql };
}

async function world(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  const fake = await startFakeTwilio();
  const folder = mkdtempSync(join(tmpdir(), 'edge-'));
  writeFileSync(join(folder, 'edge.key'), KEY);
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_EDGE_URL: EDGE, SHOUTFETTI_TWILIO_API: fake.origin });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', forwardTo: '+12025550100', timeZones: ['America/Chicago'], secondsBetween: 1, signupOpen: true }, 't');
  saveCredentials(db, box, { accountSid: FAKE.accountSid, authToken: FAKE.authToken, number: FAKE.number }, 't');
  await testConnection(ctx, 't');
  setLive(db, config, true, true, 't');
  const cloud = fakeCloudflare();
  const edge = new EdgeSync(ctx, config, () => Date.now(), async (url, init) => cloud.call(String(url).slice(EDGE.length), init as RequestInit));
  const app = createApp(db, config, box, ctx);
  edge.attach((request) => app.fetch(request));
  t.after(async () => { await fake.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });
  const visitor = (path: string, init: RequestInit = {}) => cloud.call(path, init);
  const join_ = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    visitor('/join', { method: 'POST', body: new URLSearchParams(fields).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: EDGE, 'cf-connecting-ip': '203.0.113.7', ...headers } });
  return { fake, db, config, ctx, cloud, edge, app, visitor, join: join_ };
}

test('the app addresses customers at the Worker, and keeps its own sign-in local', async (t) => {
  const w = await world(t);
  assert.equal(w.config.publicOrigin, EDGE);
  assert.equal(w.config.origin, 'http://localhost:8787');
  assert.equal(w.config.edge?.url, EDGE);
});

test('the Worker shows nothing until the app has published its pages', async (t) => {
  const w = await world(t);
  assert.equal((await w.visitor('/join')).status, 404);
  assert.equal(await (await w.visitor('/healthz')).text(), 'ok');
  assert.ok((await w.edge.publishPages()) > 100, 'every language and page goes over');
  const page = await w.visitor('/join?lang=de');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<form method="post" action="\/join\?lang=de">/);
  assert.match(page.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal(await w.edge.publishPages(), 0, 'nothing is sent again when nothing changed');
  const french = await w.visitor('/terms', { headers: { 'accept-language': 'fr-CA,fr;q=0.9' } });
  assert.equal(french.headers.get('content-language'), 'fr');
});

test('only the app can read the queue or publish', async (t) => {
  const w = await world(t);
  assert.equal((await w.visitor('/_edge/pull')).status, 401);
  assert.equal((await w.visitor('/_edge/pull', { headers: { authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await w.visitor('/_edge/page/join:en', { method: 'PUT', body: '{}' })).status, 401);
  w.cloud.env.EDGE_KEY = undefined;
  assert.equal((await w.visitor('/_edge/pull', { headers: { authorization: `Bearer ${KEY}` } })).status, 503, 'closed until it has a key');
});

test('a sign-up made while the computer is off is applied when it is back', async (t) => {
  const w = await world(t);
  await w.edge.publishPages();
  const answer = await w.join({ sms: 'yes', phone: '(202) 555-0133', firstName: 'Ana', month: '', day: '' });
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /reply YES/);
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 1);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM signup_attempts').get()!.n, 0, 'the app has not seen it yet');
  assert.equal(w.edge.fresh(), false, 'sending waits until the queue has been read');
  await w.edge.pull();
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM signup_attempts').get()!.n, 1);
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'confirm'").get()!.n, 1);
  assert.equal(w.edge.fresh(), true);
});

test('the form is checked at the Worker: robots, strangers, typos, and floods', async (t) => {
  const w = await world(t);
  await w.edge.publishPages();
  assert.equal((await w.join({ sms: 'yes', phone: '2025550133' }, { origin: 'https://evil.example' })).status, 403);
  const robot = await w.join({ sms: 'yes', phone: '2025550133', website: 'http://spam' });
  assert.equal(robot.status, 200, 'a robot is thanked, so it learns nothing');
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0);
  assert.equal((await w.join({ phone: '2025550133' })).status, 400, 'no box ticked');
  assert.equal((await w.join({ sms: 'yes', phone: 'abc' })).status, 400, 'not a number');
  for (let i = 0; i < 3; i++) await w.join({ sms: 'yes', phone: `202555010${i}` }, { 'cf-connecting-ip': '198.51.100.9' });
  const limited = [];
  for (let i = 0; i < 6; i++) limited.push((await w.join({ sms: 'yes', phone: `202555020${i}` }, { 'cf-connecting-ip': '198.51.100.9' })).status);
  assert.ok(limited.includes(429), 'the same address is slowed down');
});

test('sign-ups stay closed while the app says they are', async (t) => {
  const w = await world(t);
  saveTextingSettings(w.db, { signupOpen: false }, 't');
  await w.edge.publishPages();
  const answer = await w.join({ sms: 'yes', phone: '2025550133' });
  assert.equal(answer.status, 400);
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0);
});

test('Twilio’s texts reach the app signed, and a forged one does not', async (t) => {
  const w = await world(t);
  await w.edge.publishPages();
  const params = { AccountSid: FAKE.accountSid, To: FAKE.number, From: '+12025550133', MessageSid: `SM${'a'.repeat(32)}`, Body: 'Do you have the red one?', NumMedia: '0' };
  const signed = w.fake.webhook(`${EDGE}/hooks/twilio/inbound`, params);
  const answer = await w.visitor('/hooks/twilio/inbound', signed);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /<Response\/>/);
  assert.equal((await w.visitor('/hooks/twilio/inbound', { method: 'POST', body: 'x=1' })).status, 403, 'no signature at all is turned away');
  const forged = w.fake.webhook(`${EDGE}/hooks/twilio/inbound`, { ...params, MessageSid: `SM${'b'.repeat(32)}`, Body: 'STOP' }, 'wrong-token');
  await w.visitor('/hooks/twilio/inbound', forged);
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 2);
  await w.edge.pull();
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0);
  const inbox = w.db.prepare('SELECT body FROM inbox').all().map((r) => r.body);
  assert.deepEqual(inbox, ['Do you have the red one?'], 'only the genuine one was applied');
});

test('pictures are held at the Worker for Twilio, under the names Twilio asks for', async (t) => {
  const w = await world(t);
  const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  await w.edge.publishPicture('abcdefgh12345678.jpg', picture, 'image/jpeg');
  const got = await w.visitor('/m/abcdefgh12345678.jpg');
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), picture);
  assert.equal((await w.visitor('/m/missing12345678.jpg')).status, 404);
  assert.equal((await w.visitor('/m/..%2Fsecret')).status, 404);
  const bad = await w.visitor('/_edge/media/abcdefgh12345678.jpg', { method: 'PUT', body: 'x', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'text/html' } });
  assert.equal(bad.status, 400, 'only pictures');
});

test('email unsubscribe works with the computer off, and is checked when it is back', async (t) => {
  const w = await world(t);
  await w.edge.publishPages();
  const link = `/u/${'A'.repeat(43)}`;
  const landing = await w.visitor(link);
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /<form method="post"><button>Unsubscribe<\/button><\/form>/);
  const done = await w.visitor(link, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(done.status, 200);
  assert.match(await done.text(), /No more email will go to this address/);
  await w.edge.pull();
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0, 'an invalid link is answered, not retried forever');
});

test('a queue the app cannot reach is not lost, and sending waits', async (t) => {
  const w = await world(t);
  await w.edge.publishPages();
  await w.join({ sms: 'yes', phone: '(202) 555-0133' });
  let down = true;
  const edge = new EdgeSync(w.ctx, w.config, () => Date.now(), async (url, init) => {
    if (down) throw new Error('offline');
    return w.cloud.call(String(url).slice(EDGE.length), init as RequestInit);
  });
  edge.attach((request) => w.app.fetch(request));
  await edge.tick();
  assert.equal(edge.fresh(), false);
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 1, 'still waiting at the Worker');
  down = false;
  t.mock.timers.tick(6000);
  await edge.tick();
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 0);
  assert.equal(edge.fresh(), true);
  t.mock.timers.tick(61_000);
  assert.equal(edge.fresh(), false, 'a long silence puts sending on hold again');
});

test('the Twilio answer sheet uses the real addresses and wording, and stays within Twilio’s limits', async (t) => {
  const w = await world(t);
  const sheet = registrationSheet(w.db, w.config);
  assert.deepEqual(sheet.problems, []);
  const field = (label: string) => sheet.campaign.find((f) => f.label.startsWith(label))!;
  assert.equal(field('Privacy Policy URL').answer, `${EDGE}/privacy`);
  assert.equal(field('Terms and Conditions URL').answer, `${EDGE}/terms`);
  assert.match(field('How do end-users').answer, new RegExp(`${EDGE}/join`));
  assert.match(field('How do end-users').answer, /I agree to receive recurring marketing text messages from Test Co/, 'the exact words on the page');
  for (const f of sheet.campaign) assert.ok(!f.note?.startsWith('TOO'), `${f.label}: ${f.note}`);
  for (const n of [1, 2]) assert.match(field(`Sample message ${n}`).answer, /Test Co.*STOP|STOP.*Test Co/s);
  assert.match(formatSheet(sheet), /=== 3\. Campaign ===/);
  const invitation = sheet.advertise[0]!.answer;
  for (const needed of ['JOIN', FAKE.number, 'msgs/month', 'Msg & data rates may apply', 'HELP', 'STOP', `${EDGE}/terms`, `${EDGE}/privacy`]) assert.ok(invitation.includes(needed), `invitation lacks ${needed}`);
  // A computer-only address cannot be given to Twilio.
  const local = registrationSheet(w.db, { ...w.config, publicOrigin: 'http://localhost:8787' });
  assert.match(local.problems.join(), /https/);
});

test('printable sign-up signs are real flyers with a scannable code, and the text code fills in JOIN', async (t) => {
  const w = await world(t);
  assert.equal(joinTextLink('+12025550133'), 'sms:+12025550133?&body=JOIN');
  const signs = await makeSignupSigns(w.db, w.config, 't');
  assert.equal(signs.length, 2);
  for (const sign of signs) {
    const texts = sign.doc.elements.flatMap((e) => (e.type === 'text' ? e.parts.map((p) => (p.type === 'text' ? p.text : '')) : []));
    const all = texts.join(' ');
    // What Twilio's reviewers look for on marketing material.
    assert.match(all, /Test Co/, 'who is sending');
    assert.match(all, /promotions/, 'what the code is for');
    assert.match(all, /Up to \d+ messages per month/, 'how often');
    assert.match(all, /Msg & data rates may apply/);
    assert.match(all, /STOP/);
    assert.match(all, new RegExp(`${EDGE}/terms`));
    assert.equal(prepareFlyer(w.db, sign.doc, {}).problems.length, 0, 'nothing is broken');
    assert.ok((await flyerImage(w.db, sign.doc, null, 'preview')).length > 5000);
    const code = sign.doc.elements.find((e) => e.type === 'photo');
    assert.ok(code && code.type === 'photo' && code.mediaId, 'the code is a photo in the library');
  }
  assert.ok(JSON.stringify(signs[1]!.doc).includes(FAKE.number), 'the text sign names the number');
});
