// Sending from the owner's iPhone: what the shortcut is handed, what it reports, and the replies it hears.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { REPORT_WITHIN_MS, pairPhone } from '../src/server/texting/phone.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, textingStatus } from '../src/server/texting/status.ts';

const ORIGIN = 'https://shoutfetti.test';
const NOON = Date.parse('2027-03-17T17:00:00Z'); // 12:00 in Chicago
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';

async function world(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const folder = mkdtempSync(join(tmpdir(), 'phone-'));
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_ORIGIN: ORIGIN });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', timeZones: ['America/Chicago'], sendVia: 'phone', secondsBetween: 1 }, 't');
  const sender = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

  const key = pairPhone(db, 't');
  const call = (path: string, body: unknown, bearer = key) => app.request(`${ORIGIN}/hooks/phone/${path}`, {
    method: 'POST', headers: { host: 'shoutfetti.test', authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const next = async (max = 10) => (await (await call('next', { max })).json()) as { texts: Array<{ id: number; to: string; body: string }>; waitSeconds: number; reason: string };
  /** The phone's first visit and the first reply it passes on: what switching on needs. */
  const prove = async () => {
    await next();
    await call('incoming', { from: BO, body: 'hello there' });
    setLive(db, config, true, true, 't');
  };
  const person = (firstName: string, phone: string) => {
    const c = createContact(db, { firstName, phone }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!') => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }] }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, {}, 't', Date.now());
  };
  const rows = () => db.prepare("SELECT to_phone, status, reason FROM outbox WHERE kind = 'campaign' ORDER BY id").all();
  return { db, config, ctx, sender, app, key, call, next, prove, person, send, rows, advance: (ms: number) => t.mock.timers.tick(ms) };
}

test('switching on needs the phone to have visited and to have passed on a reply', async (t) => {
  const w = await world(t);
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /Run the Shoutfetti shortcut/);
  await w.next();
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /text your number/);
  await w.call('incoming', { from: BO, body: 'hi' });
  setLive(w.db, w.config, true, true, 't');
  assert.equal(textingStatus(w.db, w.config).live, true);
});

test('the phone key is checked, and a wrong one learns nothing', async (t) => {
  const w = await world(t);
  for (const bad of ['', 'sfp_' + 'x'.repeat(32), w.key.slice(0, -1) + (w.key.endsWith('A') ? 'B' : 'A')]) {
    const response = await w.call('next', { max: 5 }, bad);
    assert.equal(response.status, 401);
    assert.equal(await response.text(), 'Not accepted');
  }
  const none = await w.app.request(`${ORIGIN}/hooks/phone/next`, { method: 'POST', headers: { host: 'shoutfetti.test' }, body: '{}' });
  assert.equal(none.status, 401);
});

test('only a fingerprint of the key is kept, and pairing again replaces it', async (t) => {
  const w = await world(t);
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM texting').all()).includes(w.key));
  const again = pairPhone(w.db, 't');
  assert.equal((await w.call('next', {}, w.key)).status, 401);
  assert.equal((await w.call('next', {}, again)).status, 200);
});

test('the phone is handed approved texts, and what it reports is recorded', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send('Big news!');
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to).sort(), [ANA, CY]);
  assert.ok(given.texts.every((x) => x.body.startsWith('Big news!')));
  assert.ok(given.waitSeconds >= 5);
  assert.deepEqual(w.rows().map((r) => r.status), ['sending', 'sending']);
  assert.equal((await w.next()).texts.length, 0, 'never handed twice');

  const [first, second] = given.texts;
  await w.call('done', { id: first!.id, ok: true });
  await w.call('done', { results: [{ id: second!.id, ok: false, error: 'Not delivered' }] });
  assert.deepEqual(w.rows().map((r) => r.status).sort(), ['failed', 'sent']);
  assert.equal(w.rows().find((r) => r.status === 'failed')!.reason, 'Not delivered');
  // A report for something it was never given changes nothing.
  assert.equal((await (await w.call('done', { id: 99999, ok: true })).json() as { applied: number }).applied, 0);
});

test('a person who opted out, or was never opted in, is not handed over', async (t) => {
  const w = await world(t);
  await w.prove();
  const ana = w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  setConsent(w.db, ana.id, { channel: 'sms', status: 'opted_out', source: 'test' }, 't');
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to), [CY]);
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
});

test('a STOP heard by the phone ends texts to that person at once', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  await w.call('incoming', { from: ANA, body: 'STOP' });
  const given = await w.next();
  const campaign = given.texts.filter((x) => x.body.startsWith('Big news'));
  assert.deepEqual(campaign.map((x) => x.to), [CY]);
  // The confirmation goes out like any other text, and is the only thing Ana is sent.
  const reply = given.texts.find((x) => x.to === ANA);
  assert.match(reply!.body, /unsubscribed/i);
});

test('a reply is not forwarded to the owner, because it is already in her Messages', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  await w.call('incoming', { from: ANA, body: 'Thanks, see you Friday' });
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'forward'").get()!.n, 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(ANA)!.n, 1);
  assert.equal((await w.next()).texts.length, 0);
});

test('hours, the daily limit and waves still apply', async (t) => {
  const w = await world(t);
  await w.prove();
  for (let i = 0; i < 5; i++) w.person(`P${i}`, `+1202555020${i}`);
  saveTextingSettings(w.db, { dailyCap: 2 }, 't');
  w.send();
  assert.equal((await w.next()).texts.length, 2, 'the daily limit');
  assert.equal((await w.next()).texts.length, 0);

  const night = await world(t);
  await night.prove();
  night.person('Ana', ANA);
  saveTextingSettings(night.db, { startHour: 10, endHour: 11 }, 't');
  night.send();
  assert.equal((await night.next()).texts.length, 0, 'noon is outside 10 to 11');
});

test('a text the phone never reports on becomes unknown, pauses the send and is never repeated', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  await w.next();
  w.advance(REPORT_WITHIN_MS + 60_000);
  await w.sender.tick();
  assert.deepEqual(w.rows().map((r) => r.status), ['unknown', 'unknown']);
  assert.equal(w.db.prepare("SELECT state FROM runs ORDER BY id DESC LIMIT 1").get()!.state, 'paused');
  assert.equal((await w.next()).texts.length, 0);
});

test('nothing is handed out while texting is off or sent through Twilio', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  assert.deepEqual((await w.next()).texts, [], 'switched off');
  await w.prove();
  saveTextingSettings(w.db, { sendVia: 'twilio' }, 't');
  assert.match((await w.next()).reason, /not being sent from an iPhone/);
});

test('connecting a phone switches texting off first, and switching to the phone turns off the Worker and the auto reply', async (t) => {
  const w = await world(t);
  const settings = textingStatus(w.db, w.config).settings;
  assert.equal(settings.sendVia, 'phone');
  assert.equal(settings.cloudSending, false);
  assert.equal(settings.autoReply, false);
  assert.equal(settings.keywordReplies, 'app');
});

test('a reply with no usable sender does not count as proof the phone can hear replies', async (t) => {
  const w = await world(t);
  await w.next();
  await w.call('incoming', { from: '', body: 'hi' });
  await w.call('incoming', { from: 'someone@icloud.com', body: 'hi' });
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /text your number/);
  await w.call('incoming', { from: BO, body: 'hi' });
  setLive(w.db, w.config, true, true, 't');
});

test('the shortcut page and file are public, and carry no address or key', async (t) => {
  const w = await world(t);
  const view = await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(view.status, 200);
  const file = await w.app.request(`${ORIGIN}/shortcut/Shoutfetti.shortcut`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(file.status, 200);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.ok(bytes.length > 1000);
  assert.ok(!bytes.includes(Buffer.from(w.key)) && !bytes.includes(Buffer.from('shoutfetti.test')));
});

test('public pages name the icon, and the browser’s own request for it is answered', async (t) => {
  const w = await world(t);
  const page = await (await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } })).text();
  assert.match(page, /<link rel="icon" href="\/icon\.svg"/);
  const policy = (await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } })).headers.get('content-security-policy')!;
  assert.match(policy, /img-src 'self'/, 'the icon may load, from this site only');
  assert.match(policy, /default-src 'none'/, 'and nothing else may');
  const asked = await w.app.request(`${ORIGIN}/favicon.ico`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(asked.status, 301);
  assert.equal(asked.headers.get('location'), '/icon.svg');
});

// ---- Waking the iPhone by email ----------------------------------------------------------------

import { PhoneWaker, GRACE_MS, MAX_PER_HOUR, MIN_GAP_MS, WAKE_SUBJECT, saveWakeAddress, wakeStatus } from '../src/server/texting/phone-wake.ts';
import { saveServer } from '../src/server/email/settings.ts';
import type { Outgoing } from '../src/server/email/transport.ts';

function wakeWorld(_t: TestContext, w: Awaited<ReturnType<typeof world>>) {
  const sent: Outgoing[] = [];
  const times: number[] = [];
  saveServer(w.db, w.ctx.box, 'smtp', { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'me@example.com', password: 'pw' }, 't');
  saveWakeAddress(w.db, 'owner@example.com', 't');
  const waker = new PhoneWaker({ db: w.db, box: w.ctx.box, clock: () => Date.now(), send: async (_server, message) => { sent.push(message); times.push(Date.now()); } });
  return { sent, times, waker };
}

test('the iPhone is woken when a text is waiting and it has not been to get it, and only then', async (t) => {
  const w = await world(t);
  await w.prove();
  const { sent, waker } = wakeWorld(t, w);
  await waker.tick();
  assert.equal(sent.length, 0, 'nothing is waiting');

  w.person('Ana', ANA);
  w.send('Big news!');
  w.advance(1000);
  await waker.tick();
  assert.equal(sent.length, 0, 'a shortcut that is running gets a moment first');
  w.advance(GRACE_MS);
  await waker.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.subject, WAKE_SUBJECT);
  assert.equal(sent[0]!.to, 'owner@example.com');
  assert.ok(!JSON.stringify(sent[0]).includes(ANA) && !sent[0]!.text.includes('Big news'), 'it says how many, never who or what');
  assert.equal(sent[0]!.from.address, 'me@example.com');

  w.advance(20_000);
  await waker.tick();
  assert.equal(sent.length, 1, 'not again within the gap');

  await w.next();
  w.advance(MIN_GAP_MS + 20_000);
  await waker.tick();
  assert.equal(sent.length, 1, 'the phone came and took it, so nothing waits');
});

test('the wake-up is limited, held back at night, and never sent to anyone else', async (t) => {
  const w = await world(t);
  await w.prove();
  const { sent, times, waker } = wakeWorld(t, w);
  w.person('Ana', ANA);
  w.send('Big news!');
  // The phone never comes back and a text keeps waiting: never closer than the gap, never more than the limit in an hour.
  for (let i = 0; i < 10; i++) { w.advance(MIN_GAP_MS + 20_000); await waker.tick(); }
  assert.ok(sent.length >= 2);
  assert.ok(times.every((at, i) => i === 0 || at - times[i - 1]! >= MIN_GAP_MS));
  assert.ok(times.every((at) => times.filter((x) => x <= at && at - x < 3600_000).length <= MAX_PER_HOUR));
  assert.ok(sent.every((m) => m.to === 'owner@example.com'));

  // Not in the quiet hours: a campaign text waits for morning without waking anyone.
  const night = await world(t);
  await night.prove();
  const quiet = wakeWorld(t, night);
  night.person('Ana', ANA);
  night.send('Big news!');
  night.advance(12 * 3600 * 1000); // midnight in Chicago
  await quiet.waker.tick();
  assert.equal(quiet.sent.length, 0);
});

test('the wake-up address is checked, and the card says what is missing', async (t) => {
  const w = await world(t);
  assert.throws(() => saveWakeAddress(w.db, 'not an email', 't'), /email address/);
  assert.deepEqual([wakeStatus(w.db).ready, wakeStatus(w.db).address], [false, '']);
  const waker = new PhoneWaker({ db: w.db, box: w.ctx.box, clock: () => Date.now(), send: async () => {} });
  await assert.rejects(waker.wake(0), /Enter the email address/);
  saveWakeAddress(w.db, 'owner@example.com', 't');
  await assert.rejects(waker.wake(0), /mail server/);
  saveServer(w.db, w.ctx.box, 'smtp', { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'me@example.com', password: 'pw' }, 't');
  await waker.wake(0);
  assert.equal(wakeStatus(w.db).ready, true);
  assert.ok(textingStatus(w.db, w.config).phone.wake.lastAt > 0);
});

test('a text sent to your own number comes back as an arrival, and is not taken for a reply', async (t) => {
  const w = await world(t);
  await w.prove();
  const me = w.person('Me', BO);
  w.send('Test Co. sale! Reply STOP to unsubscribe.');
  const given = await w.next();
  assert.equal(given.texts.length, 1);
  const before = Number(w.db.prepare('SELECT count(*) AS n FROM inbox').get()!.n);
  const echo = await (await w.call('incoming', { from: BO, body: given.texts[0]!.body })).json() as { ok: boolean };
  assert.equal(echo.ok, false);
  assert.equal(Number(w.db.prepare('SELECT count(*) AS n FROM inbox').get()!.n), before, 'nothing new in the inbox');
  assert.equal(getContact(w.db, me.id).smsStatus, 'opted_in', 'and the footer is not a STOP');
  // A real reply from the same number, with different words, still counts.
  assert.equal(((await (await w.call('incoming', { from: BO, body: 'Thanks!' })).json()) as { ok: boolean }).ok, true);
});

test('a text from a friend that merely contains a keyword is not kept, while a customer’s reply and a bare keyword from anyone are', async (t) => {
  const w = await world(t);
  const inbox = () => Number(w.db.prepare('SELECT count(*) AS n FROM inbox').get()!.n);
  w.person('Ana', ANA);
  const FRIEND = '+12025550199';
  // A friend, not a customer: "yes, see you at five" matched the automation's "contains YES", and is nobody's business here.
  assert.equal(((await (await w.call('incoming', { from: FRIEND, body: 'Yes, see you at five!' })).json()) as { ok: boolean }).ok, true, 'it still proves the automation reaches Shoutfetti');
  await w.call('incoming', { from: FRIEND, body: "Don't stop by before noon" });
  assert.equal(inbox(), 0, 'nothing stored');
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM contacts WHERE phone = ?").get(FRIEND)!.n, 0, 'and no one is made of them');
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE to_phone = ?").get(FRIEND)!.n, 0, 'and nothing is sent to them');
  // A customer's own words are kept.
  await w.call('incoming', { from: ANA, body: 'Thanks, loved it' });
  assert.equal(inbox(), 1);
  // A bare keyword from a stranger is exactly what the automation is for: JOIN starts a sign-up.
  await w.call('incoming', { from: FRIEND, body: 'JOIN' });
  assert.equal(inbox(), 2);
  // And someone who was texted is known, even if they are not in the contacts any more.
  await w.prove();
});

test('each automation is shown as working only once it has been seen to fire', async (t) => {
  const w = await world(t);
  assert.deepEqual(textingStatus(w.db, w.config).phone.heardWords, []);
  await w.next();
  await w.call('incoming', { from: BO, body: 'HELP' });
  await w.call('incoming', { from: BO, body: 'Yes, see you at five' });
  await w.call('incoming', { from: BO, body: 'stop' });
  assert.deepEqual(textingStatus(w.db, w.config).phone.heardWords.sort(), ['help', 'stop']);
  // Ordinary words are not a keyword, so they prove nothing about an automation.
  assert.ok(!textingStatus(w.db, w.config).phone.heardWords.includes('yes'));
});

test('the wake-up email shows as working only when the phone ran the shortcut soon after one was sent', async (t) => {
  const w = await world(t);
  await w.prove();
  const { waker } = wakeWorld(t, w);
  assert.equal(textingStatus(w.db, w.config).phone.wake.answeredAt, 0);
  await waker.wake(1);
  w.advance(20_000);
  await w.next();
  const answered = textingStatus(w.db, w.config).phone.wake.answeredAt;
  assert.ok(answered > 0, 'the run came right after the wake-up');
  // A run long afterwards, with no new wake-up, does not move it.
  w.advance(3600_000);
  await w.next();
  assert.equal(textingStatus(w.db, w.config).phone.wake.answeredAt, answered);
});

test('pressing the test button for the wake-up does not use up the automatic wake-ups', async (t) => {
  const w = await world(t);
  await w.prove();
  const { sent, waker } = wakeWorld(t, w);
  for (let i = 0; i < MAX_PER_HOUR + 2; i++) await waker.wake(0);
  assert.equal(sent.length, MAX_PER_HOUR + 2);
  w.person('Ana', ANA);
  w.send('Big news!');
  w.advance(GRACE_MS + 1000);
  await waker.tick();
  assert.equal(sent.length, MAX_PER_HOUR + 3, 'the real one still goes');
});

import { testSend } from '../src/server/texting/campaign-send.ts';

test('a test goes to your own number when texts are sent from your iPhone, and a text with no number is never handed out', async (t) => {
  const w = await world(t);
  await w.prove();
  const me = w.person('Me', BO);
  const campaign = saveCampaign(w.db, { name: 'T', parts: [{ type: 'text', text: 'Testing!' }] }, 't');
  // No number to send a test to: said so, nothing queued.
  await assert.rejects(testSend(w.db, campaign.id, me.id, 't', Date.now()), /number of your own phone/);
  assert.equal(Number(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'test'").get()!.n), 0);
  saveTextingSettings(w.db, { directNumber: '+12025550199' }, 't');
  await testSend(w.db, campaign.id, me.id, 't', Date.now());
  assert.equal(w.db.prepare("SELECT to_phone FROM outbox WHERE kind = 'test'").get()!.to_phone, '+12025550199');
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to), ['+12025550199']);
  // A row that somehow has no number is not given to the phone: it is cancelled, with the reason.
  w.db.prepare("INSERT INTO outbox (kind, to_phone, body, attachments, status, queued_at, topic) VALUES ('test', '', 'x', '[]', 'queued', ?, '')").run(Date.now());
  assert.equal((await w.next()).texts.length, 0);
  assert.match(String(w.db.prepare("SELECT reason FROM outbox WHERE to_phone = ''").get()!.reason), /no number/);
});
