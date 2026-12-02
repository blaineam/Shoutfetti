// When repeating sends are due: holidays worked out correctly, in the business's own time zone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atLocal, HOLIDAYS, holidayOn, nextDue, parseRule, type Rule, upcoming } from '../src/shared/schedule.ts';

const CHI = 'America/Chicago';
const at = (iso: string) => Date.parse(iso);
const due = (rule: Rule, after: number) => nextDue(rule, after, CHI);
const local = (t: number, zone = CHI) => new Date(t).toLocaleString('sv-SE', { timeZone: zone }).replace(' ', 'T');

test('the holidays fall on the right days', () => {
  const day = (key: Parameters<typeof holidayOn>[0], year: number) => { const d = holidayOn(key, year)!; return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`; };
  assert.equal(day('easter', 2026), '2026-04-05');
  assert.equal(day('easter', 2027), '2027-03-28');
  assert.equal(day('easter', 2028), '2028-04-16');
  assert.equal(day('thanksgiving', 2026), '2026-11-26');
  assert.equal(day('thanksgiving', 2027), '2027-11-25');
  assert.equal(day('black-friday', 2026), '2026-11-27');
  assert.equal(day('cyber-monday', 2026), '2026-11-30');
  assert.equal(day('mothers-day', 2027), '2027-05-09');
  assert.equal(day('fathers-day', 2027), '2027-06-20');
  assert.equal(day('memorial-day', 2027), '2027-05-31');
  assert.equal(day('memorial-day', 2026), '2026-05-25');
  assert.equal(day('labor-day', 2027), '2027-09-06');
  assert.equal(day('christmas', 2027), '2027-12-25');
  assert.equal(new Set(HOLIDAYS.map((h) => h.key)).size, HOLIDAYS.length);
});

test('a time of day is kept across the days the clocks change', () => {
  // Clocks go forward on 2027-03-14 in Chicago, and back on 2027-11-07.
  assert.equal(local(atLocal({ year: 2027, month: 3, day: 13 }, 10, CHI)), '2027-03-13T10:00:00');
  assert.equal(local(atLocal({ year: 2027, month: 3, day: 14 }, 10, CHI)), '2027-03-14T10:00:00');
  assert.equal(local(atLocal({ year: 2027, month: 11, day: 7 }, 10, CHI)), '2027-11-07T10:00:00');
  assert.equal(atLocal({ year: 2027, month: 3, day: 14 }, 10, CHI) - atLocal({ year: 2027, month: 3, day: 13 }, 10, CHI), 23 * 3600_000);
  assert.equal(local(atLocal({ year: 2027, month: 1, day: 1 }, 9, 'Asia/Tokyo'), 'Asia/Tokyo'), '2027-01-01T09:00:00');
});

test('every month, on a day, at an hour', () => {
  const rule: Rule = { kind: 'monthly', day: 1, hour: 9 };
  assert.equal(local(due(rule, at('2027-03-17T17:00:00Z'))), '2027-04-01T09:00:00');
  assert.equal(local(due(rule, at('2027-03-01T00:00:00Z'))), '2027-03-01T09:00:00');
  assert.equal(local(due(rule, atLocal({ year: 2027, month: 3, day: 1 }, 9, CHI))), '2027-04-01T09:00:00', 'never the same moment twice');
  assert.equal(local(due(rule, at('2027-12-20T12:00:00Z'))), '2028-01-01T09:00:00');
  const last: Rule = { kind: 'monthly', day: 31, hour: 10 };
  assert.deepEqual(upcoming(last, at('2027-01-31T20:00:00Z'), CHI, 4).map((t) => local(t).slice(0, 10)), ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  assert.equal(local(due(last, at('2028-02-01T12:00:00Z'))).slice(0, 10), '2028-02-29', 'a leap year');
});

test('every week, on a day of the week', () => {
  const rule: Rule = { kind: 'weekly', weekday: 5, hour: 10 };
  assert.equal(local(due(rule, at('2027-03-17T17:00:00Z'))), '2027-03-19T10:00:00');
  assert.equal(local(due(rule, at('2027-03-19T16:00:00Z'))), '2027-03-26T10:00:00', 'after this Friday’s time has passed, next Friday');
});

test('around a holiday, some days before it, every year', () => {
  const rule: Rule = { kind: 'holiday', holiday: 'black-friday', daysBefore: 7, hour: 9 };
  assert.equal(local(due(rule, at('2026-06-01T12:00:00Z'))), '2026-11-20T09:00:00');
  assert.equal(local(due(rule, at('2026-11-21T12:00:00Z'))), '2027-11-19T09:00:00', 'after it has passed, the next year');
  const easter: Rule = { kind: 'holiday', holiday: 'easter', daysBefore: 14, hour: 10 };
  assert.deepEqual(upcoming(easter, at('2026-01-01T12:00:00Z'), CHI, 3).map((t) => local(t).slice(0, 10)), ['2026-03-22', '2027-03-14', '2028-04-02']);
  assert.equal(local(due({ kind: 'holiday', holiday: 'valentines', daysBefore: 0, hour: 9 }, at('2027-02-14T20:00:00Z'))).slice(0, 10), '2028-02-14');
});

test('on a date of your own, every year, and the 29th of February is the 28th in other years', () => {
  const rule: Rule = { kind: 'date', month: 2, day: 29, daysBefore: 0, hour: 9 };
  assert.deepEqual(upcoming(rule, at('2027-01-01T12:00:00Z'), CHI, 3).map((t) => local(t).slice(0, 10)), ['2027-02-28', '2028-02-29', '2029-02-28']);
  assert.equal(local(due({ kind: 'date', month: 9, day: 1, daysBefore: 10, hour: 8 }, at('2027-01-01T12:00:00Z'))), '2027-08-22T08:00:00');
});

test('a run of times can be limited to a window, for a calendar', () => {
  const rule: Rule = { kind: 'weekly', weekday: 1, hour: 9 };
  const found = upcoming(rule, at('2027-03-01T00:00:00Z'), CHI, 100, at('2027-04-01T00:00:00Z'));
  assert.equal(found.length, 5, 'the Mondays of March 2027');
});

test('rules are checked, and the message says what is wrong', () => {
  assert.deepEqual(parseRule({ kind: 'monthly', day: 1, hour: 9 }), { rule: { kind: 'monthly', day: 1, hour: 9 } });
  assert.deepEqual(parseRule({ kind: 'monthly', day: 31, hour: 21 }), { rule: { kind: 'monthly', day: 31, hour: 21 } });
  for (const bad of [null, 'x', { kind: 'monthly', day: 29, hour: 9 }, { kind: 'monthly', day: 1, hour: 3 }, { kind: 'weekly', weekday: 7, hour: 9 },
    { kind: 'holiday', holiday: 'nope', hour: 9 }, { kind: 'holiday', holiday: 'easter', daysBefore: 61, hour: 9 }, { kind: 'date', month: 2, day: 30, hour: 9 },
    { kind: 'date', month: 13, day: 1, hour: 9 }, { kind: 'yearly', hour: 9 }]) {
    assert.ok('error' in parseRule(bad), JSON.stringify(bad));
  }
  assert.deepEqual(parseRule({ kind: 'holiday', holiday: 'easter', hour: 10 }), { rule: { kind: 'holiday', holiday: 'easter', daysBefore: 0, hour: 10 } });
});
