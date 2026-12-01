// "Preview, then apply": a plan stops working if anything it showed has changed.
import { createHash, randomBytes } from 'node:crypto';
import { type DB, transaction } from './db.ts';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

const LIFETIME_MS = 30 * 60 * 1000;

export const digestOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function purgePlans(db: DB): void {
  db.prepare('DELETE FROM plans WHERE expires_at < ?').run(Date.now());
}

export function savePlan(db: DB, kind: string, payload: unknown, outcome: unknown, actor: string) {
  purgePlans(db);
  // Letters and digits only: an ID starting with "-" reads as an option on the command line.
  const planId = randomBytes(12).toString('hex');
  const expiresAt = Date.now() + LIFETIME_MS;
  db.prepare('INSERT INTO plans (id, kind, payload, digest, actor, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(planId, kind, JSON.stringify(payload), digestOf(outcome), actor, expiresAt);
  return { planId, expiresAt: new Date(expiresAt).toISOString() };
}

/**
 * Runs a plan once. `compute` works out the outcome again from the current data and `apply`
 * carries it out, both inside one transaction.
 */
export function applyPlan<P, O, R>(
  db: DB,
  planId: string,
  family: (kind: string) => boolean,
  actor: string,
  compute: (payload: P, kind: string) => { outcome: unknown; data: O },
  apply: (data: O, payload: P, kind: string) => R,
): R {
  purgePlans(db);
  return transaction(db, () => {
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
    if (!plan || !family(plan.kind as string) || plan.actor !== actor) {
      throw new UserError(msg('That preview has expired or was already used. Preview again.'), 409);
    }
    const payload = JSON.parse(plan.payload as string) as P;
    const { outcome, data } = compute(payload, plan.kind as string);
    if (digestOf(outcome) !== plan.digest) {
      throw new UserError(msg('Something changed since the preview. Preview again.'), 409);
    }
    db.prepare('DELETE FROM plans WHERE id = ?').run(planId);
    return apply(data, payload, plan.kind as string);
  });
}
