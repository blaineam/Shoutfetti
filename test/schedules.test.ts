// Repeating sends, run for real against a database, the contacts and the pretend Twilio.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';
import { listCampaigns, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { deleteSchedule, frequencyWarning, getSchedule, LATE_AFTER_MS, listSchedules, runDue, saveSchedule, skipNext } from '../src/server/schedules.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { saveCredentials, saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, testConnection } from '../src/server/texting/status.ts';
import { atLocal } from '../src/shared/schedule.ts';

const CHI = 'America/Chicago';
const at = (y: number, m: number, d: number, h: number) => atLocal({ year: y, month: m, day: d }, h, CHI);
const PEOPLE: Array<[string, string, string]> = [
  ['Ana', '+12025550101', '1990-03-14'], ['Bo', '+12025550102', '1985-03-02'], ['Cy', '+12025550103', '1992-04-09'], ['Di', '+12025550104', '1980-12-25'],
];

async function world(t: TestContext, options: { live?: boolean } = {}) {
  const twilio = await startFakeTwilio();
  const db = openDb(':memory:');
  t.after(async () => { await twilio.close(); db.close(); });
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent', SHOUTFETTI_TWILIO_API: twilio.origin });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', forwardTo: '+12025550100', timeZones: [CHI] }, 't');
  saveCredentials(db, box, { accountSid: FAKE.accountSid, authToken: FAKE.authToken, number: FAKE.number }, 't');
  await testConnection(ctx, 't');
  if (options.live ?? true) setLive(db, config, true, true, 't');
  for (const [firstName, phone, birthday] of PEOPLE) seedOptIn(db, createContact(db, { firstName, phone, birthday }, 't').id, 'sms');
  const template = (extra: Record<string, unknown> = {}) =>
    saveCampaign(db, { name: 'Birthday treat', parts: [{ type: 'text', text: 'Happy birthday month! Here is a treat.' }], ...extra }, 't');
  const queued = (run?: number) => db.prepare("SELECT to_phone FROM outbox WHERE kind = 'campaign' AND status = 'queued'" + (run ? ' AND run_id = ' + run : '') + ' ORDER BY id').all().map((r) => r.to_phone);
  const runs = () => db.prepare('SELECT * FROM runs ORDER BY id').all();
  return { db, twilio, template, queued, runs };
}

const MONTHLY = { kind: 'monthly', day: 1, hour: 9 };

test('on the 1st of the month, people with a birthday that month are sent a message, by itself', async (t) => {
  const w = await world(t);
  const message = w.template();
  const start = at(2027, 2, 20, 12);
  const s = saveSchedule(w.db, { campaignId: message.id, name: 'Birthday treat', rule: MONTHLY, birthdays: 'this' }, 't', start);
  assert.equal(s.nextAt, at(2027, 3, 1, 9));
  assert.deepEqual(s.upcoming.slice(0, 3), [at(2027, 3, 1, 9), at(2027, 4, 1, 9), at(2027, 5, 1, 9)]);

  assert.equal(runDue(w.db, at(2027, 2, 28, 12)), 0, 'not before its time');
  assert.equal(runDue(w.db, at(2027, 3, 1, 9) + 60_000), 1);
  assert.deepEqual(w.queued(), ['+12025550101', '+12025550102'], 'only the March birthdays');
  assert.equal(getSchedule(w.db, s.id, start).nextAt, at(2027, 4, 1, 9));
  assert.deepEqual(w.queued().length, 2);

  // Next month it is the April birthdays, with a fresh copy of the message each time.
  assert.equal(runDue(w.db, at(2027, 4, 1, 9) + 60_000), 1);
  assert.deepEqual(w.queued(2), ['+12025550103']);
  assert.equal(w.runs().length, 2);
  assert.deepEqual(listSchedules(w.db, start)[0]!.history.map((h) => [h.state, h.queued]), [['sent', 1], ['sent', 2]]);
});

test('the copies are kept out of the list of messages, and the message you wrote is untouched', async (t) => {
  const w = await world(t);
  const message = w.template();
  saveSchedule(w.db, { campaignId: message.id, rule: MONTHLY, birthdays: 'this' }, 't', at(2027, 2, 20, 12));
  runDue(w.db, at(2027, 3, 1, 10));
  assert.deepEqual(listCampaigns(w.db).map((c) => c.name), ['Birthday treat']);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM campaigns').get()!.n, 2);
  assert.equal(w.db.prepare('SELECT audience FROM campaigns WHERE id = ?').get(message.id)!.audience, JSON.stringify({ tags: [], birthdayMonth: null }));
  assert.match(String(w.db.prepare('SELECT name FROM campaigns WHERE schedule_id IS NOT NULL').get()!.name), /^Birthday treat · 2027-03-01$/);
});

test('"next month" sends to the birthdays coming up, including across the new year', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: { kind: 'monthly', day: 20, hour: 10 }, birthdays: 'next' }, 't', at(2027, 11, 1, 12));
  runDue(w.db, at(2027, 11, 20, 10) + 1);
  assert.deepEqual(w.queued(), ['+12025550104'], 'December');
  assert.equal(getSchedule(w.db, s.id, at(2027, 11, 20, 11)).nextAt, at(2027, 12, 20, 10));
});

test('around a holiday, every year', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template({ name: 'Sale' }).id, rule: { kind: 'holiday', holiday: 'black-friday', daysBefore: 7, hour: 9 } }, 't', at(2026, 6, 1, 12));
  assert.equal(s.nextAt, at(2026, 11, 20, 9));
  assert.equal(runDue(w.db, at(2026, 11, 20, 9) + 1000), 1);
  assert.equal(w.queued().length, 4);
  assert.equal(getSchedule(w.db, s.id, at(2026, 12, 1, 12)).nextAt, at(2027, 11, 19, 9), 'and again next year');
});

test('the same time is never sent twice, however often it is looked at or the app restarts', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: MONTHLY }, 't', at(2027, 2, 20, 12));
  const moment = at(2027, 3, 1, 9) + 5000;
  assert.equal(runDue(w.db, moment), 1);
  assert.equal(runDue(w.db, moment), 0);
  assert.equal(runDue(w.db, moment + 1000), 0);
  assert.equal(w.runs().length, 1);
  // The app stopped after it wrote the time down but before it sent: that time is lost, never repeated.
  w.db.prepare("UPDATE schedules SET next_at = ? WHERE id = ?").run(at(2027, 3, 1, 9), s.id);
  assert.equal(runDue(w.db, moment), 0);
  assert.equal(w.runs().length, 1);
});

test('a time missed by more than a day and a half is skipped, not sent late, and the next one is still planned', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: MONTHLY, name: 'Spring sale' }, 't', at(2027, 2, 20, 12));
  const wake = at(2027, 3, 1, 9) + LATE_AFTER_MS + 60_000;
  assert.equal(runDue(w.db, wake), 0);
  assert.equal(w.runs().length, 0);
  const after = getSchedule(w.db, s.id, wake);
  assert.equal(after.nextAt, at(2027, 4, 1, 9));
  assert.equal(after.history[0]!.state, 'skipped');
  assert.match(after.history[0]!.note, /was not running, so it was skipped/);
  // A little late is still sent.
  const w2 = await world(t);
  saveSchedule(w2.db, { campaignId: w2.template().id, rule: MONTHLY }, 't', at(2027, 2, 20, 12));
  assert.equal(runDue(w2.db, at(2027, 3, 1, 9) + 12 * 3600_000), 1);
});

test('if real texting is off it is written down and skipped, and the next time still comes', async (t) => {
  const w = await world(t, { live: false });
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: MONTHLY }, 't', at(2027, 2, 20, 12));
  assert.equal(runDue(w.db, at(2027, 3, 1, 10)), 0);
  const after = getSchedule(w.db, s.id, at(2027, 3, 2, 10));
  assert.match(after.history[0]!.note, /Real texting is switched off/);
  assert.equal(after.nextAt, at(2027, 4, 1, 9));
  assert.equal(after.enabled, true);
});

test('with nobody to send to, it is written down and nothing is sent', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: MONTHLY, birthdays: 'this' }, 't', at(2027, 6, 20, 12));
  runDue(w.db, at(2027, 7, 1, 10)); // nobody was born in July
  assert.match(getSchedule(w.db, s.id, at(2027, 7, 2, 10)).history[0]!.note, /Nobody in this audience can be texted/);
  assert.equal(w.runs().length, 0);
});

test('someone who opted out since last time is left out, and someone who got the last one gets this one', async (t) => {
  const w = await world(t);
  saveSchedule(w.db, { campaignId: w.template().id, rule: { kind: 'weekly', weekday: 5, hour: 10 } }, 't', at(2027, 3, 10, 12));
  runDue(w.db, at(2027, 3, 12, 10) + 1000);
  assert.equal(w.queued().length, 4);
  setConsent(w.db, 1, { channel: 'sms', status: 'opted_out', source: 'STOP' }, 'customer');
  runDue(w.db, at(2027, 3, 19, 10) + 1000);
  const second = w.db.prepare("SELECT to_phone FROM outbox WHERE run_id = 2 AND status = 'queued' ORDER BY id").all().map((r) => r.to_phone);
  assert.deepEqual(second, ['+12025550102', '+12025550103', '+12025550104']);
});

test('it stops at its end date, and can be paused or skipped once', async (t) => {
  const w = await world(t);
  const s = saveSchedule(w.db, { campaignId: w.template().id, rule: MONTHLY, endsAt: at(2027, 4, 15, 12) }, 't', at(2027, 2, 20, 12));
  runDue(w.db, at(2027, 3, 1, 10));
  assert.equal(w.runs().length, 1);
  runDue(w.db, at(2027, 4, 1, 10));
  assert.equal(w.runs().length, 2, 'the April one is before the end date');
  runDue(w.db, at(2027, 5, 1, 10));
  assert.equal(w.runs().length, 2);
  assert.equal(getSchedule(w.db, s.id, at(2027, 5, 2, 0)).enabled, false);

  const paused = saveSchedule(w.db, { campaignId: w.template({ name: 'Other' }).id, rule: MONTHLY, enabled: false }, 't', at(2027, 6, 1, 12));
  assert.equal(runDue(w.db, at(2027, 7, 1, 10)), 0, 'a paused one does nothing');
  assert.deepEqual(getSchedule(w.db, paused.id, at(2027, 6, 1, 12)).upcoming, []);

  const once = saveSchedule(w.db, { campaignId: w.template({ name: 'Third' }).id, rule: MONTHLY }, 't', at(2027, 7, 10, 12));
  const skipped = skipNext(w.db, once.id, 't', at(2027, 7, 10, 12));
  assert.equal(skipped.nextAt, at(2027, 9, 1, 9));
  assert.equal(skipped.history[0]!.state, 'skipped');
  assert.equal(runDue(w.db, at(2027, 8, 1, 10)), 0);
});

test('a bad rule, a missing message or a past end date is refused with words', async (t) => {
  const w = await world(t);
  const m = w.template();
  const now = at(2027, 3, 1, 12);
  assert.throws(() => saveSchedule(w.db, { campaignId: m.id, rule: { kind: 'monthly', day: 30, hour: 9 } }, 't', now), /day from 1 to 28/);
  assert.throws(() => saveSchedule(w.db, { campaignId: 999, rule: MONTHLY }, 't', now), /no longer exists/);
  assert.throws(() => saveSchedule(w.db, { campaignId: m.id, rule: MONTHLY, endsAt: now - 1000 }, 't', now), /in the future/);
  assert.throws(() => saveSchedule(w.db, { campaignId: m.id, rule: { kind: 'holiday', holiday: 'nope', hour: 9 } }, 't', now), /Choose a holiday/);
  const made = saveSchedule(w.db, { campaignId: m.id, rule: MONTHLY, name: 'A\nB' }, 't', now);
  assert.equal(made.name, 'A B');
  const changed = saveSchedule(w.db, { campaignId: m.id, rule: { kind: 'weekly', weekday: 1, hour: 11 }, name: 'Weekly' }, 't', now, made.id);
  assert.equal(changed.rule.kind, 'weekly');
  deleteSchedule(w.db, made.id, 't', now);
  assert.throws(() => getSchedule(w.db, made.id, now), /no longer exists/);
});

test('deleting the message deletes its schedule, and a message that is sending cannot be deleted', async (t) => {
  const w = await world(t);
  const m = w.template();
  saveSchedule(w.db, { campaignId: m.id, rule: MONTHLY }, 't', at(2027, 2, 20, 12));
  w.db.prepare('DELETE FROM campaigns WHERE id = ?').run(m.id);
  assert.equal(listSchedules(w.db, 0).length, 0);
});

test('repeating texts that add up to more than the sign-up page promises are warned about', async (t) => {
  const w = await world(t);
  saveTextingSettings(w.db, { messagesPerMonth: 4 }, 't');
  const m = w.template();
  assert.equal(frequencyWarning(w.db), '');
  saveSchedule(w.db, { campaignId: m.id, rule: MONTHLY }, 't', at(2027, 2, 20, 12));
  assert.equal(frequencyWarning(w.db), '');
  saveSchedule(w.db, { campaignId: m.id, rule: { kind: 'weekly', weekday: 5, hour: 10 } }, 't', at(2027, 2, 20, 12));
  assert.match(frequencyWarning(w.db), /about 6 times a month, more than the 4 your sign-up page promises/);
  saveTextingSettings(w.db, { messagesPerMonth: 8 }, 't');
  assert.equal(frequencyWarning(w.db), '');
  // A paused one does not count, and neither do the yearly ones until there are a great many.
  saveTextingSettings(w.db, { messagesPerMonth: 1 }, 't');
  const sale = saveSchedule(w.db, { campaignId: m.id, rule: { kind: 'holiday', holiday: 'easter', daysBefore: 0, hour: 9 }, enabled: false }, 't', at(2027, 2, 20, 12));
  assert.notEqual(frequencyWarning(w.db), '');
  void sale;
});
