import { DEFAULT_STYLE_KIT } from '../shared/flyer.ts';
import type { Settings } from '../shared/types.ts';
import { findLeftover } from '../shared/template.ts';
import { audit, type DB, transaction } from './db.ts';
import { UserError } from './normalize.ts';
import { isLanguage, type Language, msg } from '../shared/i18n/core.ts';
import { tr } from './i18n.ts';

const DEFAULTS: Settings = {
  customerLanguage: 'en', suggestedFooter: '', businessName: '', smsFooter: '', segmentPrice: '', picturePrice: '', styleKit: DEFAULT_STYLE_KIT, customFields: [],
};

export function getSettings(db: DB): Settings {
  const out: Record<string, unknown> = { ...DEFAULTS };
  // The wizard keeps its place in the same table, but it is not a business setting.
  for (const row of db.prepare(`SELECT key, value FROM settings WHERE workspace_id = ${db.workspace} AND key NOT IN ('wizard', 'labels')`).all()) {
    out[row.key as string] = JSON.parse(row.value as string);
  }
  const settings = out as unknown as Settings;
  settings.suggestedFooter = settings.businessName
    ? tr(customerLanguageOf(settings), '{business}. Reply STOP to unsubscribe.', { business: settings.businessName })
    : '';
  return settings;
}

const customerLanguageOf = (settings: Settings): Language => (isLanguage(settings.customerLanguage) ? settings.customerLanguage : 'en');

/** The language to write to someone in: theirs if known, otherwise the business default. */
export const languageFor = (db: DB, own?: string): Language => (isLanguage(own) ? own : customerLanguageOf(getSettings(db)));

export function footerProblem(settings: Settings): string | null {
  if (!settings.businessName) return msg('Add your business name in Settings.');
  if (!settings.smsFooter.toLowerCase().includes(settings.businessName.toLowerCase())) {
    return msg('The text footer must include your business name.');
  }
  // The word STOP itself works in every language.
  if (!/(?<![A-Za-z])STOP(?![A-Za-z])/.test(settings.smsFooter)) return msg('The text footer must include the word STOP, as in "Reply STOP to unsubscribe".');
  return findLeftover(settings.smsFooter) ? msg('The text footer contains a placeholder.') : null;
}

export function saveSettings(db: DB, input: Partial<Settings>, actor: string): Settings {
  const next = { ...getSettings(db) };
  if (input.customerLanguage !== undefined) {
    if (!isLanguage(input.customerLanguage)) throw new UserError(msg('Unknown language.'));
    next.customerLanguage = input.customerLanguage;
  }
  if (input.businessName !== undefined) next.businessName = String(input.businessName).trim().slice(0, 80);
  if (input.smsFooter !== undefined) next.smsFooter = String(input.smsFooter).trim().slice(0, 300);
  for (const key of ['segmentPrice', 'picturePrice'] as const) {
    if (input[key] === undefined) continue;
    const price = String(input[key]).trim();
    if (price && !/^\d{0,3}(\.\d{1,5})?$/.test(price)) throw new UserError(msg('A price should look like 0.011'));
    next[key] = price;
  }
  if (input.customFields !== undefined) {
    const names = input.customFields.map((n) => String(n).trim()).filter(Boolean);
    if (names.some((n) => !/^[\p{L}\p{N} _-]{1,40}$/u.test(n))) {
      throw new UserError(msg('Custom field names can use letters, numbers, spaces, - and _.'));
    }
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
      throw new UserError(msg('Two custom fields have the same name.'));
    }
    next.customFields = names.slice(0, 30);
  }
  transaction(db, () => {
    const put = db.prepare(
      `INSERT INTO settings (workspace_id, key, value) VALUES (${db.workspace}, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value`,
    );
    // The style kit has its own validation and save.
    for (const [key, value] of Object.entries(next)) if (key !== 'styleKit' && key !== 'suggestedFooter') put.run(key, JSON.stringify(value));
  });
  audit(db, actor, 'settings.update');
  return getSettings(db);
}
