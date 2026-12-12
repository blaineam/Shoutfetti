import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DB } from '../src/server/db.ts';
import { DEFAULT_PLANS, type Plan, planProblems, QuotaExceeded, UsageMeter, type UnitCosts } from '../src/server/managed/usage.ts';

const COSTS: UnitCosts = { pooledPosts: 2, pooledMediaBytes: 0.000001, storageBytes: 0.0000001 };
const PLANS: Plan[] = [
  { key: 'a', priceCents: 2000, quota: { pooledPosts: 100, storageBytes: 1_000_000_000 } },
  { key: 'free', priceCents: null, quota: { storageBytes: 1 } },
];
const meter = (clock = () => Date.UTC(2027, 0, 15)) => new UsageMeter(new DB(':memory:'), PLANS, clock);

test('the free trial has no price, so it cannot be billed or assigned as a paid plan', () => {
  assert.equal(DEFAULT_PLANS.find((p) => p.key === 'trial')!.priceCents, null);
  assert.throws(() => meter().assign(1, 'free'));
  assert.deepEqual(planProblems(DEFAULT_PLANS[0]!, COSTS, 0), ['no confirmed price']);
});

test('margin: a plan whose worst case eats the price is refused', () => {
  assert.deepEqual(planProblems(PLANS[0]!, COSTS, 200), []); // 100*2 + 100 + 200 = 500 <= 1400
  assert.equal(planProblems({ ...PLANS[0]!, priceCents: 500 }, COSTS, 200).length, 1);
  assert.equal(planProblems({ ...PLANS[0]!, quota: { pooledPosts: 10_000 } }, COSTS, 0).length, 1);
});

test('a hard quota: the last unit passes, the next fails and takes nothing', () => {
  const m = meter();
  m.assign(1, 'a');
  m.consume(1, 'pooledPosts', 100);
  assert.throws(() => m.consume(1, 'pooledPosts', 1), QuotaExceeded);
  assert.equal(m.used(1, 'pooledPosts'), 100);
  assert.throws(() => m.consume(1, 'pooledPosts', 0.5));
});

test('a metric the plan does not include, or no plan at all, gets nothing', () => {
  const m = meter();
  assert.throws(() => m.consume(9, 'pooledPosts'), QuotaExceeded);
  m.assign(1, 'a');
  assert.throws(() => m.consume(1, 'pooledMediaBytes', 1), QuotaExceeded);
});

test('tenants are counted apart, and a new month starts again', () => {
  let at = Date.UTC(2027, 0, 15);
  const m = meter(() => at);
  m.assign(1, 'a');
  m.assign(2, 'a');
  m.consume(1, 'pooledPosts', 100);
  m.consume(2, 'pooledPosts', 5);
  assert.equal(m.used(2, 'pooledPosts'), 5);
  at = Date.UTC(2027, 1, 1);
  assert.equal(m.used(1, 'pooledPosts'), 0);
  m.consume(1, 'pooledPosts', 100);
});

test('storage is a ceiling, not monthly, and deleting gives it back', () => {
  let at = Date.UTC(2027, 0, 15);
  const m = meter(() => at);
  m.assign(1, 'a');
  m.consume(1, 'storageBytes', 900_000_000);
  at = Date.UTC(2027, 5, 1);
  assert.equal(m.used(1, 'storageBytes'), 900_000_000);
  assert.throws(() => m.consume(1, 'storageBytes', 200_000_000), QuotaExceeded);
  m.release(1, 'storageBytes', 500_000_000);
  m.consume(1, 'storageBytes', 200_000_000);
});

test('a shared app for one network is its own quota, with no migration, and a quota without a known cost is refused', () => {
  const plan: Plan = { key: 'meta', priceCents: 5000, quota: { 'pooledPosts:meta': 50 } };
  assert.deepEqual(planProblems(plan, { ...COSTS, 'pooledPosts:meta': 1 }, 0), []);
  assert.deepEqual(planProblems(plan, COSTS, 0), ['no unit cost for pooledPosts:meta']);
  const m = new UsageMeter(new DB(':memory:'), [plan], () => Date.UTC(2027, 0, 15));
  m.assign(1, 'meta');
  m.consume(1, 'pooledPosts:meta', 50);
  assert.throws(() => m.consume(1, 'pooledPosts:meta'), QuotaExceeded);
  assert.throws(() => m.consume(1, 'pooledPosts:x'), QuotaExceeded);
});

test('a comp gives a plan with no price, with a reason, and a paid assignment still refuses an unpriced plan', async () => {
  const { DB } = await import('../src/server/db.ts');
  const { UsageMeter: Meter } = await import('../src/server/managed/usage.ts');
  const db = new DB(':memory:');
  const meter = new Meter(db);
  assert.throws(() => meter.assign(1, 'trial'), /no confirmed price/);
  assert.equal(meter.planOf(1), null);
  assert.throws(() => meter.comp(1, 'trial', ' '), /reason/);
  meter.comp(1, 'trial', 'owner');
  assert.equal(meter.planOf(1)?.key, 'trial');
  meter.consume(1, 'storageBytes', 10);
  meter.measure(1, 'storageBytes', 4);
  assert.equal(meter.used(1, 'storageBytes'), 4);
  assert.equal(meter.planOf(2), null);
  assert.throws(() => meter.consume(2, 'storageBytes', 1), /allowance/);
});

test('the confirmed prices pass the 30% worst-case margin on the planning costs, and the trial stays unpriced', async () => {
  const { PLANNING_COSTS, FIXED_CENTS, PAYMENT_FEE, worstCase } = await import('../src/server/managed/usage.ts');
  const byKey = new Map(DEFAULT_PLANS.map((p) => [p.key, p]));
  assert.equal(byKey.get('trial')!.priceCents, null);
  assert.deepEqual(planProblems(byKey.get('trial')!, PLANNING_COSTS, FIXED_CENTS, 0.3, PAYMENT_FEE), ['no confirmed price']);
  assert.deepEqual([byKey.get('starter')!.priceCents, byKey.get('starter')!.yearlyCents, byKey.get('pooled-social')!.priceCents, byKey.get('pooled-social')!.yearlyCents], [699, 7499, 1499, 15999]);
  for (const key of ['starter', 'pooled-social']) {
    const plan = byKey.get(key)!;
    assert.deepEqual(planProblems(plan, PLANNING_COSTS, FIXED_CENTS, 0.3, PAYMENT_FEE), [], key);
    const w = worstCase(plan, PLANNING_COSTS, FIXED_CENTS, PAYMENT_FEE);
    assert.ok(w.monthly <= plan.priceCents! * 0.7 && w.yearly! <= plan.yearlyCents! * 0.7, key);
  }
  // A dearer X post would break the pooled plan: the check is real.
  assert.ok(planProblems(byKey.get('pooled-social')!, { ...PLANNING_COSTS, 'pooledPosts:x': 5 }, FIXED_CENTS, 0.3, PAYMENT_FEE).length > 0);
});

test('one margin level drives every plan, channel and period: shipped plans clear it, and a change that drops one under is refused', async () => {
  const { assessPlan, MIN_MARGIN, maxXUnits, sellProblems, PLANNING_COSTS, TRIAL_BUDGET_CENTS, trialProblems, X_LINK_UNITS, X_PRICE_CENTS } = await import('../src/server/managed/usage.ts');
  assert.equal(MIN_MARGIN, 0.3);
  const byKey = new Map(DEFAULT_PLANS.map((p) => [p.key, p]));
  for (const key of ['starter', 'pooled-social']) {
    const plan = byKey.get(key)!;
    assert.deepEqual(sellProblems(plan, MIN_MARGIN), [], key);
    const all = assessPlan(plan, MIN_MARGIN);
    // web monthly and yearly, and both stores monthly and yearly
    assert.deepEqual(all.map((a) => `${a.channel} ${a.period}`).sort(), ['apple monthly', 'apple yearly', 'play monthly', 'play yearly', 'web monthly', 'web yearly']);
    for (const a of all) {
      assert.ok(a.margin >= MIN_MARGIN && a.headroomCents >= 0, `${key} ${a.channel} ${a.period}`);
      assert.ok(a.price >= a.minPriceCents, 'the price is at or above the lowest price that clears the level');
      assert.ok((plan.quota['pooledPosts:x'] ?? 0) <= a.maxXUnits, 'the X quota is within what the level allows');
    }
    assert.ok((plan.quota['pooledPosts:x'] ?? 0) <= maxXUnits(plan, MIN_MARGIN), `${key} X quota at the level`);
    // The web prices alone clear 50% with this X quota, so only the store prices decide a higher level.
    assert.ok(assessPlan(plan, 0.5).filter((a) => a.channel === 'web').every((a) => a.margin >= 0.5), `${key} web at 50%`);
  }
  // The reserve and the store's cut come off the price: the same plan is tighter in a store than on the web.
  const starter = byKey.get('starter')!;
  const web = assessPlan(starter, 0.3).find((a) => a.channel === 'web' && a.period === 'monthly')!;
  const store = assessPlan(starter, 0.3).find((a) => a.channel === 'apple' && a.period === 'monthly')!;
  assert.ok(store.margin < web.margin);
  // A dearer X post, a store price cut, a bigger X quota or a higher level each fail it.
  assert.ok(sellProblems(starter, MIN_MARGIN, { ...PLANNING_COSTS, 'pooledPosts:x': 4 }).length > 0);
  assert.ok(sellProblems({ ...starter, store: { monthlyCents: 399, yearlyCents: 7999 } }, MIN_MARGIN).some((p) => p.startsWith('apple')));
  assert.ok(sellProblems({ ...starter, quota: { ...starter.quota, 'pooledPosts:x': 400 } }, MIN_MARGIN).length > 0);
  assert.ok(sellProblems(starter, 0.5).length > 0, 'the store prices do not clear 50%');
  // X is first class: a link post is the unit price times its units, and the trial stays inside its budget.
  assert.equal(X_LINK_UNITS, 14);
  assert.ok(X_LINK_UNITS * X_PRICE_CENTS.post >= X_PRICE_CENTS.postWithLink);
  assert.deepEqual(trialProblems(byKey.get('trial')!), [], `trial under ${TRIAL_BUDGET_CENTS} cents`);
  assert.equal(trialProblems({ ...byKey.get('trial')!, quota: { 'pooledPosts:x': 1000 } }).length, 1);
});

test('the meter refuses to assign a plan that is below the level, at runtime', () => {
  const meter = new UsageMeter(new DB(':memory:'), DEFAULT_PLANS);
  meter.assign(1, 'starter');
  const strict = new UsageMeter(new DB(':memory:'), DEFAULT_PLANS, Date.now, 0.5);
  assert.throws(() => strict.assign(1, 'starter'), /below the 50% margin level/);
});

test('one price per plan: the web and both stores charge the same, the single table matches the plans, and every channel clears 30%', async () => {
  const { STORE_PRICE_POINTS, assessPlan } = await import('../src/server/managed/usage.ts');
  for (const p of DEFAULT_PLANS.filter((x) => x.priceCents !== null)) {
    const pt = STORE_PRICE_POINTS[p.key as keyof typeof STORE_PRICE_POINTS];
    assert.deepEqual([p.store!.monthlyCents, p.store!.yearlyCents], [pt.monthlyCents, pt.yearlyCents], p.key);
    assert.deepEqual([p.priceCents, p.yearlyCents], [pt.monthlyCents, pt.yearlyCents], `${p.key}: the web price is the store price`);
    assert.equal(pt.yearlyConfirmed, true);
    assert.deepEqual(sellProblemsAt(p, 0.3), [], `${p.key} clears 30% in every channel`);
    assert.ok(assessPlan(p, 0.4).filter((a) => a.channel === 'web').every((a) => a.headroomCents >= 0), `${p.key} clears 40% on the web`);
  }
  assert.deepEqual(DEFAULT_PLANS.filter((p) => p.priceCents !== null).map((p) => [p.key, p.priceCents, p.yearlyCents]), [['starter', 699, 7499], ['pooled-social', 1499, 15999]]);
  assert.deepEqual(DEFAULT_PLANS.map((p) => p.quota['pooledPosts:x']), [14, 70, 200], 'X allowances unchanged');
});

test('the same prices clear 30% on a cloud host at launch, growth and scale, with the cloud lines', async () => {
  const { assessPlan, CLOUD_COSTS, cloudFixedCents } = await import('../src/server/managed/usage.ts');
  // 50 workspaces on one node; 400 with half running; 4,000 with a tenth running. Sourced and assumed inputs: see docs/CLOUD-MARGIN.md.
  for (const [registered, running] of [[50, 0.5], [400, 0.5], [4000, 0.1]] as const) {
    const fixed = cloudFixedCents(registered, running);
    for (const p of DEFAULT_PLANS.filter((x) => x.priceCents !== null)) {
      for (const a of assessPlan(p, 0.3, CLOUD_COSTS, fixed)) assert.ok(a.margin >= 0.3, `${p.key} ${a.channel} ${a.period} at ${registered} workspaces: ${(a.margin * 100).toFixed(1)}%`);
    }
  }
  assert.ok(cloudFixedCents(50, 0.5) < 101, 'the cloud launch share is below the flat 101 cents of the NAS model');
});
const sellProblemsAt = (p: Plan, level: number) => sellProblemsSync(p, level);
import { sellProblems as sellProblemsSync } from '../src/server/managed/usage.ts';

test('the own-keys plan: storage only, no shared allowance, UNPRICED (approval withdrawn), off unless flagged, cannot be billed', async () => {
  const { OWN_KEYS_PLAN, plansFor, OWN_KEYS_SUPPORT_CENTS, trialProblems } = await import('../src/server/managed/usage.ts');
  assert.deepEqual(Object.keys(OWN_KEYS_PLAN.quota), ['storageBytes']);
  assert.equal(OWN_KEYS_SUPPORT_CENTS, 50);
  assert.equal(OWN_KEYS_PLAN.priceCents, null);
  assert.equal(OWN_KEYS_PLAN.store, undefined);
  assert.ok(!DEFAULT_PLANS.includes(OWN_KEYS_PLAN), 'not in the shipped list');
  assert.ok(!plansFor(false).some((p) => p.key === 'own-keys'));
  assert.ok(plansFor(true).some((p) => p.key === 'own-keys'));
  assert.deepEqual(trialProblems(OWN_KEYS_PLAN), [], 'its worst case stays small');
  assert.throws(() => new UsageMeter(new DB(':memory:'), plansFor(false)).assign(1, 'own-keys'));
  assert.throws(() => new UsageMeter(new DB(':memory:'), plansFor(true)).assign(1, 'own-keys'), /no confirmed price/);
  new UsageMeter(new DB(':memory:'), plansFor(true)).comp(1, 'own-keys', 'operator decision');
});
