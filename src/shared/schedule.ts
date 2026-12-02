// When a repeating send is due: every month, every week, or around a holiday or a date each year.
// Pure date arithmetic, in the business's own time zone, so it can be tested and shown in the app.
import { msg } from './i18n/core.ts';

export type HolidayKey =
  | 'new-year' | 'valentines' | 'st-patricks' | 'easter' | 'mothers-day' | 'memorial-day' | 'fathers-day' | 'july-4'
  | 'labor-day' | 'halloween' | 'thanksgiving' | 'black-friday' | 'cyber-monday' | 'christmas-eve' | 'christmas' | 'new-years-eve'
  | 'spring' | 'summer' | 'fall' | 'winter' | 'back-to-school';

export type Rule =
  /** `day` 1 to 28, or 31 for the last day of the month. */
  | { kind: 'monthly'; day: number; hour: number }
  /** `weekday` 0 (Sunday) to 6. */
  | { kind: 'weekly'; weekday: number; hour: number }
  | { kind: 'holiday'; holiday: HolidayKey; daysBefore: number; hour: number }
  | { kind: 'date'; month: number; day: number; daysBefore: number; hour: number };

interface Ymd { year: number; month: number; day: number }

/** The nth (1 to 4) given weekday of a month, or the last one when n is 0. */
function weekdayOf(year: number, month: number, weekday: number, n: number): Ymd {
  if (n === 0) {
    const last = new Date(Date.UTC(year, month, 0));
    return { year, month, day: last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7) };
  }
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return { year, month, day: 1 + ((weekday - first + 7) % 7) + (n - 1) * 7 };
}

/** The Sunday of Easter (the "Anonymous Gregorian" computation). */
function easter(year: number): Ymd {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { year, month, day: ((h + l - 7 * m + 114) % 31) + 1 };
}

const fixed = (month: number, day: number) => (year: number): Ymd => ({ year, month, day });
const plusDays = (date: Ymd, days: number): Ymd => {
  const t = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
};

/** United States dates, which is what the texting rules and the sign-up wording here are written for. */
export const HOLIDAYS: Array<{ key: HolidayKey; name: string; on: (year: number) => Ymd }> = [
  { key: 'new-year', name: msg('New Year’s Day'), on: fixed(1, 1) },
  { key: 'valentines', name: msg('Valentine’s Day'), on: fixed(2, 14) },
  { key: 'st-patricks', name: msg('St. Patrick’s Day'), on: fixed(3, 17) },
  { key: 'spring', name: msg('First day of spring'), on: fixed(3, 20) },
  { key: 'easter', name: msg('Easter'), on: easter },
  { key: 'mothers-day', name: msg('Mother’s Day'), on: (y) => weekdayOf(y, 5, 0, 2) },
  { key: 'memorial-day', name: msg('Memorial Day'), on: (y) => weekdayOf(y, 5, 1, 0) },
  { key: 'fathers-day', name: msg('Father’s Day'), on: (y) => weekdayOf(y, 6, 0, 3) },
  { key: 'summer', name: msg('First day of summer'), on: fixed(6, 21) },
  { key: 'july-4', name: msg('Independence Day (July 4)'), on: fixed(7, 4) },
  { key: 'back-to-school', name: msg('Back to school (August 1)'), on: fixed(8, 1) },
  { key: 'labor-day', name: msg('Labor Day'), on: (y) => weekdayOf(y, 9, 1, 1) },
  { key: 'fall', name: msg('First day of fall'), on: fixed(9, 22) },
  { key: 'halloween', name: msg('Halloween'), on: fixed(10, 31) },
  { key: 'thanksgiving', name: msg('Thanksgiving'), on: (y) => weekdayOf(y, 11, 4, 4) },
  { key: 'black-friday', name: msg('Black Friday'), on: (y) => plusDays(weekdayOf(y, 11, 4, 4), 1) },
  { key: 'cyber-monday', name: msg('Cyber Monday'), on: (y) => plusDays(weekdayOf(y, 11, 4, 4), 4) },
  { key: 'winter', name: msg('First day of winter'), on: fixed(12, 21) },
  { key: 'christmas-eve', name: msg('Christmas Eve'), on: fixed(12, 24) },
  { key: 'christmas', name: msg('Christmas'), on: fixed(12, 25) },
  { key: 'new-years-eve', name: msg('New Year’s Eve'), on: fixed(12, 31) },
];

export const holidayOn = (key: HolidayKey, year: number): Ymd | null => HOLIDAYS.find((h) => h.key === key)?.on(year) ?? null;

// ---- Time zones --------------------------------------------------------------------------------

const formats = new Map<string, Intl.DateTimeFormat>();
function localParts(zone: string, at: number): { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number } {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formats.set(zone, format);
  }
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  const weekday = new Date(Date.UTC(p.year!, p.month! - 1, p.day!)).getUTCDay();
  return { year: p.year!, month: p.month!, day: p.day!, hour: p.hour!, minute: p.minute!, second: p.second!, weekday };
}

/** The moment it is `hour`:00 on this calendar date in this time zone. Handles the days the clocks change. */
export function atLocal(date: Ymd, hour: number, zone: string): number {
  const wall = Date.UTC(date.year, date.month - 1, date.day, hour);
  const offset = (t: number) => {
    const p = localParts(zone, t);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  const first = wall - offset(wall);
  return wall - offset(first);
}

const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The first time this rule is due after `after`, as milliseconds since 1970. */
export function nextDue(rule: Rule, after: number, zone: string): number {
  const here = localParts(zone, after);
  if (rule.kind === 'monthly') {
    for (let i = 0; i < 4; i++) {
      const month = ((here.month - 1 + i) % 12) + 1;
      const year = here.year + Math.floor((here.month - 1 + i) / 12);
      const day = rule.day >= 31 ? lastDayOf(year, month) : Math.min(rule.day, lastDayOf(year, month));
      const at = atLocal({ year, month, day }, rule.hour, zone);
      if (at > after) return at;
    }
  } else if (rule.kind === 'weekly') {
    for (let i = 0; i < 9; i++) {
      const day = plusDays({ year: here.year, month: here.month, day: here.day }, i);
      if (new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay() !== rule.weekday) continue;
      const at = atLocal(day, rule.hour, zone);
      if (at > after) return at;
    }
  } else {
    for (let year = here.year; year <= here.year + 2; year++) {
      const on = rule.kind === 'holiday'
        ? holidayOn(rule.holiday, year)!
        : { year, month: rule.month, day: Math.min(rule.day, lastDayOf(year, rule.month)) };
      const at = atLocal(plusDays(on, -rule.daysBefore), rule.hour, zone);
      if (at > after) return at;
    }
  }
  throw new Error('No time could be worked out for this rule.');
}

/** The next few times, for showing on a calendar. */
export function upcoming(rule: Rule, from: number, zone: string, count: number, until = Infinity): number[] {
  const out: number[] = [];
  let at = from;
  while (out.length < count) {
    at = nextDue(rule, at, zone);
    if (at > until) break;
    out.push(at);
  }
  return out;
}

/** A rule from loose input, or an error message that says what is wrong. */
export function parseRule(input: unknown): { rule: Rule } | { error: string } {
  const r = input as Record<string, unknown> | null;
  const whole = (v: unknown, low: number, high: number) => Number.isInteger(v) && (v as number) >= low && (v as number) <= high;
  if (!r || typeof r !== 'object') return { error: msg('Choose when it repeats.') };
  if (!whole(r.hour, 6, 21)) return { error: msg('Choose an hour between 6 AM and 9 PM.') };
  const hour = r.hour as number;
  if (r.kind === 'monthly') {
    if (!(whole(r.day, 1, 28) || r.day === 31)) return { error: msg('Choose a day from 1 to 28, or the last day of the month.') };
    return { rule: { kind: 'monthly', day: r.day as number, hour } };
  }
  if (r.kind === 'weekly') {
    if (!whole(r.weekday, 0, 6)) return { error: msg('Choose a day of the week.') };
    return { rule: { kind: 'weekly', weekday: r.weekday as number, hour } };
  }
  const daysBefore = r.daysBefore === undefined ? 0 : r.daysBefore;
  if (!whole(daysBefore, 0, 60)) return { error: msg('Days before must be from 0 to 60.') };
  if (r.kind === 'holiday') {
    if (!HOLIDAYS.some((h) => h.key === r.holiday)) return { error: msg('Choose a holiday.') };
    return { rule: { kind: 'holiday', holiday: r.holiday as HolidayKey, daysBefore: daysBefore as number, hour } };
  }
  if (r.kind === 'date') {
    if (!whole(r.month, 1, 12) || !whole(r.day, 1, 31) || (r.day as number) > lastDayOf(2028, r.month as number)) return { error: msg('Choose a real date.') };
    return { rule: { kind: 'date', month: r.month as number, day: r.day as number, daysBefore: daysBefore as number, hour } };
  }
  return { error: msg('Choose when it repeats.') };
}
