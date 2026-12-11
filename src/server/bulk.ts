// Bulk actions. The web app, CSV uploads and the command line all come through here.
import type { BulkPreview, Channel, Contact, ContactFields, RowResult } from '../shared/types.ts';
import {
  cleanTags, displayName, FIELD_NAMES, emptyFields, insertContact, isSuppressed, listContacts,
  normalizeFields, optOut, removeContact, suppress, updateContact,
} from './contacts.ts';
import { CSV_COLUMNS, fromCsv, fromVcard, type InputRecord, type Records, splitTags } from './records.ts';
import { writeCsv } from './csv.ts';
import { audit, type DB } from './db.ts';
import { normalizeEmail, normalizePhone, UserError } from './normalize.ts';
import { applyPlan, savePlan } from './plans.ts';
import { getSettings } from './settings.ts';
import { msg } from '../shared/i18n/core.ts';

export const BULK_KINDS = ['import', 'update', 'tag', 'delete', 'opt-out'] as const;
export type BulkKind = (typeof BULK_KINDS)[number];

export interface BulkRequest {
  content: string;
  format?: 'csv' | 'vcard';
  /** opt-out only */
  channel?: Channel | 'both';
  /** Possible duplicates the person has chosen to add as new contacts. */
  createRows?: number[];
}

type Change =
  | { type: 'create'; fields: ContactFields; out: Channel[] }
  | { type: 'update'; id: number; fields: ContactFields; out: Channel[] }
  | { type: 'tag'; id: number; tags: string[] }
  | { type: 'delete'; id: number }
  | { type: 'opt_out'; ids: Array<[number, Channel]>; suppress: Array<[Channel, string]> };

interface Step {
  result: RowResult;
  change?: Change;
}

const step = (row: number, action: string, label: string, reason = '', change?: Change): Step => ({
  result: { row, action, label, reason },
  change,
});

const nameKey = (c: { firstName: string; lastName: string }) =>
  `${c.firstName} ${c.lastName}`.trim().toLowerCase().replace(/\s+/g, ' ');

function toFields(db: DB, values: Record<string, string>, base: ContactFields): ContactFields {
  const merged: ContactFields = { ...base, tags: [...base.tags], custom: { ...base.custom } };
  const target = merged as unknown as Record<string, string>;
  for (const [key, value] of Object.entries(values)) {
    if (key === 'tags') merged.tags = [...base.tags, ...splitTags(value)];
    else if (key.startsWith('custom:')) merged.custom[key.slice(7)] = value;
    else if (key !== 'smsStatus' && key !== 'emailStatus') target[key] = value;
  }
  return normalizeFields(db, merged);
}

const pickFields = (c: Contact): ContactFields =>
  Object.fromEntries(Object.keys(emptyFields()).map((k) => [k, c[k as keyof ContactFields]])) as unknown as ContactFields;

const sameFields = (a: ContactFields, b: ContactFields) =>
  JSON.stringify({ ...a, custom: Object.entries(a.custom).sort() }) ===
  JSON.stringify({ ...b, custom: Object.entries(b.custom).sort() });

function planImport(db: DB, records: InputRecord[], updateOnly: boolean, createRows: Set<number>): Step[] {
  const contacts = listContacts(db);
  const claimed = new Map<string, number>();
  const updating = new Map<number, number>();
  return records.map(({ line, values }) => {
    const label = [values.firstName, values.lastName].filter(Boolean).join(' ') || values.phone || values.email || '';
    try {
      const incoming = toFields(db, values, emptyFields());
      const wantsOut = (['sms', 'email'] as const).filter(
        (c) => values[`${c}Status`]?.toLowerCase().replace(/[\s-]/g, '_') === 'opted_out',
      );
      // A row is matched on its strongest identifier: phone, then email, then name.
      const identity = incoming.phone ? `phone ${incoming.phone}`
        : incoming.email ? `email ${incoming.email}`
        : `name ${nameKey(incoming)}`;
      const earlier = claimed.get(identity);
      if (earlier !== undefined) return step(line, 'skip', label, msg('Same person as row {earlier}', { earlier: earlier }));
      claimed.set(identity, line);
      if (incoming.email) claimed.set(`email ${incoming.email}`, line);

      let match = incoming.phone ? contacts.find((c) => c.phone === incoming.phone) : undefined;
      let doubt = '';
      if (!match && incoming.email) {
        const byEmail = contacts.filter((c) => c.email === incoming.email);
        const compatible = byEmail.filter((c) => !incoming.phone || !c.phone);
        if (byEmail.length === 1 && compatible.length === 1) match = compatible[0];
        else if (byEmail.length > 0) doubt = msg('An existing contact has the same email');
      }

      const alike = match ? [] : contacts.filter((c) => nameKey(c) !== '' && nameKey(c) === nameKey(incoming));
      if (!match) {
        // Running the same file again must not look like new work.
        const identical = contacts.find(
          (c) => nameKey(c) === nameKey(incoming) && c.phone === incoming.phone && c.email === incoming.email &&
            sameFields(pickFields(c), toFields(db, values, pickFields(c))),
        );
        if (identical && wantsOut.every((ch) => identical[`${ch}Status`] === 'opted_out')) {
          return step(line, 'skip', label, msg('Already up to date'));
        }
        if (!doubt && alike.length) doubt = msg('An existing contact has the same name');
      }

      if (match) {
        // Two updates to one contact would each start from the old data, and the second would undo the first.
        const already = updating.get(match.id);
        if (already !== undefined) {
          return step(line, 'fail', label, msg('Row {already} is the same contact. Combine the two rows.', { already: already }));
        }
        const fields = toFields(db, values, pickFields(match));
        const out = wantsOut.filter((ch) => match[`${ch}Status`] !== 'opted_out');
        if (sameFields(pickFields(match), fields) && out.length === 0) {
          return step(line, 'skip', label, msg('Already up to date'));
        }
        const changed = (Object.keys(fields) as Array<keyof ContactFields>).filter(
          (k) => JSON.stringify(fields[k]) !== JSON.stringify(match[k]),
        );
        const reason = [changed.length ? msg('Changes {join}', { join: changed.map((k) => FIELD_NAMES[k] ?? k).join(', ') }) : '', out.length ? msg('opts out') : '']
          .filter(Boolean).join('; ');
        updating.set(match.id, line);
        return step(line, 'update', displayName(match), reason, { type: 'update', id: match.id, fields, out });
      }
      if (updateOnly) return step(line, 'skip', label, msg('No matching contact'));
      if (doubt && !createRows.has(line)) return step(line, 'review', label, msg('{doubt}. Add only if this is a different person.', { doubt: doubt }));
      return step(line, 'create', label, '', { type: 'create', fields: incoming, out: wantsOut });
    } catch (error) {
      if (error instanceof UserError) return step(line, 'fail', label, error.message);
      throw error;
    }
  });
}

interface Target {
  phone: string;
  email: string;
  matches: Contact[];
}

function identify(contacts: Contact[], values: Record<string, string>): Target {
  const phone = normalizePhone(values.phone ?? '') ?? '';
  const email = normalizeEmail(values.email ?? '') ?? '';
  if (!phone && !email) throw new UserError(msg('Needs a phone number or email address.'));
  const matches = phone
    ? contacts.filter((c) => c.phone === phone)
    : contacts.filter((c) => c.email === email);
  if (phone && email && matches.length === 1 && matches[0]!.email && matches[0]!.email !== email &&
      contacts.some((c) => c.email === email)) {
    throw new UserError(msg('The phone and email belong to different contacts.'));
  }
  return { phone, email, matches };
}

function planByIdentity(
  db: DB, records: InputRecord[], kind: 'tag' | 'delete' | 'opt-out', channel: Channel | 'both',
): Step[] {
  const contacts = listContacts(db);
  const seen = new Set<string>();
  return records.map(({ line, values }) => {
    const label = values.phone || values.email || '';
    try {
      const target = identify(contacts, values);
      const name = target.matches[0] ? displayName(target.matches[0]) : label;

      if (kind === 'opt-out') {
        const channels: Channel[] = channel === 'both' ? ['sms', 'email'] : [channel];
        const change: Change = { type: 'opt_out', ids: [], suppress: [] };
        for (const ch of channels) {
          // An address in the file is honored even if it is not on any contact.
          const given = ch === 'sms' ? target.phone : target.email;
          if (given && !isSuppressed(db, ch, given)) change.suppress.push([ch, given]);
          for (const c of target.matches) {
            if (c[`${ch}Status`] !== 'opted_out') change.ids.push([c.id, ch]);
          }
        }
        const usable = channels.some((ch) => (ch === 'sms' ? target.phone : target.email)) || target.matches.length > 0;
        if (!usable) return step(line, 'fail', label, msg('No {value} to opt out', { value: channel === 'sms' ? msg('phone number') : msg('email address') }));
        if (!change.ids.length && !change.suppress.length) return step(line, 'skip', name, msg('Already opted out'));
        return step(line, 'opt_out', name, target.matches.length ? '' : msg('Not a contact; added to the do-not-contact list'), change);
      }

      if (target.matches.length === 0) return step(line, 'skip', label, msg('No matching contact'));
      if (target.matches.length > 1) return step(line, 'fail', label, msg('Several contacts share that email. Use the phone number.'));
      const contact = target.matches[0]!;
      if (seen.has(String(contact.id))) return step(line, 'skip', name, msg('Listed twice in this file'));
      seen.add(String(contact.id));
      if (kind === 'delete') return step(line, 'delete', name, '', { type: 'delete', id: contact.id });

      const remove = new Set(splitTags(values.removeTags ?? '').map((t) => t.toLowerCase()));
      const tags = cleanTags([...contact.tags, ...splitTags(values.addTags ?? '')]).filter((t) => !remove.has(t.toLowerCase()));
      if (JSON.stringify(tags) === JSON.stringify(contact.tags)) return step(line, 'skip', name, msg('Already up to date'));
      return step(line, 'tag', name, `Tags: ${tags.join('; ') || 'none'}`, { type: 'tag', id: contact.id, tags });
    } catch (error) {
      if (error instanceof UserError) return step(line, 'fail', label, error.message);
      throw error;
    }
  });
}

function compute(db: DB, kind: BulkKind, request: BulkRequest): { steps: Step[]; ignoredColumns: string[] } {
  const { customFields } = getSettings(db);
  const shape = kind === 'import' || kind === 'update' ? 'contacts' : kind === 'tag' ? 'tag' : 'identify';
  if (request.format === 'vcard' && shape !== 'contacts') throw new UserError(msg('This action needs a CSV file.'));
  const input: Records =
    request.format === 'vcard' ? fromVcard(request.content) : fromCsv(request.content, customFields, shape);
  let steps: Step[];
  if (kind === 'import' || kind === 'update') {
    const createRows = Array.isArray(request.createRows) ? request.createRows : [];
    steps = planImport(db, input.records, kind === 'update', new Set(createRows));
  } else {
    const channel = request.channel ?? 'sms';
    if (!['sms', 'email', 'both'].includes(channel)) throw new UserError(msg('Channel must be sms, email or both.'));
    steps = planByIdentity(db, input.records, kind, channel);
  }
  return { steps, ignoredColumns: input.ignoredColumns };
}

const countActions = (rows: RowResult[]) =>
  rows.reduce<Record<string, number>>((counts, r) => ({ ...counts, [r.action]: (counts[r.action] ?? 0) + 1 }), {});

export function previewBulk(db: DB, kind: BulkKind, request: BulkRequest, actor: string): BulkPreview {
  if (!BULK_KINDS.includes(kind)) throw new UserError(msg('Unknown bulk action.'), 404);
  if (typeof request.content !== 'string' || !request.content.trim()) throw new UserError(msg('The file is empty.'));
  const { steps, ignoredColumns } = compute(db, kind, request);
  const rows = steps.map((s) => s.result);
  const plan = savePlan(db, `bulk:${kind}`, request, steps, actor);
  return { ...plan, kind, rows, counts: countActions(rows), ignoredColumns };
}

export function applyBulk(db: DB, kind: BulkKind, planId: string, actor: string) {
  const rows = applyPlan(
    db, planId, (k) => k === `bulk:${kind}`, actor,
    (payload: BulkRequest) => {
      const { steps } = compute(db, kind, payload);
      return { outcome: steps, data: steps };
    },
    (steps) =>
      steps.map(({ result, change }): RowResult => {
        // Failed rows and possible duplicates keep their label so they stay visible.
        if (!change) return result;
        // One bad row must not undo the others.
        db.exec('SAVEPOINT row');
        try {
          applyChange(db, change, actor);
          db.exec('RELEASE row');
          return { ...result, action: 'done', reason: result.reason || result.action };
        } catch (error) {
          db.exec('ROLLBACK TO row; RELEASE row');
          if (!(error instanceof UserError)) throw error;
          return { ...result, action: 'fail', reason: error.message };
        }
      }),
  );
  const counts = countActions(rows);
  audit(db, actor, `bulk.${kind}`, JSON.stringify(counts));
  return { rows, counts };
}

function applyChange(db: DB, change: Change, actor: string): void {
  switch (change.type) {
    case 'create': {
      const id = insertContact(db, change.fields, actor);
      for (const ch of change.out) optOut(db, id, ch, msg('imported opt-out'), actor);
      break;
    }
    case 'update':
      updateContact(db, change.id, change.fields, actor);
      for (const ch of change.out) optOut(db, change.id, ch, msg('imported opt-out'), actor);
      break;
    case 'tag':
      db.prepare(`UPDATE contacts SET tags = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`)
        .run(JSON.stringify(change.tags), new Date().toISOString(), change.id);
      break;
    case 'delete':
      removeContact(db, change.id);
      break;
    case 'opt_out':
      for (const [ch, address] of change.suppress) suppress(db, ch, address);
      for (const [id, ch] of change.ids) optOut(db, id, ch, msg('bulk opt-out'), actor);
      break;
  }
}

export function exportContacts(db: DB, actor: string): string {
  const { customFields } = getSettings(db);
  const header = [...CSV_COLUMNS.map(([, h]) => h), ...customFields.map((f) => `custom:${f}`), 'sms_status', 'email_status'];
  const rows = listContacts(db).map((c) => [
    ...CSV_COLUMNS.map(([key]) => (key === 'tags' ? c.tags.join('; ') : String(c[key as keyof ContactFields]))),
    ...customFields.map((f) => c.custom[f] ?? ''),
    c.smsStatus,
    c.emailStatus,
  ]);
  audit(db, actor, 'contacts.export', `${rows.length} rows`);
  return writeCsv([header, ...rows]);
}

export function templateCsv(db: DB, kind: BulkKind): string {
  const { customFields } = getSettings(db);
  if (kind === 'tag') return writeCsv([['phone', 'email', 'add_tags', 'remove_tags']]);
  if (kind === 'delete' || kind === 'opt-out') return writeCsv([['phone', 'email']]);
  return writeCsv([[...CSV_COLUMNS.map(([, h]) => h), ...customFields.map((f) => `custom:${f}`)]]);
}

export function resultsCsv(rows: RowResult[]): string {
  return writeCsv([['row', 'result', 'contact', 'detail'], ...rows.map((r) => [String(r.row), r.action, r.label, r.reason])]);
}
