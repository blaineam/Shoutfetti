// Sending through Telnyx instead of Twilio: the client, the signed webhook, and the rules around both.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE_TELNYX, startFakeTelnyx } from '../scripts/fake-telnyx.ts';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTelnyx, saveTextingSettings } from '../src/server/texting/settings.ts';
import { validTelnyxSignature } from '../src/server/texting/telnyx.ts';
import { makeContext, setLive, testConnection, textingStatus } from '../src/server/texting/status.ts';

const ORIGIN = 'https://shoutfetti.test';
const NOON = Date.parse('2027-03-17T17:00:00Z'); // 12:00 in Chicago
const ANA = '+12025550101';
const BO = '+12025550102';

async function world(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const telnyx = await startFakeTelnyx();
  const folder = mkdtempSync(join(tmpdir(), 'telnyx-'));
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_ORIGIN: ORIGIN, SHOUTFETTI_TELNYX_API: telnyx.origin });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', forwardTo: '+12025550100', timeZones: ['America/Chicago'], sendVia: 'telnyx', secondsBetween: 1 }, 't');
  saveTelnyx(db, box, { apiKey: FAKE_TELNYX.apiKey, publicKey: telnyx.publicKey, number: FAKE_TELNYX.number }, 't');
  await testConnection(ctx, 't');
  setLive(db, config, true, true, 't');
  const sender = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  t.after(async () => { await telnyx.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });
  const advance = (ms: number) => t.mock.timers.tick(ms);
  const hook = (event: { body: string; headers: Record<string, string> }) =>
    app.request(`${ORIGIN}/hooks/telnyx`, { method: 'POST', headers: { host: 'shoutfetti.test', ...event.headers }, body: event.body });
  const person = (firstName: string, phone: string) => {
    const c = createContact(db, { firstName, phone }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!') => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }] }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, {}, 't', Date.now());
  };
  const drain = async (times = 8) => { for (let i = 0; i < times; i++) { await sender.tick(); advance(1100); } };
  const rows = () => db.prepare("SELECT to_phone, status, reason, sid FROM outbox WHERE kind = 'campaign' ORDER BY id").all();
  return { telnyx, db, config, box, ctx, sender, app, hook, person, send, drain, rows, advance };
}

test('the key is sealed, never returned, and what is entered is checked', async (t) => {
  const w = await world(t);
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM texting').all()).includes(FAKE_TELNYX.apiKey));
  assert.ok(!JSON.stringify(textingStatus(w.db, w.config)).includes(FAKE_TELNYX.apiKey));
  assert.throws(() => saveTelnyx(w.db, w.box, { apiKey: 'nope', publicKey: w.telnyx.publicKey, number: FAKE_TELNYX.number }, 't'), /starts with KEY/);
  assert.throws(() => saveTelnyx(w.db, w.box, { apiKey: FAKE_TELNYX.apiKey, publicKey: 'short', number: FAKE_TELNYX.number }, 't'), /public key/);
  assert.throws(() => saveTelnyx(w.db, w.box, { apiKey: FAKE_TELNYX.apiKey, publicKey: w.telnyx.publicKey, number: '' }, 't'), /phone number/);
  // A blank key keeps the saved one.
  saveTelnyx(w.db, w.box, { publicKey: w.telnyx.publicKey, number: FAKE_TELNYX.number }, 't');
  await testConnection(w.ctx, 't');
});

test('a number that is not on the account is refused when testing', async (t) => {
  const w = await world(t);
  saveTelnyx(w.db, w.box, { publicKey: w.telnyx.publicKey, number: '+12025550166' }, 't');
  await assert.rejects(testConnection(w.ctx, 't'), /not on this Telnyx account/);
  assert.ok(textingStatus(w.db, w.config).blockers.some((b) => /Telnyx connection/.test(b)));
});

test('a campaign goes out through Telnyx, from its number, with a delivery address', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send('Big news!');
  await w.drain();
  assert.equal(w.telnyx.sends.length, 2);
  assert.deepEqual(w.telnyx.sends.map((s) => s.to).sort(), [ANA, BO]);
  assert.ok(w.telnyx.sends.every((s) => s.from === FAKE_TELNYX.number && s.text.startsWith('Big news!')));
  assert.ok(w.telnyx.sends.every((s) => s.webhook === `${ORIGIN}/hooks/telnyx`), 'reports come back to the Telnyx address');
  assert.deepEqual(w.rows().map((r) => r.status), ['sent', 'sent']);
});

test('a signed reply is applied, and anything else is refused', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  assert.equal((await w.hook(w.telnyx.received(ANA, 'STOP'))).status, 200);
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');

  // Not signed by Telnyx's key, signed long ago, tampered with, or for another number.
  const good = w.telnyx.received(BO, 'hello');
  assert.equal((await w.hook({ ...good, headers: { ...good.headers, 'telnyx-signature-ed25519': Buffer.alloc(64).toString('base64') } })).status, 403);
  assert.equal((await w.hook(w.telnyx.webhook({ event_type: 'message.received' }, Date.now() - 10 * 60_000))).status, 403);
  assert.equal((await w.hook({ ...good, body: good.body.replace('hello', 'bye') })).status, 403);
  assert.equal((await w.hook({ body: good.body, headers: { 'content-type': 'application/json' } })).status, 403);
  await w.hook(w.telnyx.received(BO, 'to someone else', undefined, '+19999999999'));
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(BO)!.n, 0);
  assert.equal((await w.hook(good)).status, 200);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(BO)!.n, 1);
});

test('the same message arriving twice is applied once', async (t) => {
  const w = await world(t);
  const event = w.telnyx.received(ANA, 'see you friday', 'same-id');
  await w.hook(event);
  await w.hook(w.telnyx.received(ANA, 'see you friday', 'same-id'));
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(ANA)!.n, 1);
});

test('Telnyx\'s delivery report updates History, and cannot be rewound', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send();
  await w.drain();
  const id = String(w.rows()[0]!.sid);
  assert.ok(id);
  await w.hook(w.telnyx.finalized(id, 'delivered'));
  assert.equal(w.rows()[0]!.status, 'delivered');
  await w.hook(w.telnyx.finalized(id, 'delivery_failed', 40008));
  assert.equal(w.rows()[0]!.status, 'delivered');

  w.person('Bo', BO);
  w.send('Second');
  await w.drain();
  const second = String(w.rows().find((r) => r.to_phone === BO)!.sid);
  await w.hook(w.telnyx.finalized(second, 'delivery_failed', 40008));
  const row = w.rows().find((r) => r.to_phone === BO)!;
  assert.equal(row.status, 'undelivered');
  assert.match(String(row.reason), /40008/);
});

test('a refusal because they texted STOP at Telnyx puts them on the stop list', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  w.telnyx.faults.push({ kind: 'reject', status: 400, code: 40300 });
  w.send();
  await w.drain();
  assert.equal(w.rows()[0]!.status, 'failed');
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
});

test('a wrong key pauses the send, and a send with no answer is never repeated', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.telnyx.faults.push({ kind: 'reject', status: 401 });
  w.send();
  await w.drain(3);
  assert.equal(w.telnyx.sends.length, 0);
  assert.match(String(w.db.prepare('SELECT note FROM runs ORDER BY id DESC LIMIT 1').get()!.note), /Paused|sign-in/);

  const unknown = await world(t);
  unknown.person('Bo', BO);
  unknown.telnyx.faults.push({ kind: 'fail' });
  unknown.send();
  await unknown.drain(4);
  assert.equal(unknown.rows()[0]!.status, 'unknown');
  await unknown.drain(4);
  assert.equal(unknown.telnyx.sends.length, 0, 'never repeated');
});

test('catching up works without a history, and sending from the Worker is turned off', async (t) => {
  const w = await world(t);
  await w.sender.catchUp((await import('../src/server/texting/sender.ts')).client(w.ctx)!);
  assert.equal(textingStatus(w.db, w.config).problem, '');
  const settings = textingStatus(w.db, w.config).settings;
  assert.equal(settings.cloudSending, false);
  assert.equal(settings.sendVia, 'telnyx');
  saveTextingSettings(w.db, { cloudSending: true }, 't');
  assert.equal(textingStatus(w.db, w.config).settings.cloudSending, false);
});

test('signature checking: only the right key, the right body and a fresh time', async () => {
  const k = await startFakeTelnyx();
  try {
    const event = k.webhook({ event_type: 'x' });
    const stamp = event.headers['telnyx-timestamp']!;
    const sig = event.headers['telnyx-signature-ed25519']!;
    const now = Number(stamp) * 1000;
    assert.equal(validTelnyxSignature(k.publicKey, stamp, event.body, sig, now), true);
    assert.equal(validTelnyxSignature(k.publicKey, stamp, `${event.body} `, sig, now), false);
    assert.equal(validTelnyxSignature(k.publicKey, stamp, event.body, sig, now + 6 * 60_000), false);
    const other = await startFakeTelnyx();
    assert.equal(validTelnyxSignature(other.publicKey, stamp, event.body, sig, now), false);
    await other.close();
    assert.equal(validTelnyxSignature('', stamp, event.body, sig, now), false);
    assert.equal(validTelnyxSignature(k.publicKey, 'abc', event.body, sig, now), false);
  } finally {
    await k.close();
  }
});
