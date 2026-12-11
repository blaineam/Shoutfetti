// Plan and billing for a signed-in customer. The control plane keeps no card and no payment history: paying, changing and cancelling
// happen on the payment provider's own hosted pages and calls, and WHAT THE CUSTOMER HAS is whatever the shared licensing service
// reports (sources stripe, apple, play, comp). A change here is a request to the provider; the new state arrives through licensing.
import { msg } from '../../../shared/i18n/core.ts';
import { UserError } from '../../normalize.ts';
import { DEFAULT_PLANS, type Plan } from '../usage.ts';

export type Period = 'monthly' | 'yearly';
export type PlanState = 'trial' | 'active' | 'grace' | 'expired' | 'refunded' | 'store';

/** The payment provider, behind an interface so that tests, and a different provider later, change nothing else. TEST MODE ONLY for now. */
export interface BillingProvider {
  /** A hosted checkout page for a new subscription. */
  checkout(o: { licId: string; email: string; plan: Plan; period: Period; successUrl: string; cancelUrl: string }): Promise<string>;
  /** The provider's customer portal: payment method, invoices. */
  portal(o: { licId: string; returnUrl: string }): Promise<string>;
  /** Moves the existing subscription to another plan or period, prorated by the provider. */
  change(o: { licId: string; plan: Plan; period: Period }): Promise<void>;
  /** Cancel at the end of the paid period. */
  cancel(o: { licId: string }): Promise<void>;
  resume(o: { licId: string }): Promise<void>;
}

/** The plan offers a customer can choose from, with the prices the margin check cleared. */
export function offers(): Array<{ key: string; monthlyCents: number; yearlyCents: number | null }> {
  return DEFAULT_PLANS.filter((p) => p.priceCents !== null).map((p) => ({ key: p.key, monthlyCents: p.priceCents!, yearlyCents: p.yearlyCents ?? null }));
}

/** The note every plan and paywall screen carries (the portfolio wording; nine languages come from the catalog). */
export const OPTIONAL_NOTE = msg('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.');

/** What happens to the data when a plan ends or is cancelled: nothing is deleted. */
export const ENDING_NOTE = msg('If your plan ends, nothing is deleted. Your workspace is paused and read-only until you subscribe again, and you can export your data or move to your own copy at any time.');

/** Refuses a move to a plan the customer's current storage does not fit in, with a plain message. */
export function assertFits(plan: Plan, storageBytes: number): void {
  const limit = plan.quota.storageBytes ?? 0;
  if (storageBytes > limit) {
    const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
    throw new UserError(msg('You are using {used} GB of storage and this plan includes {limit} GB. Free up space or export your data before moving to it.', { used: gb(storageBytes), limit: gb(limit) }), 409);
  }
}

export function planByKey(key: unknown): Plan {
  const plan = DEFAULT_PLANS.find((p) => p.key === key && p.priceCents !== null);
  if (!plan) throw new UserError(msg('Choose one of the plans.'), 400);
  return plan;
}
export function periodOf(value: unknown, plan: Plan): Period {
  if (value === 'yearly' && plan.yearlyCents) return 'yearly';
  if (value === 'monthly') return 'monthly';
  throw new UserError(msg('Choose monthly or yearly.'), 400);
}
