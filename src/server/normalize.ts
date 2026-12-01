import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { MONTHS } from '../shared/template.ts';
import { msg } from '../shared/i18n/core.ts';

/** An input problem that is safe to show to the person. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function normalizePhone(input: string): string | null {
  if (!input.trim()) return null;
  const parsed = parsePhoneNumberFromString(input.trim(), 'US');
  if (!parsed?.isPossible()) throw new UserError(msg('"{trim}" is not a phone number.', { trim: input.trim() }));
  return parsed.number;
}

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  if (!email) return null;
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(email)) {
    throw new UserError(msg('"{trim}" is not an email address.', { trim: input.trim() }));
  }
  return email;
}

export interface Birthday {
  month: number | null;
  day: number | null;
  year: number | null;
}

/** Accepts 1980-03-04, --03-04, 19800304, 3/4, 3/4/1980, "March 4" and "4 March 1980". */
export function parseBirthday(input: string): Birthday {
  const text = input.trim();
  if (!text) return { month: null, day: null, year: null };
  const monthNamed = (name: string) => {
    const found = MONTHS.findIndex((m) => m.toLowerCase().startsWith(name.toLowerCase().slice(0, 3)));
    return found + 1;
  };
  let year: number | null = null;
  let month = 0;
  let day = 0;
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^(\d{4}|--)-?(\d{2})-?(\d{2})(T.*)?$/))) {
    year = m[1] === '--' ? null : Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  } else if ((m = text.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?$/))) {
    month = Number(m[1]);
    day = Number(m[2]);
    year = m[3] ? Number(m[3]) : null;
  } else if ((m = text.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/))) {
    month = monthNamed(m[1]!);
    day = Number(m[2]);
    year = m[3] ? Number(m[3]) : null;
  } else if ((m = text.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?(?:,?\s+(\d{4}))?$/))) {
    month = monthNamed(m[2]!);
    day = Number(m[1]);
    year = m[3] ? Number(m[3]) : null;
  }
  // Contacts apps use 1604 to mean "no year".
  if (year === 1604) year = null;
  // 2000 is a leap year, so February 29 is allowed when the year is unknown.
  const check = new Date(Date.UTC(year ?? 2000, month - 1, day));
  if (!month || !day || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new UserError(msg('"{text}" is not a birthday. Try 3/14 or 1980-03-14.', { text: text }));
  }
  return { month, day, year };
}
