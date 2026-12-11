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
  /** Price of a year, in cents, where one is offered. Checked the same way: twelve months of worst case must fit inside it. */
  yearlyCents?: number | null;
  /** Hard monthly limits (storageBytes is a ceiling, not monthly). A metric left out is not allowed at all on this plan. */
  quota: Partial<Record<Metric, number>>;
}

/** Our cost for one unit, in cents, set from real invoices. A metric that costs us nothing is 0. X posts are never pooled (customer-supplied). */
export type UnitCosts = Partial<Record<Metric, number>>;

/** What a sellable plan costs us at most, per unit and per customer. These are the PLANNING figures the margin check runs on; see docs/MANAGED-PRICING.md for where each comes from and what is assumed. */
const GB = 1024 ** 3;
export const PLANNING_COSTS: UnitCosts = Object.freeze({
  // Cents per byte-month. $0.03 per GB-month: above object-storage list prices ($0.015 to $0.023), so a dearer disk still fits.
  storageBytes: 3 / GB,
  // Cents per byte of the pooled media a customer may post in a month: $0.09 per GB, the usual cloud egress rate, as the worst case.
  pooledMediaBytes: 9 / GB,
  // Cents per pooled post (the generic quota, used by a plan that sets one): 1 cent for compute and checking.
  pooledPosts: 1,
  // The service's own developer apps, per unit of each network's allowance (see docs/MANAGED-CREDENTIALS.md).
  // X bills the developer account for every post: $0.015 a post, and $0.20 for a post that contains a link, so a post with a link
  // counts as 14 units here (0.20 / 0.015 = 13.3, rounded up) and a unit is 1.5 cents. Read from X's own price page on 2026-12-11;
  // the English page did not load, so confirm the figures in the developer console before relying on them.
  'pooledPosts:x': 1.5,
  // Posting through YouTube, Facebook, Instagram and Threads costs nothing per post: what they cost is the project's quota and its
  // standing with the network, which the per-network caps protect rather than the price.
  'pooledPosts:youtube': 0,
  'pooledPosts:meta': 0,
  'pooledPosts:instagram': 0,
  'pooledPosts:threads': 0,
});
/** Per customer per month, apart from usage: the sign-in mail (about 10 a month at $0.10 per 1,000 sent is 0.1 cent, rounded up to 1) and 100 cents for the share of the server and its upkeep. */
export const FIXED_CENTS = 101;
/** The payment processor's cut of every charge: 2.9% and 30 cents. */
export const PAYMENT_FEE = Object.freeze({ rate: 0.029, flatCents: 30 });

/** What a post through a shared app uses from the allowance: one unit, except an X post with a link, which X bills 13 times as much. */
export const X_LINK_UNITS = 14;

/** Owner-confirmed prices (2026-12-11). The trial stays unpriced: it is free, and a hard ceiling is what bounds it. */
export const DEFAULT_PLANS: readonly Plan[] = Object.freeze([
  // The launch plan until billing exists: a small hard ceiling, so open sign-up cannot cost more than this per customer.
  // A shared-app post here is a handful, to try it: X 14 units is one post with a link, or fourteen without.
  { key: 'trial', priceCents: null, quota: { storageBytes: 512 * 1024 ** 2, 'pooledPosts:x': 14, 'pooledPosts:youtube': 2, 'pooledPosts:meta': 30, 'pooledPosts:instagram': 30, 'pooledPosts:threads': 30 } },
  { key: 'starter', priceCents: 599, yearlyCents: 5999, quota: { storageBytes: 2 * 1024 ** 3, 'pooledPosts:x': 100, 'pooledPosts:youtube': 4, 'pooledPosts:meta': 120, 'pooledPosts:instagram': 120, 'pooledPosts:threads': 120 } },
  { key: 'pooled-social', priceCents: 1299, yearlyCents: 12999, quota: { storageBytes: 5 * 1024 ** 3, pooledMediaBytes: 3 * 1024 ** 3, 'pooledPosts:x': 300, 'pooledPosts:youtube': 12, 'pooledPosts:meta': 300, 'pooledPosts:instagram': 300, 'pooledPosts:threads': 300 } },
]);

/** Worst-case monthly cost of a plan in cents (every quota fully used). */
export function worstCaseCents(plan: Plan, costs: UnitCosts): number {
  return (Object.keys(plan.quota) as Metric[]).reduce((sum, m) => sum + (plan.quota[m] ?? 0) * (costs[m] ?? 0), 0);
}

/** The payment fee on one charge of `cents`. */
export const feeCents = (cents: number, fee: { rate: number; flatCents: number }): number => cents * fee.rate + fee.flatCents;

/** Worst-case cost against price for one plan, per month and per year, with the fee. */
export function worstCase(plan: Plan, costs: UnitCosts, fixedCents: number, fee = { rate: 0, flatCents: 0 }) {
  const monthly = worstCaseCents(plan, costs) + fixedCents;
  return {
    monthly: monthly + (plan.priceCents ? feeCents(plan.priceCents, fee) : 0),
    // A year is paid in one charge, so it carries one fee, and twelve months of use.
    yearly: plan.yearlyCents ? monthly * 12 + feeCents(plan.yearlyCents, fee) : null,
  };
}

/** Why a plan cannot be sold, or nothing. `minMargin` is the share of the price that must remain after worst-case cost. */
export function planProblems(plan: Plan, costs: UnitCosts, fixedCents: number, minMargin = 0.3, fee = { rate: 0, flatCents: 0 }): string[] {
  const out: string[] = [];
  if (plan.priceCents === null) return ['no confirmed price'];
  // A quota with no known unit cost cannot be proven profitable, so it is refused rather than assumed free.
  for (const m of Object.keys(plan.quota) as Metric[]) if (costs[m] === undefined) out.push(`no unit cost for ${m}`);
  if (!Number.isInteger(plan.priceCents) || plan.priceCents <= 0) out.push('price must be a positive whole number of cents');
  if (plan.yearlyCents !== undefined && plan.yearlyCents !== null && (!Number.isInteger(plan.yearlyCents) || plan.yearlyCents <= 0)) out.push('yearly price must be a positive whole number of cents');
  const cost = worstCase(plan, costs, fixedCents, fee);
  if (plan.priceCents > 0 && cost.monthly > plan.priceCents * (1 - minMargin)) {
    out.push(`worst case costs ${Math.ceil(cost.monthly)} cents against a price of ${plan.priceCents}: below the ${Math.round(minMargin * 100)}% margin`);
  }
  if (cost.yearly !== null && plan.yearlyCents && cost.yearly > plan.yearlyCents * (1 - minMargin)) {
    out.push(`worst case for a year costs ${Math.ceil(cost.yearly)} cents against a price of ${plan.yearlyCents}: below the ${Math.round(minMargin * 100)}% margin`);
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
