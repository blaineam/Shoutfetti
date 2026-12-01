// Messages are stored as structured parts, never as text with placeholders in it.
import { msg } from './i18n/core.ts';

export type Part =
  | { type: 'text'; text: string }
  /** The contact's value, or the fallback (which may be empty) when there is none. */
  | { type: 'field'; field: string; fallback: string }
  /** A phrase that depends on a value: before + value + after, or `otherwise`. */
  | { type: 'phrase'; needs: string; before: string; showValue: boolean; after: string; otherwise: string };

export const BUILT_IN_FIELDS: Record<string, string> = {
  first_name: msg('First name'),
  last_name: msg('Last name'),
  full_name: msg('Full name'),
  birthday: msg('Birthday'),
  birthday_month: msg('Birthday month'),
  city: msg('City'),
  skin_type: msg('Skin type'),
  shade: msg('Shade'),
  favorite_products: msg('Favorite products'),
  last_order: msg('Last order'),
  reorder_date: msg('Reorder date'),
};

/** Private notes are deliberately absent: they can never be merged into a message. */
export interface MergeSource {
  firstName: string;
  lastName: string;
  preferredName: string;
  birthMonth: number | null;
  birthDay: number | null;
  city: string;
  skinType: string;
  shade: string;
  favoriteProducts: string;
  lastOrder: string;
  reorderDate: string;
  custom: Record<string, string>;
}

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const JUNK_VALUES = new Set(['n/a', 'na', 'null', 'undefined', 'nan', 'none', '-', '?', '#n/a', '#ref!', '#value!']);

function clean(value: string | undefined): string {
  const trimmed = (value ?? '').replace(/\s+/g, ' ').trim();
  return JUNK_VALUES.has(trimmed.toLowerCase()) ? '' : trimmed;
}

const CJK_NAME = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\s]+$/u;

const dateText = (language: string, month: number, day?: number) =>
  new Intl.DateTimeFormat(language, { month: 'long', ...(day ? { day: 'numeric' } : {}), timeZone: 'UTC' })
    .format(Date.UTC(2000, month - 1, day ?? 15));

export function mergeValues(c: MergeSource, language = 'en'): Record<string, string> {
  const first = clean(c.preferredName) || clean(c.firstName);
  const last = clean(c.lastName);
  const month = c.birthMonth && MONTHS[c.birthMonth - 1] ? dateText(language, c.birthMonth) : '';
  // Names written in Chinese, Japanese or Korean put the family name first.
  const full = !first || !last ? '' : CJK_NAME.test(first + last) ? `${last}${language === 'ja' ? ' ' : ''}${first}` : `${first} ${last}`;
  const values: Record<string, string> = {
    first_name: first,
    last_name: last,
    full_name: full,
    birthday: month && c.birthDay ? dateText(language, c.birthMonth!, c.birthDay) : '',
    birthday_month: month,
    city: clean(c.city),
    skin_type: clean(c.skinType),
    shade: clean(c.shade),
    favorite_products: clean(c.favoriteProducts),
    last_order: clean(c.lastOrder),
    reorder_date: clean(c.reorderDate),
  };
  for (const [key, value] of Object.entries(c.custom)) values[`custom:${key}`] = clean(value);
  return values;
}

export function isKnownField(field: string, customFields: string[]): boolean {
  if (Object.hasOwn(BUILT_IN_FIELDS, field)) return true;
  return field.startsWith('custom:') && customFields.includes(field.slice('custom:'.length));
}

const LEFTOVERS: Array<[RegExp, string]> = [
  [/[{}｛｝]/, 'a curly brace'],
  [/<<[^<>]*>>/, 'text between << >>'],
  [/%[A-Za-z_]{2,}%/, 'a %PLACEHOLDER%'],
  [/\[\s*(first|last|full)?[\s_-]*name\s*\]/i, 'a [name] placeholder'],
  [/\[\s*(birthday|city|shade|product)s?\s*\]/i, 'a [placeholder]'],
];

/** The last gate before anything is sent: returns why the text must not go out, or null. */
export function findLeftover(text: string): string | null {
  for (const [pattern, label] of LEFTOVERS) if (pattern.test(text)) return label;
  return null;
}

export function validateParts(parts: unknown, customFields: string[]): string[] {
  const problems: string[] = [];
  if (!Array.isArray(parts)) return ['The message is not in the expected format.'];
  const isString = (v: unknown): v is string => typeof v === 'string';
  for (const part of parts as Part[]) {
    if (part?.type === 'text' && isString(part.text)) {
      const found = findLeftover(part.text);
      if (found) problems.push(`The message contains ${found}. Use the buttons to insert contact details.`);
    } else if (part?.type === 'field' && isString(part.field)) {
      if (!isKnownField(part.field, customFields)) problems.push(`Unknown contact detail: ${part.field}`);
      // An empty string is a valid choice; a missing fallback is not.
      if (!isString(part.fallback)) problems.push('Every contact detail needs a fallback, even an empty one.');
    } else if (
      part?.type === 'phrase' && isString(part.needs) && isString(part.before) &&
      isString(part.after) && isString(part.otherwise) && typeof part.showValue === 'boolean'
    ) {
      if (!isKnownField(part.needs, customFields)) problems.push(`Unknown contact detail: ${part.needs}`);
    } else {
      problems.push('Part of the message is not in the expected format.');
    }
  }
  return [...new Set(problems)];
}

/** Joins pieces, tidying only the seams where a piece came out empty. */
function join(pieces: string[]): string {
  let out = '';
  let seam = false;
  for (const piece of pieces) {
    if (piece === '') {
      seam = true;
      continue;
    }
    let next = piece;
    if (seam) {
      if (/^[,.!?;:]/.test(next)) out = out.replace(/[ \t]+$/, '').replace(/[,;:]$/, '');
      if (out === '' || out.endsWith('\n')) next = next.replace(/^[ \t]*[,;:]?[ \t]*/, '');
      else if (/[ \t]$/.test(out)) next = next.replace(/^[ \t]+/, '');
      seam = false;
    }
    out += next;
  }
  if (seam) out = out.replace(/[ \t]+$/, '');
  return out;
}

export interface Rendered {
  text: string;
  /** Set when this message must not be sent. */
  blocked: string | null;
}

export function render(parts: Part[], values: Record<string, string>): Rendered {
  const lookup = (field: string) => (Object.hasOwn(values, field) ? values[field]! : '');
  const pieces = parts.map((part) => {
    if (part.type === 'text') return part.text;
    if (part.type === 'field') return lookup(part.field) || part.fallback;
    const value = lookup(part.needs);
    return value ? part.before + (part.showValue ? value : '') + part.after : part.otherwise;
  });
  const text = join(pieces).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const leftover = findLeftover(text);
  if (leftover) return { text, blocked: `Contains ${leftover}` };
  if (!text) return { text, blocked: 'The message is empty for this contact' };
  return { text, blocked: null };
}
