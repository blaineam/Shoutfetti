// Per-tenant usage meter, hard quotas and the plan table. This is the control plane's, never a workspace's: it lives in its own
// database file, so a customer cannot edit their own counts or plan. It meters only what costs US money (the pooled social service,
// storage). What a customer does with their own Twilio, mail provider or developer app costs us nothing and is not metered.
//
// The rule that keeps margin positive: a plan's worst case, every quota used to the last unit, must cost less than the plan brings in.
// `planProblems` checks it, and a plan with no confirmed price is not sellable (prices are the owner's decision, not set here).
import { DB, now } from '../db.ts';
import { UserError } from '../normalize.ts';
import { msg } from '../../shared/i18n/core.ts';

/**
 * What can be metered. Add a metric only when it costs us something per unit. `pooledPosts:<network>` (for example
 * `pooledPosts:meta`) meters one network's shared Shoutfetti app on its own, so switching a shared app on later is a new plan quota,
 * not a migration: the usage table keys on text.
 */
export type Metric = 'pooledPosts' | `pooledPosts:${string}` | 'pooledMediaBytes' | 'storageBytes';

export interface Plan {
  key: string;
  /** Monthly price in cents. null until the owner confirms it: such a plan cannot be sold or assigned. */
  priceCents: number | null;
  /** Hard monthly limits (storageBytes is a ceiling, not monthly). A metric left out is not allowed at all on this plan. */
  quota: Partial<Record<Metric, number>>;
}

/** Our cost for one unit, in cents, set from real invoices. A metric that costs us nothing is 0. X posts are never pooled (customer-supplied). */
export type UnitCosts = Partial<Record<Metric, number>>;

/** Quotas only. Prices stay null until the owner confirms them; do not put guessed prices here. */
export const DEFAULT_PLANS: readonly Plan[] = Object.freeze([
  // The launch plan until billing exists: a small hard ceiling, so open sign-up cannot cost more than this per customer.
  { key: 'trial', priceCents: null, quota: { storageBytes: 512 * 1024 ** 2 } },
  { key: 'starter', priceCents: null, quota: { storageBytes: 2 * 1024 ** 3 } },
  { key: 'pooled-social', priceCents: null, quota: { storageBytes: 5 * 1024 ** 3, pooledPosts: 300, pooledMediaBytes: 3 * 1024 ** 3 } },
]);

/** Worst-case monthly cost of a plan in cents (every quota fully used). */
export function worstCaseCents(plan: Plan, costs: UnitCosts): number {
  return (Object.keys(plan.quota) as Metric[]).reduce((sum, m) => sum + (plan.quota[m] ?? 0) * (costs[m] ?? 0), 0);
}

/** Why a plan cannot be sold, or nothing. `minMargin` is the share of the price that must remain after worst-case cost. */
export function planProblems(plan: Plan, costs: UnitCosts, fixedCents: number, minMargin = 0.3): string[] {
  const out: string[] = [];
  if (plan.priceCents === null) return ['no confirmed price'];
  // A quota with no known unit cost cannot be proven profitable, so it is refused rather than assumed free.
  for (const m of Object.keys(plan.quota) as Metric[]) if (costs[m] === undefined) out.push(`no unit cost for ${m}`);
  if (!Number.isInteger(plan.priceCents) || plan.priceCents <= 0) out.push('price must be a positive whole number of cents');
  const cost = worstCaseCents(plan, costs) + fixedCents;
  if (plan.priceCents > 0 && cost > plan.priceCents * (1 - minMargin)) {
    out.push(`worst case costs ${cost} cents against a price of ${plan.priceCents}: below the ${Math.round(minMargin * 100)}% margin`);
  }
  return out;
}

export class QuotaExceeded extends UserError {
  readonly metric: Metric;
  readonly limit: number;
  constructor(metric: Metric, limit: number) {
    super(msg('This plan has used up its allowance for this month.'), 429);
    this.metric = metric;
    this.limit = limit;
  }
}

const period = (at: number) => new Date(at).toISOString().slice(0, 7);

export class UsageMeter {
  readonly #db: DB;
  readonly #plans: Map<string, Plan>;
  readonly #clock: () => number;
  constructor(db: DB, plans: readonly Plan[] = DEFAULT_PLANS, clock: () => number = Date.now) {
    this.#db = db;
    this.#plans = new Map(plans.map((p) => [p.key, p]));
    this.#clock = clock;
    db.exec(`CREATE TABLE IF NOT EXISTS usage (
      workspace_id INTEGER NOT NULL, period TEXT NOT NULL, metric TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, period, metric));
      CREATE TABLE IF NOT EXISTS plan_of (workspace_id INTEGER PRIMARY KEY, plan TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plan_comp (workspace_id INTEGER PRIMARY KEY, plan TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL);`);
  }

  /** Assigning a plan with no confirmed price is refused, so nobody can be put on a plan we cannot bill. */
  assign(workspaceId: number, planKey: string): void {
    const plan = this.#plans.get(planKey);
    if (!plan) throw new Error(`Unknown plan ${planKey}.`);
    if (plan.priceCents === null) throw new Error(`Plan ${planKey} has no confirmed price.`);
    this.#db.prepare('INSERT INTO plan_of (workspace_id, plan, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET plan = excluded.plan, at = excluded.at')
      .run(workspaceId, planKey, now());
  }

  /**
   * A manual plan with no price behind it (the owner's own workspace, a gift, the launch default before billing exists). It is the
   * operator's explicit act and it is recorded with a reason. A paid assignment (`assign`) wins over a comp once billing exists.
   */
  comp(workspaceId: number, planKey: string, reason: string): void {
    if (!this.#plans.has(planKey)) throw new Error(`Unknown plan ${planKey}.`);
    if (!reason.trim()) throw new Error('A comp needs a reason.');
    this.#db.prepare('INSERT INTO plan_comp (workspace_id, plan, reason, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET plan = excluded.plan, reason = excluded.reason, at = excluded.at')
      .run(workspaceId, planKey, reason.slice(0, 200), now());
  }

  planOf(workspaceId: number): Plan | null {
    const row = this.#db.prepare('SELECT plan FROM plan_of WHERE workspace_id = ?').get(workspaceId)
      ?? this.#db.prepare('SELECT plan FROM plan_comp WHERE workspace_id = ?').get(workspaceId);
    return row ? this.#plans.get(String(row.plan)) ?? null : null;
  }

  /** Sets the stored amount to what was measured (storage is counted from the disk, so deletions give space back). */
  measure(workspaceId: number, metric: 'storageBytes', amount: number): void {
    this.#db.prepare("INSERT INTO usage (workspace_id, period, metric, amount) VALUES (?, 'ever', ?, ?) ON CONFLICT DO UPDATE SET amount = excluded.amount")
      .run(workspaceId, metric, Math.max(0, Math.floor(amount)));
  }

  used(workspaceId: number, metric: Metric): number {
    const key = metric === 'storageBytes' ? 'ever' : period(this.#clock());
    return Number(this.#db.prepare('SELECT amount FROM usage WHERE workspace_id = ? AND period = ? AND metric = ?').get(workspaceId, key, metric)?.amount ?? 0);
  }

  /**
   * Takes `amount` of a metric, or throws QuotaExceeded and takes nothing. Check and take are one transaction, so two requests
   * cannot both pass the last unit. A workspace with no plan, or a metric the plan does not include, gets nothing.
   */
  consume(workspaceId: number, metric: Metric, amount = 1): void {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('Usage is a whole number.');
    const limit = this.planOf(workspaceId)?.quota[metric] ?? 0;
    const key = metric === 'storageBytes' ? 'ever' : period(this.#clock());
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const have = Number(this.#db.prepare('SELECT amount FROM usage WHERE workspace_id = ? AND period = ? AND metric = ?').get(workspaceId, key, metric)?.amount ?? 0);
      if (have + amount > limit) throw new QuotaExceeded(metric, limit);
      this.#db.prepare('INSERT INTO usage (workspace_id, period, metric, amount) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET amount = amount + excluded.amount')
        .run(workspaceId, key, metric, amount);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Gives storage back when something is deleted. Monthly metrics are never refunded. */
  release(workspaceId: number, metric: 'storageBytes', amount: number): void {
    this.#db.prepare("UPDATE usage SET amount = max(0, amount - ?) WHERE workspace_id = ? AND period = 'ever' AND metric = ?").run(amount, workspaceId, metric);
  }
}
