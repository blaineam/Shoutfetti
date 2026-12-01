// Turns CSV and vCard files into one shape: a row of named values.
import { MAX_ROWS, readCsv } from './csv.ts';
import { msg } from '../shared/i18n/core.ts';
import { UserError } from './normalize.ts';

export interface InputRecord {
  line: number;
  /** Keys are canonical field names; custom fields are "custom:Name". Blank values are left out. */
  values: Record<string, string>;
}

export interface Records {
  records: InputRecord[];
  ignoredColumns: string[];
}

export const CSV_COLUMNS: Array<[key: string, header: string, ...aliases: string[]]> = [
  ['firstName', 'first_name', 'first name', 'firstname', 'given name'],
  ['lastName', 'last_name', 'last name', 'lastname', 'family name', 'surname'],
  ['preferredName', 'preferred_name', 'preferred name', 'nickname'],
  ['phone', 'phone', 'mobile', 'cell', 'phone number', 'mobile phone'],
  ['email', 'email', 'e-mail', 'email address', 'e-mail address'],
  ['birthday', 'birthday', 'birth date', 'birthdate', 'date of birth', 'dob'],
  ['street', 'street', 'address', 'street address'],
  ['city', 'city'],
  ['region', 'region', 'state', 'province'],
  ['postalCode', 'postal_code', 'postal code', 'zip', 'zip code'],
  ['skinType', 'skin_type', 'skin type'],
  ['shade', 'shade'],
  ['favoriteProducts', 'favorite_products', 'favorite products', 'favorites'],
  ['lastOrder', 'last_order', 'last order'],
  ['reorderDate', 'reorder_date', 'reorder date'],
  ['notes', 'notes', 'note'],
  ['tags', 'tags'],
  ['language', 'language'],
];

const ACTION_COLUMNS: typeof CSV_COLUMNS = [
  ['addTags', 'add_tags', 'add tags', 'tag', 'tags'],
  ['removeTags', 'remove_tags', 'remove tags'],
];

export function splitTags(value: string): string[] {
  return value.split(/[;|]/).map((t) => t.trim()).filter(Boolean);
}

export function fromCsv(text: string, customFields: string[], kind: 'contacts' | 'tag' | 'identify'): Records {
  const table = readCsv(text);
  const known = new Map<string, string>();
  const columns =
    kind === 'tag' ? [...CSV_COLUMNS.filter(([k]) => k === 'phone' || k === 'email'), ...ACTION_COLUMNS]
    : kind === 'identify' ? CSV_COLUMNS.filter(([k]) => k === 'phone' || k === 'email')
    : CSV_COLUMNS;
  for (const [key, ...names] of columns) for (const name of names) known.set(name, key);
  if (kind === 'contacts') {
    for (const field of customFields) {
      known.set(`custom:${field.toLowerCase()}`, `custom:${field}`);
      if (!known.has(field.toLowerCase())) known.set(field.toLowerCase(), `custom:${field}`);
    }
    // Read only so that "opted_out" can be honored; nothing here can opt anyone in.
    known.set('sms_status', 'smsStatus');
    known.set('email_status', 'emailStatus');
  }
  const keys = table.headers.map((h) => known.get(h.toLowerCase()) ?? null);
  const used = keys.filter((k): k is string => k !== null);
  const twice = used.find((k, i) => used.indexOf(k) !== i);
  if (twice) throw new UserError(msg('Two columns both mean "{twice}". Keep one.', { twice }));
  if (used.length === 0) throw new UserError(msg('None of the column names were recognized. Download a template to see them.'));
  return {
    ignoredColumns: table.headers.filter((h, i) => h && keys[i] === null),
    records: table.rows.map(({ line, values }) => ({
      line,
      values: Object.fromEntries(keys.flatMap((key, i) => (key && values[i] ? [[key, values[i]!]] : []))),
    })),
  };
}

const unescape = (v: string) => v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
const splitEscaped = (v: string, separator: ';' | ',') =>
  v.split(new RegExp(`(?<!\\\\)${separator}`)).map((s) => unescape(s).trim());

export function fromVcard(text: string): Records {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const records: InputRecord[] = [];
  let card: Record<string, string> | null = null;
  let phoneRank = -1;
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) {
      card = {};
      phoneRank = -1;
      continue;
    }
    if (!card) continue;
    if (/^END:VCARD/i.test(line)) {
      records.push({ line: records.length + 1, values: Object.fromEntries(Object.entries(card).filter(([, v]) => v)) });
      card = null;
      continue;
    }
    const match = line.match(/^(?:[A-Za-z0-9-]+\.)?([A-Za-z-]+)((?:;[^:]*)?):(.*)$/);
    if (!match) continue;
    const [, rawName, params, value] = match as unknown as [string, string, string, string];
    const name = rawName.toUpperCase();
    if (name === 'N') {
      const [family = '', given = ''] = splitEscaped(value, ';');
      card.lastName = family;
      card.firstName = given;
    } else if (name === 'FN' && !card.firstName && !card.lastName) {
      card.firstName = unescape(value).trim();
    } else if (name === 'NICKNAME') card.preferredName = unescape(value).trim();
    else if (name === 'TEL') {
      const rank = /FAX/i.test(params) ? -1 : /CELL|MOBILE|IPHONE/i.test(params) ? 2 : /PREF/i.test(params) ? 1 : 0;
      if (rank > phoneRank) {
        phoneRank = rank;
        card.phone = value.replace(/^tel:/i, '').trim();
      }
    } else if (name === 'EMAIL' && !card.email) card.email = value.trim();
    else if (name === 'BDAY') card.birthday = value.trim();
    else if (name === 'ADR' && !card.street && !card.city) {
      const [, , street = '', city = '', region = '', postal = ''] = splitEscaped(value, ';');
      Object.assign(card, { street: street.replace(/\n/g, ', '), city, region, postalCode: postal });
    } else if (name === 'NOTE') card.notes = unescape(value).trim();
    else if (name === 'CATEGORIES') card.tags = splitEscaped(value, ',').join(';');
  }
  if (records.length === 0) throw new UserError(msg('No contacts were found in that vCard file.'));
  if (records.length > MAX_ROWS) throw new UserError(msg('A file can have at most {count} contacts.', { count: MAX_ROWS }));
  return { records, ignoredColumns: [] };
}
