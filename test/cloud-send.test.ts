// Sending from the Cloudflare Worker, end to end: this computer's app (CloudSender, EdgeSync, Sender),
// the Worker's own code (edge/), a stand-in for D1, and the pretend Twilio.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { runSender } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { CloudSender } from '../src/server/edge/cloud.ts';
import { EdgeSync } from '../src/server/edge/sync.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { controlRun, resolveUnknown, startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveCredentials, saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, testConnection, textingStatus } from '../src/server/texting/status.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const NOON = Date.parse('2027-03-17T17:00:00Z'); // 12:00 in Chicago
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';
const sleep = async () => {};
/** Node's fetch, but refusing what Cloudflare's runtime refuses, so a test cannot pass where the real Worker would fail. */
const workersFetch: typeof fetch = async (input, init) => {
  if (init?.redirect === 'error') throw new TypeError("Invalid redirect value, must be one of 'follow' or 'manual' (the Workers runtime has no 'error')");
  return fetch(input, init);
};

async function world(t: TestContext, options: { cloud?: boolean } = {}) {
  // A test may make several worlds; they share one clock, set back to noon each time.
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const twilio = await startFakeTwilio();
  const folder = mkdtempSync(join(tmpdir(), 'cloud-'));
  writeFileSync(join(folder, 'edge.key'), KEY);
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_EDGE_URL: EDGE, SHOUTFETTI_TWILIO_API: twilio.origin });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, {
    contactEmail: 'owner@example.com', forwardTo: '+12025550100', timeZones: ['America/Chicago'], secondsBetween: 1,
    cloudSending: options.cloud ?? true,
  }, 't');
  saveCredentials(db, box, { accountSid: FAKE.accountSid, authToken: FAKE.authToken, number: FAKE.number }, 't');
  await testConnection(ctx, 't');
  setLive(db, config, true, true, 't');
  const worker = fakeCloudflare(EDGE, KEY, { TWILIO_API: twilio.origin });
  const edge = new EdgeSync(ctx, config, () => Date.now(), async (url, init) => worker.call(String(url).slice(EDGE.length), init as RequestInit));
  const cloud = new CloudSender(ctx, edge, () => Date.now());
  const local = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  edge.attach((request) => app.fetch(request));
  t.after(async () => { await twilio.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });

  const advance = (ms: number) => t.mock.timers.tick(ms);
  const person = (firstName: string, phone: string) => {
    const c = createContact(db, { firstName, phone }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!', sendOptions = {}) => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }] }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, sendOptions, 't', Date.now());
  };
  /** The Worker's once-a-minute run. */
  const cron = () => runSender(worker.env, { sleep, fetch: workersFetch });
  /** This computer connecting: read the Worker's queue, then every step the cloud sender has. */
  const connect = async (times = 8) => {
    for (let i = 0; i < times; i++) {
      advance(31_000);
      await edge.pull();
      await cloud.tick();
    }
  };
  const runs = () => db.prepare('SELECT * FROM runs ORDER BY id').all();
  const outbox = () => db.prepare("SELECT to_phone, status, reason, sid FROM outbox WHERE kind = 'campaign' ORDER BY id").all();
  return { twilio, db, config, ctx, worker, edge, cloud, local, app, advance, person, send, cron, connect, runs, outbox };
}

test('turning it on gives the Worker the sign-in and rules, and shows ready', async (t) => {
  const w = await world(t);
  await w.connect(2);
  const status = textingStatus(w.db, w.config);
  assert.deepEqual([status.cloud.available, status.cloud.ready, status.cloud.problem], [true, true, '']);
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'sender'").length, 1);
  assert.ok(!JSON.stringify(w.worker.rows('SELECT * FROM meta')).includes(FAKE.authToken), 'sealed, not readable');
});

test('without a Worker that can send, or with it switched off, this computer sends', async (t) => {
  const off = await world(t, { cloud: false });
  off.person('Ana', ANA);
  off.send();
  assert.equal(off.runs()[0]!.cloud, '');

  const early = await world(t); // switched on, but the Worker has not been given the rules yet
  early.person('Ana', ANA);
  early.send();
  assert.equal(early.runs()[0]!.cloud, '', 'not ready, so it is sent from here');
  for (let i = 0; i < 4; i++) { await early.local.tick(); early.advance(1100); }
  assert.equal(early.twilio.sends.length, 1);
});

test('an approved send is handed over, and this computer does not send it', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO); w.person('Cy', CY);
  w.send('Spring sale this week');
  assert.equal(w.runs()[0]!.cloud, 'pending');
  for (let i = 0; i < 5; i++) { await w.local.tick(); w.advance(1100); }
  assert.equal(w.twilio.sends.length, 0, 'the computer leaves a handed-over send alone');
  await w.connect(3);
  assert.equal(w.runs()[0]!.cloud, 'active');
  assert.equal(w.worker.rows('SELECT * FROM sends').length, 3);
  assert.ok(!JSON.stringify(w.worker.rows('SELECT payload FROM sends')).includes('Spring sale'), 'the message is sealed on the Worker');
});

test('the Worker sends while this computer is off, and History catches up when it is back', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO); w.person('Cy', CY);
  w.send('Spring sale this week');
  await w.connect(3);

  // From here this computer does nothing at all: only the Worker's own clock runs.
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 3 });
  assert.deepEqual(w.twilio.sends.map((s) => s.to), [ANA, BO, CY]);
  assert.equal(w.twilio.sends[0]!.body.startsWith('Spring sale this week'), true);
  assert.ok(w.outbox().every((r) => r.status === 'queued'), 'the computer has not heard yet');

  // It wakes up and collects.
  await w.connect(2);
  assert.deepEqual(w.outbox().map((r) => r.status), ['sent', 'sent', 'sent']);
  assert.ok(w.outbox().every((r) => r.sid));
  assert.equal(w.runs()[0]!.state, 'done');
  assert.equal(w.worker.rows('SELECT * FROM sends WHERE dirty = 1').length, 0, 'acknowledged');
});

test('delivery reports reach History through the Worker', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA);
  w.send();
  await w.connect(3);
  w.advance(60_000);
  await w.cron();
  const sid = w.worker.rows('SELECT sid FROM sends')[0]!.sid as string;
  await w.worker.call('/hooks/twilio/status', { ...w.twilio.webhook(`${EDGE}/hooks/twilio/status`, { MessageSid: sid, MessageStatus: 'delivered' }) });
  await w.connect(2);
  assert.deepEqual(w.outbox().map((r) => r.status), ['delivered']);
});

test('a STOP while the batch waits is honored by the Worker, and then here', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send();
  await w.connect(3);
  // Bo texts STOP while this computer is off. Twilio tells the Worker.
  const stop = w.twilio.webhook(`${EDGE}/hooks/twilio/inbound`, { From: BO, To: FAKE.number, Body: 'STOP', MessageSid: `SM${'c'.repeat(32)}`, AccountSid: FAKE.accountSid, NumMedia: '0' });
  assert.equal((await w.worker.call('/hooks/twilio/inbound', stop)).status, 200);
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 1 });
  assert.deepEqual(w.twilio.sends.map((s) => s.to), [ANA]);
  await w.connect(3);
  assert.equal(getContact(w.db, 2).smsStatus, 'opted_out', 'and the computer applied the STOP from the queue');
  // Opting out here cancels what was waiting for them; either way they are not texted.
  assert.deepEqual(w.outbox().map((r) => r.to_phone === BO ? ['bo', ['skipped', 'cancelled'].includes(r.status as string)] : [r.to_phone, r.status]), [[ANA, 'sent'], ['bo', true]]);
});

test('someone opted out here after the hand-over is taken off the Worker', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send('Hello', { sendAt: NOON + 3600_000 });
  await w.connect(3);
  assert.equal(w.worker.rows("SELECT * FROM sends WHERE status = 'queued'").length, 2);
  setConsent(w.db, 2, { channel: 'sms', status: 'opted_out', source: 'You' }, 'owner');
  await w.connect(3);
  assert.equal(w.worker.rows("SELECT * FROM sends WHERE status = 'skipped'").length, 1);
  w.advance(3600_000);
  await w.cron();
  assert.deepEqual(w.twilio.sends.map((s) => s.to), [ANA]);
});

test('pause, resume and cancel here reach the Worker', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send('Hello', { sendAt: NOON + 600_000 });
  await w.connect(3);
  controlRun(w.db, 1, 'pause', 'owner', Date.now());
  await w.connect(2);
  assert.equal(w.worker.rows('SELECT state FROM batches')[0]!.state, 'paused');
  w.advance(900_000);
  assert.deepEqual(await w.cron(), { attempted: 0 });

  controlRun(w.db, 1, 'resume', 'owner', Date.now());
  await w.connect(2);
  assert.equal(w.worker.rows('SELECT state FROM batches')[0]!.state, 'sending');
  assert.deepEqual(await w.cron(), { attempted: 2 });

  const second = await world(t);
  await second.connect(2);
  second.person('Ana', ANA);
  second.send('Hello', { sendAt: NOON + 600_000 });
  await second.connect(3);
  controlRun(second.db, 1, 'cancel', 'owner', Date.now());
  await second.connect(2);
  second.advance(900_000);
  assert.deepEqual(await second.cron(), { attempted: 0 });
  assert.equal(second.twilio.sends.length, 0);
  assert.equal(second.worker.rows('SELECT state FROM batches')[0]!.state, 'cancelled');
});

test('a send with no clear answer shows here, and cannot be retried from here', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.twilio.faults.push({ kind: 'accept-then-fail' });
  w.send();
  await w.connect(3);
  w.advance(60_000);
  await w.cron();
  await w.connect(2);
  assert.deepEqual(w.outbox().map((r) => r.status), ['unknown', 'queued']);
  assert.equal(w.runs()[0]!.state, 'paused');
  const id = Number(w.db.prepare("SELECT id FROM outbox WHERE status = 'unknown'").get()!.id);
  assert.throws(() => resolveUnknown(w.db, id, 'retry', 'owner', Date.now()), /sent from the Cloudflare Worker/);
  resolveUnknown(w.db, id, 'sent', 'owner', Date.now());
});

test('switching it off takes unstarted sends back and removes the sign-in from the Worker', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA);
  w.send();
  assert.equal(w.runs()[0]!.cloud, 'pending');
  saveTextingSettings(w.db, { cloudSending: false }, 't');
  await w.connect(3);
  assert.equal(w.runs()[0]!.cloud, '', 'handed back to this computer');
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'sender'").length, 0);
  for (let i = 0; i < 4; i++) { await w.local.tick(); w.advance(1100); }
  assert.equal(w.twilio.sends.length, 1, 'and sent from here, once');
});

test('a person who changed number or opted out before hand-over is skipped, never handed over', async (t) => {
  const w = await world(t);
  await w.connect(2);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send();
  setConsent(w.db, 2, { channel: 'sms', status: 'opted_out', source: 'You' }, 'owner');
  await w.connect(3);
  assert.equal(w.worker.rows('SELECT * FROM sends').length, 1);
  assert.deepEqual(w.outbox().map((r) => [r.to_phone, r.status, r.reason]).find((r) => r[0] === BO), [BO, 'skipped', 'Opted out']);
});

test('an old Worker cannot send, and the status says to update it', async (t) => {
  const w = await world(t);
  // A Worker from before sending existed answers with version 1.
  const original = w.worker.env.DB;
  const old = new EdgeSync(w.ctx, w.config, () => Date.now(), async (url, init) => {
    const response = await w.worker.call(String(url).slice(EDGE.length), init as RequestInit);
    if (String(url).includes('/_edge/pull')) {
      const body = await response.json() as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, version: 1 }), { headers: { 'content-type': 'application/json' } });
    }
    return response;
  });
  void original;
  old.attach((request) => w.app.fetch(request));
  const cloud = new CloudSender(w.ctx, old, () => Date.now());
  for (let i = 0; i < 3; i++) { w.advance(31_000); await old.pull(); await cloud.tick(); }
  const status = textingStatus(w.db, w.config);
  assert.equal(status.cloud.available, false);
  assert.match(status.cloud.problem, /Update the Cloudflare Worker/);
  w.person('Ana', ANA);
  w.send();
  assert.equal(w.runs()[0]!.cloud, '', 'so it is sent from this computer');
});
