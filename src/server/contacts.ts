import type { Channel, ConsentEvent, ConsentStatus, Contact, ContactFields } from '../shared/types.ts';
import { audit, type DB, now, transaction } from './db.ts';
import { normalizeEmail, normalizePhone, parseBirthday, UserError } from './normalize.ts';
import { getSettings } from './settings.ts';
import { isLanguage, msg } from '../shared/i18n/core.ts';


/** How each stored detail is named when a message has to mention it. */
export const FIELD_NAMES: Record<string, string> = {
  firstName: msg('First name'), lastName: msg('Last name'), preferredName: msg('Preferred name'), phone: msg('Mobile number'),
  email: msg('Email'), birthday: msg('Birthday'), street: msg('Street'), city: msg('City'), region: msg('State'),
  postalCode: msg('ZIP code'), skinType: msg('Skin type'), shade: msg('Shade'), favoriteProducts: msg('Favorite products'),
  lastOrder: msg('Last order'), reorderDate: msg('Reorder date'), notes: msg('Notes'), tags: msg('Tags'), custom: msg('Extra fields'),
  language: msg('Language'),
};

export const TEXT_COLUMNS = {
  firstName: 'first_name', lastName: 'last_name', preferredName: 'preferred_name',
  street: 'street', city: 'city', region: 'region', postalCode: 'postal_code',
  skinType: 'skin_type', shade: 'shade', favoriteProducts: 'favorite_products',
  lastOrder: 'last_order', reorderDate: 'reorder_date', notes: 'notes', language: 'language',
} as const;

type Row = Record<string, string | number | null>;

function fromRow(row: Row): Contact {
  const two = (n: number) => String(n).padStart(2, '0');
  const month = row.birth_month as number | null;
  const day = row.birth_day as number | null;
  const text = Object.fromEntries(
    Object.entries(TEXT_COLUMNS).map(([key, column]) => [key, row[column] as string]),
  ) as Record<keyof typeof TEXT_COLUMNS, string>;
  return {
    ...text,
    id: row.id as number,
    phone: (row.phone as string | null) ?? '',
    email: (row.email as string | null) ?? '',
    birthday: month && day ? `${row.birth_year ?? '-'}-${two(month)}-${two(day)}` : '',
    birthMonth: month,
    birthDay: day,
    tags: JSON.parse(row.tags as string),
    custom: JSON.parse(row.custom as string),
    smsStatus: row.sms_status as ConsentStatus,
    emailStatus: row.email_status as ConsentStatus,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export function listContacts(db: DB): Contact[] {
  return db
    .prepare('SELECT * FROM contacts WHERE workspace_id = ? ORDER BY lower(last_name), lower(first_name), id')
    .all(db.workspace)
    .map((r) => fromRow(r as Row));
}

export function getContact(db: DB, id: number): Contact {
  const row = db.prepare('SELECT * FROM contacts WHERE id = ? AND workspace_id = ?').get(id, db.workspace);
  if (!row) throw new UserError(msg('That contact no longer exists.'), 404);
  return fromRow(row as Row);
}

export function displayName(c: Pick<Contact, 'firstName' | 'lastName' | 'preferredName' | 'phone' | 'email'>): string {
  return [c.preferredName || c.firstName, c.lastName].filter(Boolean).join(' ') || c.phone || c.email || 'Unnamed';
}

export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Map<string, string>();
  for (const tag of tags) {
    const value = String(tag).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (value && !seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export const emptyFields = (): ContactFields => ({
  firstName: '', lastName: '', preferredName: '', phone: '', email: '', birthday: '',
  street: '', city: '', region: '', postalCode: '', skinType: '', shade: '',
  favoriteProducts: '', lastOrder: '', reorderDate: '', notes: '', tags: [], custom: {}, language: '',
});

/** Validates input and puts phone, email, birthday and tags into their stored form. */
export function normalizeFields(db: DB, input: Partial<ContactFields>): ContactFields {
  const out = emptyFields();
  for (const key of Object.keys(TEXT_COLUMNS) as Array<keyof typeof TEXT_COLUMNS>) {
    const value = String(input[key] ?? '').trim();
    if (value.length > (key === 'notes' ? 5000 : 300)) throw new UserError(msg('{key} is too long.', { key: FIELD_NAMES[key] ?? key }));
    out[key] = value;
  }
  out.phone = normalizePhone(String(input.phone ?? '')) ?? '';
  out.email = normalizeEmail(String(input.email ?? '')) ?? '';
  const b = parseBirthday(String(input.birthday ?? ''));
  if (b.month) {
    const two = (n: number) => String(n).padStart(2, '0');
    out.birthday = `${b.year ?? '-'}-${two(b.month)}-${two(b.day!)}`;
  }
  if (out.language && !isLanguage(out.language)) throw new UserError(msg('Unknown language.'));
  out.tags = cleanTags(input.tags);
  const allowed = getSettings(db).customFields;
  for (const name of allowed) {
    const value = String(input.custom?.[name] ?? '').trim().slice(0, 300);
    if (value) out.custom[name] = value;
  }
  if (!out.firstName && !out.lastName && !out.preferredName && !out.phone && !out.email) {
    throw new UserError(msg('A contact needs a name, phone number or email address.'));
  }
  return out;
}

/** Adds tags to a contact, keeping the ones it has. Call inside a transaction. */
export function addTags(db: DB, id: number, tags: string[]): void {
  const c = getContact(db, id);
  const merged = cleanTags([...c.tags, ...tags]);
  if (merged.length !== c.tags.length) {
    db.prepare(`UPDATE contacts SET tags = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(JSON.stringify(merged), now(), id);
  }
}

export function isSuppressed(db: DB, channel: Channel, address: string): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM suppressions WHERE workspace_id = ? AND channel = ? AND address = ?')
      .get(db.workspace, channel, address),
  );
}

export function suppress(db: DB, channel: Channel, address: string, at = now()): void {
  db.prepare(
    'INSERT INTO suppressions (workspace_id, channel, address, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at',
  ).run(db.workspace, channel, address, at);
}

function recordConsent(db: DB, id: number, e: Omit<ConsentEvent, 'at'>): void {
  db.prepare(`UPDATE contacts SET ${e.channel === 'sms' ? 'sms_status' : 'email_status'} = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
    .run(e.status, now(), id);
  db.prepare(
    'INSERT INTO consent_events (contact_id, channel, status, address, source, wording, evidence, actor, at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, e.channel, e.status, e.address, e.source, e.wording, e.evidence, e.actor, now());
}

export function consentHistory(db: DB, contactId: number): ConsentEvent[] {
  return db
    .prepare('SELECT channel, status, address, source, wording, evidence, actor, at FROM consent_events WHERE contact_id = ? ORDER BY id DESC')
    .all(contactId) as unknown as ConsentEvent[];
}

function columnValues(f: ContactFields): Array<string | number | null> {
  const b = parseBirthday(f.birthday);
  return [
    ...Object.keys(TEXT_COLUMNS).map((k) => f[k as keyof typeof TEXT_COLUMNS]),
    f.phone || null, f.email || null, b.month, b.day, b.year,
    JSON.stringify(f.tags), JSON.stringify(f.custom),
  ];
}

const COLUMNS = [...Object.values(TEXT_COLUMNS), 'phone', 'email', 'birth_month', 'birth_day', 'birth_year', 'tags', 'custom'];

function assertPhoneFree(db: DB, phone: string, exceptId = 0): void {
  if (!phone) return;
  const other = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND phone = ? AND id != ?')
    .get(db.workspace, phone, exceptId);
  if (other) throw new UserError(msg('Another contact already has that phone number.'), 409);
}

/** Call inside a transaction. A new contact is never opted in. */
export function insertContact(db: DB, fields: ContactFields, actor: string): number {
  assertPhoneFree(db, fields.phone);
  const at = now();
  const result = db.prepare(
    `INSERT INTO contacts (workspace_id, ${COLUMNS.join(', ')}, created_at, updated_at)
     VALUES (?, ${COLUMNS.map(() => '?').join(', ')}, ?, ?)`,
  ).run(db.workspace, ...columnValues(fields), at, at);
  const id = Number(result.lastInsertRowid);
  for (const channel of ['sms', 'email'] as const) {
    const address = channel === 'sms' ? fields.phone : fields.email;
    if (address && isSuppressed(db, channel, address)) {
      recordConsent(db, id, { channel, status: 'opted_out', address, source: msg('suppression list'), wording: '', evidence: '', actor });
    }
  }
  return id;
}

/** Call inside a transaction. */
export function updateContact(db: DB, id: number, fields: ContactFields, actor: string): void {
  const before = getContact(db, id);
  assertPhoneFree(db, fields.phone, id);
  db.prepare(`UPDATE contacts SET ${COLUMNS.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
    .run(...columnValues(fields), now(), id);
  // Consent belongs to an address, so a new address starts over.
  for (const channel of ['sms', 'email'] as const) {
    const oldAddress = channel === 'sms' ? before.phone : before.email;
    const address = channel === 'sms' ? fields.phone : fields.email;
    if (oldAddress === address) continue;
    const status = channel === 'sms' ? before.smsStatus : before.emailStatus;
    const next: ConsentStatus =
      status === 'opted_out' || (address && isSuppressed(db, channel, address)) ? 'opted_out' : 'unknown';
    if (next === status) continue;
    recordConsent(db, id, { channel, status: next, address: address || null, source: msg('address changed'), wording: '', evidence: '', actor });
  }
}

export function createContact(db: DB, input: Partial<ContactFields>, actor: string): Contact {
  const id = transaction(db, () => insertContact(db, normalizeFields(db, input), actor));
  audit(db, actor, 'contact.create', `id ${id}`);
  return getContact(db, id);
}

export function editContact(db: DB, id: number, input: Partial<ContactFields>, actor: string): Contact {
  transaction(db, () => updateContact(db, id, normalizeFields(db, input), actor));
  audit(db, actor, 'contact.update', `id ${id}`);
  return getContact(db, id);
}

/** Call inside a transaction. Only the suppression record survives. */
export function removeContact(db: DB, id: number): void {
  const c = getContact(db, id);
  if (c.smsStatus === 'opted_out' && c.phone) suppress(db, 'sms', c.phone);
  if (c.emailStatus === 'opted_out' && c.email) suppress(db, 'email', c.email);
  db.prepare(`DELETE FROM contacts WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  // Some texting records are filed by number only, such as messages from before they were a contact.
  if (c.phone) {
    db.prepare('DELETE FROM inbox WHERE from_phone = ?').run(c.phone);
    db.prepare('DELETE FROM outbox WHERE to_phone = ?').run(c.phone);
    db.prepare('DELETE FROM signups WHERE phone = ?').run(c.phone);
    db.prepare('DELETE FROM signup_attempts WHERE phone = ?').run(c.phone);
  }
  if (c.email && !db.prepare(`SELECT 1 FROM contacts WHERE workspace_id = ${db.workspace} AND email = ?`).get(c.email)) {
    for (const table of ['email_outbox WHERE to_email', 'email_signups WHERE email', 'email_signup_attempts WHERE email', 'email_notices WHERE address']) {
      db.prepare(`DELETE FROM ${table} = ?`).run(c.email);
    }
  }
}

export function deleteContact(db: DB, id: number, actor: string): void {
  transaction(db, () => removeContact(db, id));
  audit(db, actor, 'contact.delete', `id ${id}`);
}

/** Call inside a transaction. */
export function optOut(db: DB, id: number, channel: Channel, source: string, actor: string, evidence = '', at?: string): void {
  const c = getContact(db, id);
  const address = (channel === 'sms' ? c.phone : c.email) || null;
  if (address) suppress(db, channel, address, at);
  // Someone sharing this address is opted out too.
  const sharing = address
    ? db.prepare(`SELECT id FROM contacts WHERE workspace_id = ? AND ${channel === 'sms' ? 'phone' : 'email'} = ?`)
        .all(db.workspace, address).map((r) => Number(r.id))
    : [id];
  for (const each of sharing) {
    const current = getContact(db, each);
    if ((channel === 'sms' ? current.smsStatus : current.emailStatus) === 'opted_out') continue;
    recordConsent(db, each, { channel, status: 'opted_out', address, source, wording: '', evidence, actor });
  }
}

/**
 * Consent changes made by the person running the business. Text opt-in is not possible here:
 * only the customer's own sign-up or JOIN message can do that.
 */
export function setConsent(
  db: DB,
  id: number,
  input: { channel: Channel; status: string; source?: string; wording?: string; evidence?: string },
  actor: string,
): Contact {
  const { channel, status } = input;
  if (channel !== 'sms' && channel !== 'email') throw new UserError(msg('Unknown channel.'));
  const source = String(input.source ?? '').trim().slice(0, 200) || msg('entered by operator');
  const wording = String(input.wording ?? '').trim().slice(0, 2000);
  const evidence = String(input.evidence ?? '').trim().slice(0, 2000);
  transaction(db, () => {
    if (status === 'opted_out') {
      optOut(db, id, channel, source, actor, evidence);
      return;
    }
    if (status !== 'opted_in' || channel !== 'email') {
      throw new UserError(
        channel === 'sms'
          ? msg('Only the customer can opt in to texts, with the sign-up form or by texting JOIN.')
          : 'That consent change is not allowed.',
        403,
      );
    }
    const c = getContact(db, id);
    if (!c.email) throw new UserError(msg('Add an email address first.'));
    if (!wording || !evidence || !input.source?.trim()) {
      throw new UserError(msg('Record how they agreed, the wording they saw, and your proof.'));
    }
    db.prepare('DELETE FROM suppressions WHERE workspace_id = ? AND channel = ? AND address = ?')
      .run(db.workspace, 'email', c.email);
    recordConsent(db, id, { channel, status: 'opted_in', address: c.email, source, wording, evidence, actor });
  });
  audit(db, actor, `consent.${channel}.${status}`, `id ${id}`);
  return getContact(db, id);
}

/**
 * Records a text opt-in. Only the handling of the customer's own YES calls this; no API route does.
 * Call inside a transaction.
 */
export function confirmTextOptIn(db: DB, id: number, source: string, wording: string, evidence: string): void {
  const c = getContact(db, id);
  db.prepare("DELETE FROM suppressions WHERE workspace_id = ? AND channel = 'sms' AND address = ?").run(db.workspace, c.phone);
  db.prepare(`UPDATE contacts SET sms_hold = '' WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  recordConsent(db, id, { channel: 'sms', status: 'opted_in', address: c.phone, source, wording, evidence, actor: 'customer' });
}

/**
 * Records an email opt-in proven by the confirmation link. Only that link's handling calls this.
 * Call inside a transaction.
 */
export function confirmEmailOptIn(db: DB, id: number, source: string, wording: string, evidence: string): void {
  const c = getContact(db, id);
  db.prepare("DELETE FROM suppressions WHERE workspace_id = ? AND channel = 'email' AND address = ?").run(db.workspace, c.email);
  // They just read mail at this address, so an old bounce no longer holds.
  db.prepare('DELETE FROM email_bounces WHERE address = ?').run(c.email);
  db.prepare(`UPDATE contacts SET email_hold = '' WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  recordConsent(db, id, { channel: 'email', status: 'opted_in', address: c.email, source, wording, evidence, actor: 'customer' });
}

/** The customer has asked to join and has not confirmed yet. Call inside a transaction. */
export function markPending(db: DB, id: number, channel: Channel, source: string, wording: string): void {
  const c = getContact(db, id);
  const status = channel === 'sms' ? c.smsStatus : c.emailStatus;
  // An email opt-out is not undone by an unconfirmed form that anyone could fill in.
  if (status === 'opted_in' || status === 'pending' || (channel === 'email' && status === 'opted_out')) return;
  recordConsent(db, id, {
    channel, status: 'pending', address: (channel === 'sms' ? c.phone : c.email) || null,
    source, wording, evidence: '', actor: 'customer',
  });
}

/** Demo data and tests only. The API has no route to this. */
export function seedOptIn(db: DB, id: number, channel: Channel): void {
  const c = getContact(db, id);
  transaction(db, () =>
    recordConsent(db, id, {
      channel, status: 'opted_in', address: channel === 'sms' ? c.phone : c.email,
      source: msg('demo data'), wording: msg('Fictional consent for demonstration'), evidence: '', actor: 'demo',
    }),
  );
}
