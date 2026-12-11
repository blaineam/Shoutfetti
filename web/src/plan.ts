// What the Plan and billing screen needs to know, as one typed shape. Filled from the control plane's GET /cp/api/plan.
// Until billing opens, every change is shown as unavailable.
export type PlanState = 'trial' | 'active' | 'grace' | 'expired' | 'refunded' | 'store';

export interface PlanView {
  /** Plan key as the control plane names it: trial, starter, pooled-social. */
  key: string;
  state: PlanState;
  /** Trial end, renewal, end of grace or end of the paid period (ms), when known. */
  endsAt: number | null;
  period: 'monthly' | 'yearly' | null;
  /** Cancelled at the end of the period, and can still be resumed. */
  cancelling: boolean;
  /** For the `store` state: where the plan is managed, and the address to manage it at. */
  store: 'App Store' | 'Google Play' | null;
  manageUrl?: string | null;
  /** A plan with nothing to pay: no buttons. */
  complimentary?: boolean;
  /** Each metered thing: bytes or posts used, and the plan's limit when known. Labels: Storage, or `<network>:posts`. */
  usage: Array<{ label: string; unit: 'bytes' | 'posts'; used: number; limit: number | null }>;
  /** False until billing opens: changes are then listed as unavailable, never as buttons that do nothing. */
  billingOpen: boolean;
  offers?: Array<{ key: string; monthlyCents: number; yearlyCents: number }>;
  /** Which actions the control plane will accept now. Only these are shown as buttons. */
  can?: { checkout: boolean; portal: boolean };
  /** A change made in the provider's portal left stored data over the new plan's storage. */
  overQuota?: boolean;
  notes?: { optional: string; ending: string };
}

const base: PlanView = { key: 'starter', state: 'active', endsAt: Date.UTC(2027, 0, 11), period: 'monthly', cancelling: false, store: null, usage: [
  { label: 'Storage', unit: 'bytes', used: 600 * 1024 ** 2, limit: 2 * 1024 ** 3 },
], billingOpen: false };

/** One of each state, for the structure test and for building the screen before the billing API exists. */
export const PLAN_FIXTURES: Record<PlanState, PlanView> = {
  trial: { ...base, key: 'trial', state: 'trial', period: null, usage: [{ label: 'Storage', unit: 'bytes', used: 40 * 1024 ** 2, limit: 512 * 1024 ** 2 }] },
  active: { ...base, key: 'pooled-social', usage: [...base.usage, { label: 'Posts through the service', unit: 'posts', used: 120, limit: 300 }] },
  grace: { ...base, state: 'grace', endsAt: Date.UTC(2027, 0, 18) },
  expired: { ...base, state: 'expired', endsAt: Date.UTC(2026, 11, 30) },
  refunded: { ...base, state: 'refunded', endsAt: null },
  store: { ...base, state: 'store', store: 'App Store' },
};

/** Billing open, on a paid plan, with every action allowed: for testing the buttons. */
export const PLAN_OPEN_FIXTURE: PlanView = {
  ...PLAN_FIXTURES.active, billingOpen: true, can: { checkout: false, portal: true },
  offers: [{ key: 'starter', monthlyCents: 599, yearlyCents: 5999 }, { key: 'pooled-social', monthlyCents: 1299, yearlyCents: 12999 }],
  usage: [...PLAN_FIXTURES.active.usage, { label: 'x:posts', unit: 'posts', used: 30, limit: 100 }],
};
