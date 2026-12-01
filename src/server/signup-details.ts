// Details from the sign-up form, applied only after the person proves a phone or address is theirs.
import { getContact, normalizeFields, updateContact } from './contacts.ts';
import type { DB } from './db.ts';

/** Only fills blanks: an unconfirmed form must never overwrite what the owner already knows. */
export function fillBlanks(db: DB, id: number, details: Partial<Record<'firstName' | 'lastName' | 'birthday' | 'email' | 'phone' | 'language', string>>): void {
  const contact = getContact(db, id);
  const merged = { ...contact, tags: [...contact.tags], custom: { ...contact.custom } };
  let changed = false;
  for (const key of ['firstName', 'lastName', 'birthday', 'email', 'phone', 'language'] as const) {
    if (details[key] && !merged[key]) {
      merged[key] = details[key]!;
      changed = true;
    }
  }
  if (!changed) return;
  try {
    updateContact(db, id, normalizeFields(db, merged), 'customer');
  } catch {
    // For example, another contact already has that number.
  }
}

/** The contact already made by the other half (text or email) of the same form. */
export function linkedContact(db: DB, submission: string | undefined) {
  if (!submission) return null;
  const row = db.prepare('SELECT contact_id FROM signup_links WHERE submission = ?').get(submission);
  return row ? getContact(db, Number(row.contact_id)) : null;
}

export function remember(db: DB, submission: string | undefined, contactId: number): void {
  if (submission) db.prepare('INSERT OR IGNORE INTO signup_links (submission, contact_id) VALUES (?, ?)').run(submission, contactId);
}
