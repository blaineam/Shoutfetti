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
  /** What the App Store and Google Play charge for the same plan (their own price points), where it is sold there. Tested like the web price, after the store's cut. */
  store?: { monthlyCents: number; yearlyCents?: number };
  /** A monthly cost of this plan beyond the usage in its quota and the fixed cost (for example set-up help). */
  extraCents?: number;
  /** Hard monthly limits (storageBytes is a ceiling, not monthly). A metric left out is not allowed at all on this plan. */
  quota: Partial<Record<Metric, number>>;
}

/** Our cost for one unit, in cents, set from real invoices. A metric that costs us nothing is 0. X posts are never pooled (customer-supplied). */
export type UnitCosts = Partial<Record<Metric, number>>;

/**
 * X's pay-per-use prices, the first-class cost of posting through the service's X app. NOT read from X's own pages (docs.x.com and
 * developer.x.com do not resolve from this network on 2026-12-11); taken from several third-party write-ups that agree with each other
 * (Reeling, Kurums, Socialync, Hyperresearch, checked 2026-12-11) and dated April 20, 2026: $0.015 per post created, $0.20 per post
 * containing a URL, $0.005 per post read, $0.001 per owned read. No figure was found for media uploads (a media post is counted as a
 * plain post here, and the whole-service daily budget bounds the exposure) or for token refresh (assumed free). Confirm all of these on
 * X's own pricing page before relying on them.
 */
export const X_PRICE_CENTS = Object.freeze({ post: 1.5, postWithLink: 20, read: 0.5, ownedRead: 0.1 });
/** One allowance unit is one plain X post. A post with a link uses this many units (20 / 1.5 = 13.3, rounded up). */
export const X_LINK_UNITS = Math.ceil(X_PRICE_CENTS.postWithLink / X_PRICE_CENTS.post);

/**
 * Whether X will read a link in a post: a written-out address, or a bare domain ("example.com/shop"), which X links and charges for too.
 * Erring towards "yes": the last label must look like a domain ending (all one case, or an international one), and email addresses are not links.
 */
export function hasLink(text: string): boolean {
  if (/https?:\/\//i.test(text)) return true;
  const domain = /(?<![\p{L}\p{N}@_.-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(\p{L}{2,}|xn--[A-Za-z0-9-]+)(?![\p{L}\p{N}_@-])/gu;
  return [...text.matchAll(domain)].some((m) => {
    const end = m[1]!;
    return (end === end.toLowerCase() || end === end.toUpperCase()) && !/^(jpe?g|png|gif|heic|webp|pdf|docx?|xlsx?|csv|txt)$/i.test(end);
  });
}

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
  'pooledPosts:x': X_PRICE_CENTS.post,
  // Posting through YouTube, Facebook, Instagram and Threads costs nothing per post: what they cost is the project's quota and its
  // standing with the network, which the per-network caps protect rather than the price.
  'pooledPosts:youtube': 0,
  'pooledPosts:meta': 0,
  'pooledPosts:instagram': 0,
  'pooledPosts:threads': 0,
});
/** Per customer per month, apart from usage: the sign-in mail (about 10 a month at $0.10 per 1,000 sent is 0.1 cent, rounded up to 1) and 100 cents for the share of the server and its upkeep. */
export const FIXED_CENTS = 101;

/**
 * The same costs on a CLOUD host, as named lines (docs/CLOUD-MARGIN.md; analysis inputs, checked by tests, not enforced at runtime).
 * Sourced (vendor pages read 2026-12-11): a Hetzner CAX31 node at EUR 21.49 a month, a CX23 control-plane machine at EUR 5.99 plus the
 * Object Storage base fee of EUR 6.49 (1 TB storage and 1 TB egress included), object storage at about EUR 6.4 a TB-month, EU traffic
 * 20 TB included and EUR 1.00 a TB beyond. ASSUMPTIONS: EUR 1 = USD 1.10; 40 running workspaces a node (the pool size); media in object
 * storage with one backup copy (two copies); no load balancer or monitoring cost. Real invoices replace all of it.
 */
export const CLOUD = Object.freeze({
  nodeCents: 2364, sharedFixedCents: 1373, runningPerNode: 40, objectCentsPerGB: 0.69, copies: 2, egressCentsPerGB: 0.11, mailCents: 1,
});
/** Per workspace per month: the node and the shared fixed cost spread over what they carry, plus mail. `running` is the share of workspaces running at once. */
export const cloudFixedCents = (registered: number, running: number): number =>
  CLOUD.nodeCents / Math.min(registered, Math.floor(CLOUD.runningPerNode / running)) + CLOUD.sharedFixedCents / registered + CLOUD.mailCents;
/** Unit costs on the cloud: storage is object storage with its copies, egress is the host's, everything else as planned. */
export const CLOUD_COSTS: UnitCosts = Object.freeze({
  ...PLANNING_COSTS, storageBytes: (CLOUD.objectCentsPerGB * CLOUD.copies) / GB, pooledMediaBytes: CLOUD.egressCentsPerGB / GB,
});
/** The payment processor's cut of every charge on the web: 2.9% and 30 cents. */
export const PAYMENT_FEE = Object.freeze({ rate: 0.029, flatCents: 30 });


/**
 * The App Store and Google Play price points, one place for the app sessions and the licensing catalog (product ids use these).
 * Owner decision (2026-12-11): ONE price per plan, identical on the web and in the stores: Starter $6.99 a month and $74.99 a year,
 * Pooled social $14.99 and $159.99. The stores take 30% in the worst case (Apple's first subscription year), so the price clears the
 * level there with the current allowances; the web path clears it with more room.
 */
export const STORE_PRICE_POINTS = Object.freeze({ starter: { monthlyCents: 699, yearlyCents: 7499, yearlyConfirmed: true }, 'pooled-social': { monthlyCents: 1499, yearlyCents: 15999, yearlyConfirmed: true } });

/**
 * A cheaper hosted plan where the customer brings their OWN developer apps and keys: storage only, no shared-app allowance, so no cost per
 * post to us. NOT offered and UNPRICED: the owner withdrew the earlier price approval (2026-12-11). It is behind `SHOUTFETTI_CP_OWN_KEYS=1`
 * (off), absent from the pricing page, and cannot be assigned through billing (no price); the operator can still comp it. 50 cents a month is
 * assumed for set-up help (own keys mean more questions).
 */
export const OWN_KEYS_SUPPORT_CENTS = 50;
export const OWN_KEYS_PLAN: Plan = Object.freeze({ key: 'own-keys', priceCents: null, extraCents: OWN_KEYS_SUPPORT_CENTS, quota: { storageBytes: 2 * 1024 ** 3 } });
/** The plans a service sells: the shipped ones, and own-keys only where the flag is on. */
export const plansFor = (ownKeys: boolean): readonly Plan[] => (ownKeys ? [...DEFAULT_PLANS, OWN_KEYS_PLAN] : DEFAULT_PLANS);

/** Owner-confirmed prices (2026-12-11): one price per plan, the same on the web and in the stores. The trial stays unpriced: it is free, and a hard ceiling is what bounds it. */
export const DEFAULT_PLANS: readonly Plan[] = Object.freeze([
  // The launch plan until billing exists: a small hard ceiling, so open sign-up cannot cost more than this per customer.
  // A shared-app post here is a handful, to try it: X 14 units is one post with a link, or fourteen without.
  { key: 'trial', priceCents: null, quota: { storageBytes: 512 * 1024 ** 2, 'pooledPosts:x': 14, 'pooledPosts:youtube': 2, 'pooledPosts:meta': 30, 'pooledPosts:instagram': 30, 'pooledPosts:threads': 30 } },
  { key: 'starter', priceCents: 699, yearlyCents: 7499, store: { monthlyCents: 699, yearlyCents: 7499 }, quota: { storageBytes: 2 * 1024 ** 3, 'pooledPosts:x': 70, 'pooledPosts:youtube': 4, 'pooledPosts:meta': 120, 'pooledPosts:instagram': 120, 'pooledPosts:threads': 120 } },
  { key: 'pooled-social', priceCents: 1499, yearlyCents: 15999, store: { monthlyCents: 1499, yearlyCents: 15999 }, quota: { storageBytes: 5 * 1024 ** 3, pooledMediaBytes: 3 * 1024 ** 3, 'pooledPosts:x': 200, 'pooledPosts:youtube': 12, 'pooledPosts:meta': 300, 'pooledPosts:instagram': 300, 'pooledPosts:threads': 300 } },
]);

/** Worst-case monthly cost of a plan in cents (every quota fully used). */
export function worstCaseCents(plan: Plan, costs: UnitCosts): number {
  return (plan.extraCents ?? 0) + (Object.keys(plan.quota) as Metric[]).reduce((sum, m) => sum + (plan.quota[m] ?? 0) * (costs[m] ?? 0), 0);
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

// ---- The margin level, and what it means for each plan -------------------------------------------------------------------------
//
// ONE named level (`MIN_MARGIN`) drives every sellability check: web monthly and yearly, the App Store and Google Play prices, and the
// X quota. The margin is the share of the price that is left after, in the worst case: every quota used to the last unit, the fixed cost
// per customer, the channel's cut (processor fee on the web, the store's cut in the stores) and a reserve for refunds, chargebacks and tax.

/** The share of the price that must remain after worst-case cost. The owner names this figure; 30% until they do (`SHOUTFETTI_CP_MIN_MARGIN` overrides it). */
export const MIN_MARGIN = 0.3;
/** Kept back from every price for refunds, chargebacks and tax: 4% of the price. */
export const RESERVE_RATE = 0.04;
export type Channel = 'web' | 'apple' | 'play';
/** What each channel takes: Stripe's 2.9% + 30 cents; Apple and Google 30% (15% under their small-business programmes, which the owner must apply for, so 30% is the worst case). */
export const CHANNEL_CUT: Readonly<Record<Channel, { rate: number; flatCents: number }>> = Object.freeze({
  web: PAYMENT_FEE, apple: { rate: 0.3, flatCents: 0 }, play: { rate: 0.3, flatCents: 0 },
});
/** The cut plus the reserve: what comes off a price before cost. */
export const channelFee = (channel: Channel): { rate: number; flatCents: number } => ({ rate: CHANNEL_CUT[channel].rate + RESERVE_RATE, flatCents: CHANNEL_CUT[channel].flatCents });

/** The prices a plan has in a channel, in cents, or null where it is not sold there. */
export function pricesIn(plan: Plan, channel: Channel): { monthly: number; yearly: number | null } | null {
  if (channel === 'web') return plan.priceCents ? { monthly: plan.priceCents, yearly: plan.yearlyCents ?? null } : null;
  return plan.store ? { monthly: plan.store.monthlyCents, yearly: plan.store.yearlyCents ?? null } : null;
}

export interface Assessment {
  channel: Channel;
  period: 'monthly' | 'yearly';
  price: number;
  /** Worst-case cost per period, with the channel's cut and the reserve. */
  cost: number;
  /** The margin actually left in the worst case, as a share of the price. */
  margin: number;
  /** Cents of price above what the level needs (negative: short by that much). */
  headroomCents: number;
  /** The lowest price that clears the level for these quotas. */
  minPriceCents: number;
  /** The most X allowance units a month that still clears the level with the plan's other quotas as they are. */
  maxXUnits: number;
}

/** Every channel and period this plan is sold in, tested against `level`. */
export function assessPlan(plan: Plan, level: number, costs: UnitCosts = PLANNING_COSTS, fixedCents = FIXED_CENTS): Assessment[] {
  const out: Assessment[] = [];
  const usage = worstCaseCents(plan, costs);
  const xUnitCost = costs['pooledPosts:x'] ?? 0;
  const otherUsage = usage - (plan.quota['pooledPosts:x'] ?? 0) * xUnitCost;
  for (const channel of ['web', 'apple', 'play'] as const) {
    const prices = pricesIn(plan, channel);
    if (!prices) continue;
    const fee = channelFee(channel);
    for (const period of ['monthly', 'yearly'] as const) {
      const price = prices[period];
      if (!price) continue;
      const months = period === 'yearly' ? 12 : 1;
      const cost = months * (usage + fixedCents) + price * fee.rate + fee.flatCents;
      const room = price * (1 - level - fee.rate) - fee.flatCents;
      out.push({
        channel, period, price, cost, margin: 1 - cost / price, headroomCents: price * (1 - level) - cost,
        minPriceCents: Math.ceil((months * (usage + fixedCents) + fee.flatCents) / (1 - level - fee.rate)),
        maxXUnits: xUnitCost > 0 ? Math.max(0, Math.floor((room - months * (fixedCents + otherUsage)) / (months * xUnitCost))) : Infinity,
      });
    }
  }
  return out;
}

/** The most X units a month this plan can offer at `level`: the tightest of its channels and periods. */
export const maxXUnits = (plan: Plan, level: number, costs: UnitCosts = PLANNING_COSTS): number =>
  Math.min(...assessPlan(plan, level, costs).map((a) => a.maxXUnits));

/** Why a plan cannot be sold at `level`, across every channel it is sold in. Empty means it can. */
export function sellProblems(plan: Plan, level: number, costs: UnitCosts = PLANNING_COSTS, fixedCents = FIXED_CENTS): string[] {
  if (plan.priceCents === null) return ['no confirmed price'];
  const out = planProblems(plan, costs, fixedCents, level, channelFee('web'));
  for (const channel of ['apple', 'play'] as const) {
    const prices = pricesIn(plan, channel);
    if (!prices) continue;
    const asStore: Plan = { ...plan, priceCents: prices.monthly, yearlyCents: prices.yearly };
    for (const problem of planProblems(asStore, costs, fixedCents, level, channelFee(channel))) if (!out.some((o) => o.includes('no unit cost') && problem.includes('no unit cost'))) out.push(`${channel}: ${problem}`);
  }
  return out;
}

/** The trial is free, so its limit is a budget instead: its worst-case usage may not cost more than this (cents, fixed cost not included). */
export const TRIAL_BUDGET_CENTS = 100;
export const trialProblems = (plan: Plan, costs: UnitCosts = PLANNING_COSTS): string[] =>
  worstCaseCents(plan, costs) > TRIAL_BUDGET_CENTS ? [`the trial's worst case costs ${Math.ceil(worstCaseCents(plan, costs))} cents, over its budget of ${TRIAL_BUDGET_CENTS}`] : [];

export class UsageMeter {
  readonly #db: DB;
  readonly #plans: Map<string, Plan>;
  readonly #clock: () => number;
  readonly minMargin: number;
  constructor(db: DB, plans: readonly Plan[] = DEFAULT_PLANS, clock: () => number = Date.now, minMargin = MIN_MARGIN) {
    this.minMargin = minMargin;
    this.#checkMargin = plans.every((p) => p === OWN_KEYS_PLAN || DEFAULT_PLANS.includes(p));
    this.#db = db;
    this.#plans = new Map(plans.map((p) => [p.key, p]));
    this.#clock = clock;
    db.exec(`CREATE TABLE IF NOT EXISTS usage (
      workspace_id INTEGER NOT NULL, period TEXT NOT NULL, metric TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, period, metric));
      CREATE TABLE IF NOT EXISTS plan_of (workspace_id INTEGER PRIMARY KEY, plan TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plan_comp (workspace_id INTEGER PRIMARY KEY, plan TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL);`);
  }

  /** On unless the plans are a test's own, which carry their own made-up costs. */
  #checkMargin = false;
  enforceMargin(): this { this.#checkMargin = true; return this; }

  /** Assigning a plan with no confirmed price is refused, so nobody can be put on a plan we cannot bill. */
  assign(workspaceId: number, planKey: string): void {
    const plan = this.#plans.get(planKey);
    if (!plan) throw new Error(`Unknown plan ${planKey}.`);
    if (plan.priceCents === null) throw new Error(`Plan ${planKey} has no confirmed price.`);
    // A price, quota, cost or store fee change that takes a plan under the level makes it unsellable, whatever the table says.
    if (this.#checkMargin) { const problems = sellProblems(plan, this.minMargin); if (problems.length) throw new Error(`Plan ${planKey} is below the ${Math.round(this.minMargin * 100)}% margin level: ${problems.join('; ')}`); }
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

  /**
   * Takes a workspace's complimentary plan away and returns the plan key it had, or null if it had none. Only the comp row goes: a paid
   * assignment (`plan_of`) is never touched, and nothing else is deleted. The caller decides what the workspace is on afterwards.
   */
  uncomp(workspaceId: number): string | null {
    const row = this.#db.prepare('DELETE FROM plan_comp WHERE workspace_id = ? RETURNING plan').get(workspaceId);
    return row ? String(row.plan) : null;
  }

  /** Drops a paid assignment whose licence is gone. A comp is never touched. Returns the plan key it had, or null. */
  unassign(workspaceId: number): string | null {
    const row = this.#db.prepare('DELETE FROM plan_of WHERE workspace_id = ? RETURNING plan').get(workspaceId);
    return row ? String(row.plan) : null;
  }

  /** True when the workspace's plan is a complimentary one: a comp row and no paid assignment. */
  isComp(workspaceId: number): boolean {
    return !this.#db.prepare('SELECT 1 FROM plan_of WHERE workspace_id = ?').get(workspaceId) && !!this.#db.prepare('SELECT 1 FROM plan_comp WHERE workspace_id = ?').get(workspaceId);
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
