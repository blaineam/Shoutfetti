// Sending from the owner's iPhone through the Cloudflare Worker, end to end: the app (CloudSender, EdgeSync), the Worker's own code
// (edge/), a stand-in for D1, and a phone that talks only to the Worker. Once texts are handed over, the computer is not needed.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { runSender } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { nodeConnect } from '../scripts/node-socket.ts';
import { saveServer } from '../src/server/email/settings.ts';
import { PhoneWaker, saveWakeAddress, workerWakes } from '../src/server/texting/phone-wake.ts';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { CloudSender } from '../src/server/edge/cloud.ts';
import { EdgeSync } from '../src/server/edge/sync.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { startSend, testSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { hearReply, markSeen, pairPhone, unpairPhone } from '../src/server/texting/phone.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, textingStatus } from '../src/server/texting/status.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const NOON = Date.parse('2027-03-17T17:00:00Z'); // 12:00 in Chicago
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';
const OWNER = '+12025550199';

async function world(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const folder = mkdtempSync(join(tmpdir(), 'cloud-phone-'));
  writeFileSync(join(folder, 'edge.key'), KEY);
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_EDGE_URL: EDGE });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, {
    contactEmail: 'owner@example.com', directNumber: OWNER, timeZones: ['America/Chicago'], secondsBetween: 1, sendVia: 'phone',
  }, 't');
  const key = pairPhone(db, 't');
  const worker = fakeCloudflare(EDGE, KEY, { ALLOW_PLAIN_SMTP: '1' });
  const edge = new EdgeSync(ctx, config, () => Date.now(), async (url, init) => worker.call(String(url).slice(EDGE.length), init as RequestInit));
  const cloud = new CloudSender(ctx, edge, () => Date.now());
  const local = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  edge.attach((request) => app.fetch(request));
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

  const advance = (ms: number) => t.mock.timers.tick(ms);
  /** This computer connecting: read the Worker's queue, then every step the cloud sender has. */
  const connect = async (times = 6) => {
    for (let i = 0; i < times; i++) {
      advance(31_000);
      await edge.pull();
      await cloud.tick();
    }
  };
  // The phone, which only ever talks to the Worker.
  const phone = (path: string, body: unknown = {}, bearer = key) => worker.call(`/hooks/phone/${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  type Given = { texts: Array<{ id: number; to: string; body: string }>; pictures: unknown[] };
  /** The shortcut running: ask for texts, then say each one was sent. Returns what it sent. */
  const runPhone = async (): Promise<Array<{ to: string; body: string }>> => {
    const given = (await (await phone('next', { max: 30, v: 2 })).json()) as Given;
    for (const text of given.texts) await phone('done', { id: text.id, ok: true });
    return given.texts.map((x) => ({ to: x.to, body: x.body }));
  };
  const person = (firstName: string, number: string) => {
    const c = createContact(db, { firstName, phone: number }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!') => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }] }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, {}, 't', Date.now());
  };
  const outbox = (kind = 'campaign') => db.prepare('SELECT id, to_phone, status, kind, reason FROM outbox WHERE kind = ? ORDER BY id').all(kind);
  // Texting is switched on once the phone has visited and has passed on a message.
  const prove = async () => {
    markSeen(db, Date.now());
    await hearReply(ctx, { from: BO, body: 'hello there' });
    setLive(db, config, true, true, 't');
  };
  return { db, config, ctx, worker, edge, cloud, local, app, key, advance, connect, phone, runPhone, person, send, outbox, prove };
}

test('with a Worker, switching to the phone gives the Worker the phone’s fingerprint, and the computer hands out nothing itself', async (t) => {
  const w = await world(t);
  await w.prove();
  await w.connect(2);
  const status = textingStatus(w.db, w.config);
  assert.deepEqual([status.cloud.available, status.cloud.ready, status.cloud.problem], [true, true, '']);
  assert.equal(status.settings.cloudSending, true, 'on by itself: the phone cannot reach the computer through the Worker');
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'phone'").length, 1);
  assert.ok(!JSON.stringify(w.worker.rows('SELECT * FROM meta')).includes(w.key), 'only a fingerprint, sealed');
  const here = await w.ctx.handOut!(10);
  assert.deepEqual(here.texts, []);
  assert.match(here.reason, /Cloudflare Worker gives texts/);
});

test('a campaign handed to the Worker goes out to the phone and is reported back with the computer off', async (t) => {
  const w = await world(t);
  await w.prove();
  await w.connect(2); // the Worker is given the phone's fingerprint and the rules, soon after pairing
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send('Big news!');
  await w.connect(4);
  assert.equal(w.db.prepare('SELECT cloud FROM runs ORDER BY id DESC LIMIT 1').get()!.cloud, 'active', 'handed over');
  // The computer goes away. The phone runs the shortcut against the Worker alone.
  const sent = await w.runPhone();
  assert.deepEqual(sent.map((x) => x.to).sort(), [ANA, BO]);
  assert.ok(sent.every((x) => x.body.startsWith('Big news!')));
  assert.equal((await w.runPhone()).length, 0, 'never twice');
  // The computer comes back and collects.
  await w.connect(4);
  assert.deepEqual(w.outbox().map((r) => r.status), ['sent', 'sent']);
  assert.equal(w.db.prepare('SELECT state FROM runs ORDER BY id DESC LIMIT 1').get()!.state, 'done');
  assert.ok(textingStatus(w.db, w.config).phone.lastSeen > 0, 'the phone last came is known here too');
});

test('a STOP is honored by the Worker at once and answered once; the computer then applies it without answering again', async (t) => {
  const w = await world(t);
  await w.prove();
  await w.connect(2);
  const ana = w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send('Big news!');
  await w.connect(4);
  await w.phone('incoming', { from: ANA, body: 'STOP' });
  // Still with the computer off: Ana is skipped, and gets her one confirmation.
  const sent = await w.runPhone();
  assert.deepEqual(sent.map((x) => x.to).sort(), [ANA, BO].sort());
  assert.match(sent.find((x) => x.to === ANA)!.body, /unsubscribed/i);
  assert.ok(!sent.find((x) => x.to === ANA)!.body.startsWith('Big news'));
  // The computer returns.
  await w.connect(5);
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
  const states = Object.fromEntries(w.outbox().map((r) => [r.to_phone, r.status]));
  assert.ok(['skipped', 'cancelled'].includes(String(states[ANA])), 'Ana was not texted');
  assert.equal(states[BO], 'sent');
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'stop_reply'").get()!.n, 0, 'the Worker already answered, so the computer does not');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(ANA)!.n, 1, 'and it is in the inbox');
});

test('a reply the computer makes (JOIN asks for YES) goes to the phone through the Worker, and a test goes to the owner', async (t) => {
  const w = await world(t);
  await w.prove();
  await w.connect(2);
  await w.phone('incoming', { from: CY, body: 'JOIN' });
  // Nothing happens until the computer reads it.
  assert.equal((await w.runPhone()).length, 0);
  await w.connect(5);
  const asked = await w.runPhone();
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.to, CY);
  assert.match(asked[0]!.body, /YES/);
  await w.connect(3);
  assert.ok(w.outbox('reply').concat(w.outbox('confirm')).every((r) => r.status === 'sent'), 'reported back');

  const me = w.person('Me', OWNER);
  const c = saveCampaign(w.db, { name: 'T', parts: [{ type: 'text', text: 'Testing!' }] }, 't');
  await testSend(w.db, c.id, me.id, 't', Date.now());
  await w.connect(3);
  assert.deepEqual((await w.runPhone()).map((x) => x.to), [OWNER]);
  await w.connect(3);
  assert.equal(w.outbox('test')[0]!.status, 'sent');
});

test('disconnecting the phone makes the Worker forget its key, so the old shortcut stops working', async (t) => {
  const w = await world(t);
  await w.prove();
  await w.connect(2);
  assert.equal((await w.phone('next')).status, 200);
  unpairPhone(w.db, 't');
  await w.connect(2);
  assert.equal((await w.phone('next')).status, 401);
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'phone'").length, 0);
});

test('a Worker too old to do this says so, and until it is updated nothing is handed to it', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  // Pretend the Worker is the one before this feature.
  (w.edge as unknown as { workerVersion: () => number }).workerVersion = () => 5;
  w.send('Big news!');
  await w.connect(3);
  const status = textingStatus(w.db, w.config);
  assert.equal(status.cloud.available, false);
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'phone'").length, 0);
});

test('the Worker wakes the phone while the computer is off, the computer stays quiet, and the setup check sees the phone answer', async (t) => {
  const w = await world(t);
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  // The mail server, for the computer (which gives the Worker the From address) and for the Worker itself.
  saveServer(w.db, w.ctx.box, 'smtp', { host: '127.0.0.1', port: smtp.port, security: 'none', username: 'owner@sunny.example', password: FAKE_MAIL.password }, 't');
  saveWakeAddress(w.db, 'owner@example.com', 't');
  await w.prove();
  const owner = (path: string, method: string, body: unknown) => w.worker.call(path, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await owner('/_edge/mailer/setup', 'PUT', {
    server: { host: '127.0.0.1', port: smtp.port, security: 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password },
    ehlo: 'sunny.example', rules: { dailyCap: 100, secondsBetween: 0 },
  })).status, 200);
  const worker = w.worker.env;
  await w.connect(3);
  assert.equal(workerWakes(w.db), true, 'the Worker can wake the phone by itself');

  // A reply is waiting, and the computer goes away.
  w.person('Ana', ANA);
  w.send('Big news!');
  await w.connect(3);
  w.advance(120_000);
  await runSender(worker, { sleep: async () => {}, connect: nodeConnect });
  assert.equal(smtp.received.length, 1, 'the Worker sent the wake-up');
  assert.equal(smtp.received[0]!.header('subject'), 'Shoutfetti wake');
  // The computer's own waker does nothing while the Worker does it.
  const waker = new PhoneWaker({ db: w.db, box: w.ctx.box, clock: () => Date.now(), send: async () => { throw new Error('the computer must not send a wake-up'); } });
  w.advance(60_000);
  await waker.tick();

  // The phone answers it, and the computer, back on, shows that.
  w.advance(15_000);
  await w.runPhone();
  await w.connect(4);
  const wake = textingStatus(w.db, w.config).phone.wake;
  assert.ok(wake.lastAt > 0 && wake.answeredAt >= wake.lastAt, 'answered');
});
