import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';
import { createApp } from '../src/server/app.ts';
import { createBackup, restoreBackup } from '../src/server/backup.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import {
  consentHistory, createContact, deleteContact, editContact, getContact, listContacts, seedOptIn, setConsent, suppress,
} from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { saveFlyer } from '../src/server/flyers.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { controlRun, resolveUnknown, startSend, testSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { keywordOf, soundsLikeStop } from '../src/server/texting/keywords.ts';
import { listInbox, reviewHold } from '../src/server/texting/inbox.ts';
import { isLive, Sender } from '../src/server/texting/sender.ts';
import { saveCredentials, saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, testConnection, textingStatus } from '../src/server/texting/status.ts';
import { signature, Twilio } from '../src/server/texting/twilio.ts';
import { isOpen, nextOpen } from '../src/server/texting/window.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';
import { countSegments } from '../src/shared/segments.ts';
import type { SendOptions } from '../src/shared/texting.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Wednesday noon in Chicago. */
const NOON = Date.parse('2027-03-17T17:00:00Z');
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';
const OWNER = '+12025550150';
const STRANGER = '+12025550177';

async function world(t: TestContext, { live = true } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  const fake = await startFakeTwilio();
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent', SHOUTFETTI_TWILIO_API: fake.origin });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, {
    contactEmail: 'owner@example.com', forwardTo: OWNER, directNumber: OWNER, timeZones: ['America/Chicago'],
    secondsBetween: 1, signupOpen: true,
  }, 't');
  saveCredentials(db, box, { accountSid: FAKE.accountSid, authToken: FAKE.authToken, number: FAKE.number }, 't');
  await testConnection(ctx, 't');
  if (live) setLive(db, config, true, true, 't');
  const sender = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  t.after(async () => { await fake.close(); db.close(); });

  const advance = (ms: number) => t.mock.timers.tick(ms);
  const run = async (times = 12) => {
    for (let i = 0; i < times; i++) {
      await sender.tick();
      advance(1100);
    }
  };
  const person = (firstName: string, phone: string, optedIn = true) => {
    const c = createContact(db, { firstName, phone }, 't');
    if (optedIn) seedOptIn(db, c.id, 'sms');
    return c;
  };
  const campaign = (text = 'Big news!', extra = {}) =>
    saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }], ...extra }, 't');
  const send = (campaignId: number, options: SendOptions = {}) =>
    startSend(db, campaignId, planSend(db, campaignId, 't').planId, options, 't', Date.now());
  const text = async (from: string, body: string, at = Date.now()) => {
    const m = fake.inbound(from, body, at);
    await receive(ctx, { sid: m.sid, from, body, at, pictures: 0 });
    return m;
  };
  const rows = (where = "kind = 'campaign'") =>
    db.prepare(`SELECT * FROM outbox WHERE ${where} ORDER BY id`).all() as Array<Record<string, any>>;
  const statuses = () => rows().map((r) => r.status);
  const runRow = (id: number) => db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, any>;
  const sentTo = (phone: string) => fake.sends.filter((s) => s.to === phone).map((s) => s.body);
  const hook = (path: string, params: Record<string, string>, token?: string, signedAs = `${config.origin}${path}`) =>
    app.request(`${config.origin}${path}`, {
      ...fake.webhook(signedAs, { AccountSid: FAKE.accountSid, To: FAKE.number, ...params }, token),
      headers: { ...fake.webhook(signedAs, { AccountSid: FAKE.accountSid, To: FAKE.number, ...params }, token).headers, host: 'localhost:8787' },
    });
  return { fake, db, config, box, ctx, sender, app, advance, run, person, campaign, send, text, rows, statuses, runRow, sentTo, hook };
}

test('webhook signatures match Twilio’s published example', () => {
  // https://www.twilio.com/docs/usage/security
  const params = { CallSid: 'CA1234567890ABCDE', Caller: '+14158675310', Digits: '1234', From: '+14158675310', To: '+18005551212' };
  assert.equal(signature('12345', 'https://example.com/myapp.php?foo=1&bar=2', params), 'L/OH5YylLD5NRKLltdqwSvS0BnU=');
});

test('automatic texts in English stay in the cheaper SMS character set', async (t) => {
  const w = await world(t);
  saveTextingSettings(w.db, { keywordReplies: 'app' }, 't');
  w.person('Ana', ANA);
  await w.text(STRANGER, 'JOIN');
  await w.run();
  w.advance(60_000);
  await w.text(STRANGER, 'YES');
  await w.text(STRANGER, 'JOIN');
  await w.text(ANA, 'hello');
  await w.text(OWNER, 'hi');
  await w.text(BO, 'HELP');
  await w.text(CY, 'STOP');
  await w.run(20);
  assert.ok(w.fake.sends.length >= 6);
  for (const sent of w.fake.sends.filter((s) => s.to !== OWNER || !s.body.includes('texted your'))) {
    assert.equal(countSegments(sent.body).encoding, 'GSM-7', sent.body);
  }
});

test('keywords and plain-language requests', () => {
  for (const body of ['STOP', ' stop.', 'Unsubscribe', 'OPT OUT', 'quit!', 'Stop please', 'stop, thanks', 'REVOKE']) assert.equal(keywordOf(body), 'stop', body);
  for (const body of ['yes please send me two', 'can you stop by Tuesday?', 'I quit my job']) assert.equal(keywordOf(body), null, body);
  assert.equal(keywordOf('Join'), 'join');
  assert.equal(keywordOf('Y'), 'yes', 'Twilio’s own example asks customers to reply Y');
  assert.equal(keywordOf('y.'), 'yes');
  for (const body of ['please stop texting me', "don't text me again", 'remove me from your list', 'Stop sending these', 'STOP IT with these']) {
    assert.ok(soundsLikeStop(body), body);
  }
  assert.ok(!soundsLikeStop('can you stop by Tuesday?'));
});

test('real texting is off until set up, and nothing is sent while it is off', async (t) => {
  const w = await world(t, { live: false });
  assert.equal(isLive(w.db), false);
  w.person('Ana', ANA);
  const c = w.campaign();
  assert.throws(() => w.send(c.id), /switched off/);
  await assert.rejects(testSend(w.db, c.id, 1, 't', Date.now()), /switched off/);
  await w.text(ANA, 'hello there');
  await w.text(STRANGER, 'JOIN');
  const before = w.fake.state.requests;
  await w.run();
  assert.equal(w.fake.state.requests, before, 'Twilio is not even contacted');
  assert.equal(w.rows('1=1').length, 0);
  await w.text(ANA, 'STOP');
  assert.equal(listContacts(w.db)[0]!.smsStatus, 'opted_out', 'opt-outs still apply');
  assert.throws(() => setLive(w.db, w.config, true, false, 't'), /approved/);
  const real = loadConfig({ SHOUTFETTI_DATA: '/x' });
  assert.throws(() => setLive(w.db, real, true, true, 't'), /https/);
  assert.throws(() => loadConfig({ SHOUTFETTI_TWILIO_API: 'https://evil.example' }), /simulator on this computer/);
});

test('a campaign reaches only opted-in people, once, even if run again', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Unknown', BO, false);
  const c = w.campaign();
  const first = w.send(c.id);
  assert.deepEqual([first.queued, first.skipped], [1, 1]);
  await w.run();
  assert.deepEqual(w.sentTo(ANA), ['Big news!\nTest Co. Reply STOP to unsubscribe.']);
  assert.equal(w.sentTo(BO).length, 0);
  assert.equal(w.runRow(first.runId).state, 'done');
  assert.throws(() => w.send(c.id), /already has this message/);
  w.person('Cy', CY);
  w.send(c.id);
  await w.run();
  assert.equal(w.fake.sends.length, 2);
  assert.equal(w.sentTo(ANA).length, 1);
});

test('opting out, deleting or changing a number during a wave stops that person’s text', async (t) => {
  const w = await world(t);
  const [ana, bo, cy] = [w.person('Ana', ANA), w.person('Bo', BO), w.person('Cy', CY)];
  const dee = w.person('Dee', '+12025550104');
  w.send(w.campaign().id, { waveSize: 1, waveGapMinutes: 30 });
  await w.run();
  assert.equal(w.fake.sends.length, 1, 'one per wave');
  await w.text(BO, 'STOP');
  setConsent(w.db, cy.id, { channel: 'sms', status: 'opted_out' }, 't');
  deleteContact(w.db, dee.id, 't');
  for (let i = 0; i < 4; i++) {
    w.advance(31 * MINUTE);
    await w.run(3);
  }
  assert.deepEqual(w.fake.sends.filter((s) => !s.to.includes('0150') && s.body.startsWith('Big')).map((s) => s.to), [ANA]);
  assert.ok(ana && bo);
});

test('a STOP arriving while the picture is being drawn still wins', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const flyer = saveFlyer(w.db, { name: 'F', doc: flyerTemplates(DEFAULT_STYLE_KIT)[0]!.doc }, 't');
  w.send(w.campaign('Look', { flyerId: flyer.id }).id);
  const ticking = w.sender.tick();
  // "checkedThrough" is written just before drawing starts, with nothing to wait for in between.
  while (!w.db.prepare("SELECT 1 FROM texting WHERE key = 'checkedThrough'").get()) await new Promise(setImmediate);
  assert.deepEqual(w.statuses(), ['queued'], 'still drawing');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM public_media').get()!.n, 0, 'still drawing');
  await w.text(ANA, 'STOP');
  await ticking;
  assert.deepEqual(w.statuses(), ['cancelled']);
  await w.run();
  assert.equal(w.sentTo(ANA).length, 0);
});

test('nothing resembling a placeholder can leave, even if it reaches the queue', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  w.db.exec("UPDATE outbox SET body = 'Hi {first_name}'");
  await w.run();
  assert.equal(w.fake.sends.length, 0);
  assert.match(w.rows()[0]!.reason, /placeholder/);
});

test('missed STOP messages are applied before anything is sent', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send(w.campaign().id);
  // These arrived while the Mac was unreachable: Twilio lists them, but no webhook came.
  w.fake.inbound(BO, 'STOP', Date.now() - 5 * MINUTE);
  w.fake.inbound(STRANGER, 'one', Date.now() - 4 * MINUTE);
  w.fake.inbound(STRANGER, 'two', Date.now() - 3 * MINUTE);
  w.fake.inbound(STRANGER, 'three', Date.now() - 2 * MINUTE);
  await w.run();
  assert.equal(w.sentTo(BO).length, 0);
  assert.equal(w.sentTo(ANA).length, 1);
  assert.equal(getContact(w.db, 2).smsStatus, 'opted_out');
  assert.equal(listInbox(w.db).length, 4, 'read every page');
});

test('if missed messages cannot be checked, nothing is sent', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  w.fake.state.down = true;
  await w.run(5);
  assert.deepEqual(w.statuses(), ['queued']);
  assert.match(textingStatus(w.db, w.config).problem, /Nothing is being sent/);
  w.fake.state.down = false;
  await w.run(3);
  assert.deepEqual(w.statuses(), ['sent']);
});

test('an unclear send is never repeated by itself', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  const { runId } = w.send(w.campaign().id);
  w.fake.faults.push({ kind: 'fail' });
  await w.run();
  assert.deepEqual(w.statuses(), ['unknown', 'queued']);
  assert.equal(w.runRow(runId).state, 'paused');
  w.advance(HOUR / 2);
  await w.run();
  assert.equal(w.fake.sends.length, 0, 'not retried');
  const id = w.rows()[0]!.id;
  resolveUnknown(w.db, id, 'retry', 't', Date.now());
  controlRun(w.db, runId, 'resume', 't', Date.now());
  await w.run();
  assert.equal(w.sentTo(ANA).length, 1);
  assert.equal(w.sentTo(BO).length, 1);
});

test('if Twilio did get an unclear send, it is recognized and not sent again', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  w.fake.faults.push({ kind: 'accept-then-fail' });
  await w.run();
  assert.deepEqual(w.statuses(), ['sent']);
  assert.ok(w.rows()[0]!.sid);
  assert.equal(w.sentTo(ANA).length, 1);
});

test('after a crash in mid-send, a restart does not send it again', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  const { runId } = w.send(w.campaign().id);
  w.db.exec("UPDATE outbox SET status = 'sending', attempted_at = 1 WHERE id = 1");
  const restarted = new Sender(w.ctx);
  for (let i = 0; i < 6; i++) { await restarted.tick(); w.advance(1100); }
  assert.deepEqual(w.statuses(), ['unknown', 'queued']);
  assert.equal(w.runRow(runId).state, 'paused');
  assert.equal(w.fake.sends.length, 0);
  assert.throws(() => w.send(w.rows()[0]!.campaign_id), /already has this message|Nobody/);
});

test('Twilio refusals, limits, blocks and sign-in problems are each handled', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.person('Cy', CY);
  const { runId } = w.send(w.campaign().id);
  w.fake.faults.push({ kind: 'reject', status: 429 });
  await w.run(1);
  assert.deepEqual(w.statuses(), ['queued', 'queued', 'queued'], 'too busy: wait');
  w.advance(61_000);
  w.fake.faults.push({ kind: 'reject', status: 400, code: 21610 }, { kind: 'reject', status: 400, code: 21211 });
  await w.run(8);
  assert.equal(w.statuses().filter((s) => s === 'failed').length, 2);
  assert.equal(listContacts(w.db).filter((c) => c.smsStatus === 'opted_out').length, 1, '21610 opts them out');
  w.person('Dee', '+12025550104');
  const next = w.send(w.campaign('Second').id);
  w.fake.faults.push({ kind: 'reject', status: 401, code: 20003 });
  await w.run();
  assert.equal(w.runRow(next.runId).state, 'paused');
  assert.ok(w.rows(`run_id = ${next.runId} AND status = 'queued'`).length > 0, 'kept for later');
  assert.ok(runId);
});

test('many failures pause a campaign', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 12; i++) w.person(`P${i}`, `+120255502${String(i).padStart(2, '0')}`);
  const { runId } = w.send(w.campaign().id);
  for (let i = 0; i < 12; i++) w.fake.faults.push({ kind: 'reject', status: 400, code: 21211 });
  await w.run(20);
  assert.equal(w.runRow(runId).state, 'paused');
  assert.equal(w.statuses().filter((s) => s === 'failed').length, 5);
});

test('several opt-outs after a campaign pause it', async (t) => {
  const w = await world(t);
  const phones = Array.from({ length: 6 }, (_, i) => `+1202555021${i}`);
  phones.forEach((p, i) => w.person(`P${i}`, p));
  const { runId } = w.send(w.campaign().id, { waveSize: 4, waveGapMinutes: 20 });
  await w.run();
  for (const phone of phones.slice(0, 3)) await w.text(phone, 'STOP');
  w.advance(21 * MINUTE);
  await w.run();
  assert.equal(w.runRow(runId).state, 'paused');
  assert.equal(w.fake.sends.filter((s) => s.body.startsWith('Big')).length, 5, 'stops as soon as it notices');
});

test('campaigns wait for daytime in every zone, the daily limit and their scheduled time', async (t) => {
  const hours = { timeZones: ['America/New_York', 'America/Los_Angeles'], startHour: 10, endHour: 19 };
  assert.ok(!isOpen(hours, NOON - 2 * HOUR), '8am Pacific is too early');
  assert.ok(isOpen(hours, NOON + HOUR));
  assert.ok(!isOpen(hours, NOON + 7 * HOUR), '8pm Eastern is too late');
  assert.equal(nextOpen(hours, NOON - 3 * HOUR), Date.parse('2027-03-17T17:00:00Z'));

  const w = await world(t);
  assert.throws(() => saveTextingSettings(w.db, { startHour: 7 }, 't'), /from 8/);
  assert.throws(() => saveTextingSettings(w.db, { timeZones: ['America/New_York', 'Pacific/Honolulu'], startHour: 8, endHour: 12 }, 't'), /never fall/);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  saveTextingSettings(w.db, { dailyCap: 1 }, 't');
  w.send(w.campaign().id, { sendAt: Date.now() + 2 * HOUR });
  await w.run();
  assert.equal(w.fake.sends.length, 0, 'not before its time');
  for (let i = 0; i < 13; i++) { w.advance(10 * MINUTE); await w.run(2); }
  assert.equal(w.fake.sends.length, 1, 'one, then the daily limit');
  for (let i = 0; i < 24 * 4 + 4; i++) { w.advance(15 * MINUTE); await w.run(2); }
  assert.equal(w.fake.sends.length, 2, 'the next day');
});

test('outside sending hours, a campaign waits instead of being held', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.advance(10 * HOUR);
  await w.run(2);
  const { runId } = w.send(w.campaign().id);
  await w.run(5);
  assert.deepEqual(w.statuses(), ['queued'], 'nothing at 10pm');
  assert.match(w.runRow(runId).note, /sending hours/);
  for (let i = 0; i < 11 * 4; i++) { w.advance(15 * MINUTE); await w.run(2); }
  assert.deepEqual(w.statuses(), ['queued'], 'nothing before 10am');
  for (let i = 0; i < 2 * 4; i++) { w.advance(15 * MINUTE); await w.run(2); }
  assert.deepEqual(w.statuses(), ['sent']);
});

test('the stop list and the exact number are checked on their own at send time', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  w.send(w.campaign().id);
  // On the stop list, although the contact record still says opted in.
  suppress(w.db, 'sms', ANA);
  // Bo moves to a new number and confirms it while the old number's text is still waiting.
  editContact(w.db, bo.id, { ...getContact(w.db, bo.id), phone: CY }, 't');
  seedOptIn(w.db, bo.id, 'sms');
  await w.run();
  assert.equal(w.fake.sends.length, 0);
  assert.deepEqual(w.rows().map((r) => r.reason), ['Opted out', 'Their phone number changed']);
});

test('anyone no longer opted in when their turn comes is skipped', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send(w.campaign().id);
  // Not an opt-out: the number stopped being able to receive, or consent is being re-confirmed.
  w.db.exec("UPDATE contacts SET sms_status = 'undeliverable' WHERE id = 1; UPDATE contacts SET sms_status = 'pending' WHERE id = 2");
  await w.run();
  assert.equal(w.fake.sends.length, 0);
  assert.deepEqual(w.statuses(), ['skipped', 'skipped']);
});

test('a campaign that missed its time while the Mac was off waits for a yes', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  await w.run(2);
  const { runId } = w.send(w.campaign().id, { sendAt: Date.now() + HOUR });
  w.advance(DAY);
  await w.run();
  assert.equal(w.runRow(runId).state, 'held');
  assert.equal(w.fake.sends.length, 0);
  controlRun(w.db, runId, 'resume', 't', Date.now());
  await w.run();
  assert.equal(w.fake.sends.length, 1);
});

test('switching texting off pauses sends and drops queued replies', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const { runId } = w.send(w.campaign().id);
  await w.text(STRANGER, 'hi');
  setLive(w.db, w.config, false, false, 't');
  setLive(w.db, w.config, true, true, 't');
  await w.run();
  assert.equal(w.fake.sends.length, 0);
  assert.equal(w.runRow(runId).state, 'paused');
});

test('JOIN then YES opts in, with proof; nothing else does', async (t) => {
  const w = await world(t);
  await w.text(STRANGER, 'YES');
  await w.text(STRANGER, 'what do you sell?');
  assert.equal(listContacts(w.db).length, 0);
  await w.text(STRANGER, 'join');
  assert.equal(listContacts(w.db).length, 0, 'not a subscriber until YES');
  await w.run();
  assert.ok(w.sentTo(STRANGER).some((b) => b.startsWith('Test Co: Reply YES') && b.includes('/privacy')));
  w.advance(MINUTE);
  await w.text(STRANGER, 'Yes');
  const [c] = listContacts(w.db);
  assert.equal(c!.smsStatus, 'opted_in');
  const proof = consentHistory(w.db, c!.id)[0]!;
  assert.match(proof.wording, /recurring marketing text messages from Test Co/);
  assert.match(proof.evidence, /YES received .* message SM/);
  assert.equal(proof.actor, 'customer');
  await w.run();
  assert.ok(w.sentTo(STRANGER).some((b) => b.includes("You're subscribed")));
});

test('STOP beats an earlier or late-arriving YES, and rejoining needs JOIN and YES again', async (t) => {
  const w = await world(t);
  await w.text(ANA, 'JOIN');
  w.advance(MINUTE);
  const yesAt = Date.now();
  w.advance(MINUTE);
  await w.text(ANA, 'STOP');
  await w.text(ANA, 'YES', yesAt);
  assert.equal(listContacts(w.db).filter((c) => c.smsStatus === 'opted_in').length, 0);
  await w.run();
  assert.equal(w.sentTo(ANA).length, 0, 'the unsent confirmation was cancelled');
  w.advance(MINUTE);
  await w.text(ANA, 'YES');
  assert.equal(listContacts(w.db).length, 0);
  await w.text(ANA, 'JOIN');
  await w.run();
  assert.equal(w.sentTo(ANA).length, 1);
  w.advance(MINUTE);
  await w.text(ANA, 'YES');
  assert.equal(listContacts(w.db)[0]!.smsStatus, 'opted_in');
});

test('a YES more than a week late does not count', async (t) => {
  const w = await world(t);
  await w.text(ANA, 'JOIN');
  w.advance(8 * DAY);
  await w.text(ANA, 'YES');
  assert.equal(listContacts(w.db).length, 0);
});

test('replies are forwarded; the automatic note is occasional; the owner cannot cause a loop', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  await w.text(ANA, 'Do you have {the} red one? 100% sure [name]');
  await w.text(ANA, 'also the pink');
  await w.run();
  const forwards = w.sentTo(OWNER);
  assert.equal(forwards.length, 2, 'a customer’s own punctuation cannot block a forward');
  assert.match(forwards[0]!, /Ana \+12025550101 texted your business number:\nDo you have \(the\) red one\?/);
  assert.equal(w.sentTo(ANA).filter((b) => b.includes('updates only')).length, 1);
  await w.text(OWNER, 'sure thing');
  await w.text(OWNER, 'and another');
  await w.run();
  assert.equal(w.sentTo(OWNER).filter((b) => b.includes('texted your business')).length, 2, 'the owner’s own texts are not forwarded');
  assert.equal(w.sentTo(OWNER).filter((b) => b.includes('do not reach customers')).length, 1);
  await w.text('22000', 'robot');
  assert.equal(listInbox(w.db).filter((m) => m.fromPhone === '22000').length, 0);
});

test('a message that sounds like a stop request holds campaigns until reviewed', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  w.send(w.campaign().id, { sendAt: Date.now() + 10 * MINUTE });
  await w.text(ANA, 'please stop texting me');
  w.advance(11 * MINUTE);
  await w.run();
  assert.ok(w.sentTo(ANA).every((b) => !b.startsWith('Big') && !b.includes('updates only')));
  assert.match(w.sentTo(OWNER)[0]!, /^MAY WANT TO STOP/);
  assert.equal(listInbox(w.db)[0]!.held, true);
  reviewHold(w.db, ana.id, 'opt_out', 't');
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
});

test('whoever answers STOP and HELP, only one reply goes out', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  await w.text(ANA, 'HELP');
  await w.text(ANA, 'STOP');
  await w.run();
  assert.equal(w.sentTo(ANA).length, 0, 'Twilio answers by default');
  saveTextingSettings(w.db, { keywordReplies: 'app' }, 't');
  await w.text(BO, 'HELP');
  await w.run();
  await w.text(BO, 'STOP');
  await w.text(BO, 'STOP');
  await w.run();
  assert.deepEqual(w.sentTo(BO).map((b) => /For help|unsubscribed/.exec(b)![0]).sort(), ['For help', 'unsubscribed']);
  await receive(w.ctx, { sid: 'SMadvanced', from: CY, body: 'parar', at: Date.now(), pictures: 0, optOutType: 'STOP' });
  await w.run();
  assert.equal(w.sentTo(CY).length, 0, 'Advanced Opt-Out already replied');
});

test('deleting a contact removes their texts and sign-up, keeping only the opt-out', async (t) => {
  const w = await world(t);
  await w.text(ANA, 'hello before I was a contact');
  await w.text(ANA, 'JOIN');
  await w.run();
  const ana = w.person('Ana', ANA, false);
  await w.text(ANA, 'STOP');
  deleteContact(w.db, ana.id, 't');
  for (const table of ['inbox WHERE from_phone', 'outbox WHERE to_phone', 'signups WHERE phone']) {
    assert.equal(w.db.prepare(`SELECT count(*) AS n FROM ${table} = ?`).get(ANA)!.n, 0, table);
  }
  assert.equal(createContact(w.db, { phone: ANA }, 't').smsStatus, 'opted_out');
});

test('forged or misdirected webhooks are rejected', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const stop = { MessageSid: 'SMhook1', From: ANA, Body: 'STOP' };
  assert.equal((await w.hook('/hooks/twilio/inbound', stop, 'wrong-token')).status, 403);
  assert.equal((await w.hook('/hooks/twilio/inbound', stop, undefined, 'https://other.example/hooks/twilio/inbound')).status, 403);
  assert.equal((await w.app.request('http://localhost:8787/hooks/twilio/inbound', { method: 'POST', body: 'From=x', headers: { host: 'localhost:8787' } })).status, 403);
  assert.equal(getContact(w.db, 1).smsStatus, 'opted_in');
  assert.equal((await w.hook('/hooks/twilio/inbound', stop)).status, 200);
  assert.equal(getContact(w.db, 1).smsStatus, 'opted_out');
  assert.equal((await w.hook('/hooks/twilio/inbound', stop)).status, 200);
  assert.equal(listInbox(w.db).length, 1, 'the same message twice counts once');
});

test('delivery reports update history and cannot be rewound', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  await w.run();
  const sid = w.rows()[0]!.sid;
  await w.hook('/hooks/twilio/status', { MessageSid: sid, MessageStatus: 'delivered' });
  await w.hook('/hooks/twilio/status', { MessageSid: sid, MessageStatus: 'sent' });
  await w.hook('/hooks/twilio/status', { MessageSid: sid, MessageStatus: 'undelivered', ErrorCode: '30003' });
  assert.deepEqual(w.statuses(), ['delivered']);
});

test('customer pictures are forwarded; the Twilio sign-in is never sent elsewhere', async (t) => {
  const w = await world(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWMjWwAAAABJRU5ErkJggg==', 'base64');
  w.fake.state.media.set('/media/one', png);
  let outsiderCalls = 0;
  const { createServer } = await import('node:http');
  const outsider = createServer((_q, r) => { outsiderCalls++; r.end(); });
  await new Promise<void>((done) => outsider.listen(0, '127.0.0.1', done));
  t.after(() => outsider.close());
  await w.hook('/hooks/twilio/inbound', {
    MessageSid: 'SMpic', From: ANA, Body: 'this one', NumMedia: '2', MediaUrl0: `${w.fake.origin}/media/one`,
    MediaUrl1: `http://127.0.0.1:${(outsider.address() as { port: number }).port}/steal`,
  });
  assert.equal(outsiderCalls, 0);
  await w.run();
  const forward = w.fake.sends.find((s) => s.to === OWNER)!;
  assert.equal(forward.media.length, 1);
  assert.match(forward.body, /could not be forwarded: 1\)/);
});

test('picture links are short enough for Twilio, work for GET and HEAD, and expire', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  const flyer = saveFlyer(w.db, { name: 'F', doc: flyerTemplates(DEFAULT_STYLE_KIT)[0]!.doc }, 't');
  w.send(w.campaign('Look', { flyerId: flyer.id, directNumber: true }).id);
  await w.run();
  const [first, second] = w.fake.sends;
  assert.equal(first!.body, `Look\nText or call me directly: ${OWNER}\nTest Co. Reply STOP to unsubscribe.`);
  assert.equal(first!.media[0], second!.media[0], 'identical flyers are stored once');
  const url = new URL(first!.media[0]!);
  assert.ok(url.pathname.split('/').pop()!.length <= 20, url.pathname);
  for (const method of ['GET', 'HEAD']) {
    const response = await w.app.request(url.href, { method, headers: { host: 'localhost:8787' } });
    assert.equal(response.status, 200, method);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
  }
  w.advance(4 * DAY);
  assert.equal((await w.app.request(url.href, { headers: { host: 'localhost:8787' } })).status, 404);
});

test('a test text goes only to the owner', async (t) => {
  const w = await world(t);
  const bo = w.person('Bo', BO, false);
  const c = w.campaign();
  await testSend(w.db, c.id, bo.id, 't', Date.now());
  await w.run();
  assert.deepEqual(w.fake.sends.map((s) => s.to), [OWNER]);
});

test('the sign-up form: consent wording, YES to confirm, and it cannot be used to pester', async (t) => {
  const w = await world(t);
  const get = (path: string) => w.app.request(`http://localhost:8787${path}`, { headers: { host: 'localhost:8787' } });
  const form = await (await get('/join')).text();
  assert.match(form, /Consent is not a condition/);
  assert.ok(!/name="sms"[^>]*checked/.test(form), 'the box starts unticked');
  assert.match(await (await get('/privacy')).text(), /We do not sell or share your SMS opt-in data or personal information with third parties for marketing purposes/);
  assert.equal((await get('/terms')).status, 200);
  let visitor = 0;
  const submit = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    w.app.request('http://localhost:8787/join', {
      method: 'POST', body: new URLSearchParams(fields).toString(),
      headers: { host: 'localhost:8787', origin: w.config.origin, 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': `v${++visitor}`, ...headers },
    });
  assert.equal((await submit({ phone: ANA })).status, 400, 'box not ticked');
  assert.equal((await submit({ phone: ANA, sms: 'yes' }, { origin: 'https://evil.example' })).status, 403);

  const known = createContact(w.db, { firstName: 'Real', phone: ANA }, 't');
  const thanks = await (await submit({ phone: ANA, sms: 'yes', firstName: '<b>{Mallory}', lastName: 'Lee', email: 'a@example.com', emailConsent: 'yes' })).text();
  assert.equal(getContact(w.db, known.id).lastName, '', 'nothing changes before YES');
  assert.equal(getContact(w.db, known.id).smsStatus, 'pending');
  await submit({ phone: ANA, sms: 'yes' });
  await w.run();
  assert.equal(w.sentTo(ANA).length, 1, 'one per number per day');
  w.advance(MINUTE);
  await w.text(ANA, 'YES');
  const done = getContact(w.db, known.id);
  assert.deepEqual([done.firstName, done.smsStatus, done.emailStatus], ['Real', 'opted_in', 'pending']);

  await w.text(BO, 'STOP');
  assert.equal(await (await submit({ phone: BO, sms: 'yes' })).text(), thanks, 'same answer, so the list stays private');
  await submit({ phone: CY, sms: 'yes', website: 'spam.example' });
  await w.run();
  assert.equal(w.sentTo(BO).length, 0, 'never text someone who opted out because of a web form');
  assert.equal(w.sentTo(CY).length, 0, 'robots get nothing');

  for (let i = 0; i < 70; i++) await submit({ phone: `+12025551${String(i).padStart(3, '0')}`, sms: 'yes' });
  assert.ok(w.rows("kind = 'confirm'").length <= 51, 'a daily ceiling for everyone');
  saveTextingSettings(w.db, { signupOpen: false }, 't');
  assert.match(await (await get('/join')).text(), /not open yet/);
  assert.equal((await submit({ phone: STRANGER, sms: 'yes' })).status, 400);
});

test('credentials are encrypted and never returned', async (t) => {
  const w = await world(t);
  const stored = w.db.prepare("SELECT value FROM texting WHERE key = 'twilio'").get()!.value as string;
  assert.ok(!stored.includes(FAKE.authToken));
  assert.ok(!JSON.stringify(textingStatus(w.db, w.config)).includes(FAKE.authToken));
  assert.throws(() => saveCredentials(w.db, w.box, { accountSid: `AC${'1'.repeat(32)}`, number: FAKE.number }, 't'), /Auth Token/);
  assert.throws(() => new SecretBox(randomBytes(32)).open(JSON.parse(stored).sealedToken), /Enter it again/);
  await assert.rejects(new Twilio({ accountSid: FAKE.accountSid, authToken: 'bad', sender: FAKE.number, number: FAKE.number }, w.fake.origin).check(), /sign-in/);
});

test('restoring a backup can never send old queued texts', async (t) => {
  const w = await world(t, { live: false });
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = openDb(dir);
  saveSettings(db, { businessName: 'T', smsFooter: 'T. Reply STOP to unsubscribe.' }, 't');
  const c = createContact(db, { firstName: 'Ana', phone: ANA }, 't');
  seedOptIn(db, c.id, 'sms');
  db.exec("INSERT INTO texting (key, value) VALUES ('live', 'true')");
  const campaign = saveCampaign(db, { name: 'x', parts: [{ type: 'text', text: 'Hi' }] }, 't');
  startSend(db, campaign.id, planSend(db, campaign.id, 't').planId, {}, 't', Date.now());
  const file = createBackup(db, dir, join(dir, 'backups'));
  db.close();
  restoreBackup(file, dir);
  db = openDb(dir);
  assert.equal(isLive(db), false);
  assert.equal(db.prepare('SELECT status FROM outbox').get()!.status, 'cancelled');
  assert.equal(db.prepare('SELECT state FROM runs').get()!.state, 'cancelled');
  db.close();
  assert.ok(w);
});
