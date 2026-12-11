import type { Contact } from '../../shared/types.ts';
import { isSuppressed } from '../contacts.ts';
import type { DB } from '../db.ts';
import { getSettings } from '../settings.ts';
import { isBounced } from './events.ts';
import { emailSettings } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

/** Why this contact must not be emailed, or '' if they may be. Checked at preview and again at send. */
export function emailBlocker(db: DB, c: Contact): string {
  if (!c.email) return msg('No email address');
  if (c.emailStatus === 'opted_out' || isSuppressed(db, 'email', c.email)) return 'Unsubscribed';
  if (c.emailStatus === 'undeliverable' || isBounced(db, c.email)) return msg('That address bounces');
  if (c.emailStatus !== 'opted_in') return msg('Has not opted in to email');
  if (db.prepare(`SELECT 1 FROM contacts WHERE workspace_id = ${db.workspace} AND id = ? AND email_hold != ''`).get(c.id)) {
    return msg('On hold: their reply may be asking you to stop');
  }
  return '';
}

/** What every marketing email must be able to say. */
export function emailFooterProblem(db: DB): string | null {
  const settings = emailSettings(db);
  if (!getSettings(db).businessName) return msg('Add your business name in Settings.');
  if (!settings.postalAddress) return msg('Add your postal address under Inbox > Email setup. Marketing email must include it.');
  if (!settings.fromName || !settings.fromAddress) return msg('Add the name and address your email comes from, under Inbox > Email setup.');
  return null;
}
