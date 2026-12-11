// Remembers how far through the setup wizard someone is, and checks the public address.
import { msg } from '../shared/i18n/core.ts';
import { type AddressStatus, FEATURES, WIZARD_STEPS, type WizardState } from '../shared/wizard.ts';
import type { Config } from './config.ts';
import { audit, type DB } from './db.ts';
import { UserError } from './normalize.ts';

const KEY = 'wizard';
const START: WizardState = { finished: false, step: 'welcome', uses: [...FEATURES] };

export function wizardState(db: DB): WizardState {
  const row = db.prepare(`SELECT value FROM settings WHERE workspace_id = ${db.workspace} AND key = ?`).get(KEY);
  return row ? { ...START, ...(JSON.parse(row.value as string) as Partial<WizardState>) } : { ...START };
}

export function saveWizard(db: DB, input: Partial<WizardState>, actor: string): WizardState {
  const next = wizardState(db);
  if (input.step !== undefined) {
    if (!WIZARD_STEPS.includes(input.step)) throw new UserError(msg('Unknown choice.'));
    next.step = input.step;
  }
  if (input.uses !== undefined) next.uses = FEATURES.filter((f) => Array.isArray(input.uses) && input.uses.includes(f));
  if (input.finished !== undefined) {
    next.finished = Boolean(input.finished);
    if (next.finished) audit(db, actor, 'wizard.finished');
  }
  db.prepare(`INSERT INTO settings (workspace_id, key, value) VALUES (${db.workspace}, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value`)
    .run(KEY, JSON.stringify(next));
  return next;
}

/**
 * Asks this installation's own public address whether it is up. Only that address, fixed when
 * the server started, is ever asked.
 */
export async function addressStatus(config: Config, check: boolean): Promise<AddressStatus> {
  const isPublic = config.publicOrigin.startsWith('https://');
  let reachable: boolean | null = null;
  if (check && isPublic) {
    try {
      const response = await fetch(`${config.publicOrigin}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      reachable = response.ok && (await response.text()) === 'ok';
    } catch {
      reachable = false;
    }
  }
  return { origin: config.publicOrigin, public: isPublic, reachable };
}
