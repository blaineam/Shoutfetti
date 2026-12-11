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
  assert.deepEqual([byKey.get('starter')!.priceCents, byKey.get('starter')!.yearlyCents, byKey.get('pooled-social')!.priceCents, byKey.get('pooled-social')!.yearlyCents], [599, 5999, 1299, 12999]);
  for (const key of ['starter', 'pooled-social']) {
    const plan = byKey.get(key)!;
    assert.deepEqual(planProblems(plan, PLANNING_COSTS, FIXED_CENTS, 0.3, PAYMENT_FEE), [], key);
    const w = worstCase(plan, PLANNING_COSTS, FIXED_CENTS, PAYMENT_FEE);
    assert.ok(w.monthly <= plan.priceCents! * 0.7 && w.yearly! <= plan.yearlyCents! * 0.7, key);
  }
  // A dearer X post would break the pooled plan: the check is real.
  assert.ok(planProblems(byKey.get('pooled-social')!, { ...PLANNING_COSTS, 'pooledPosts:x': 3 }, FIXED_CENTS, 0.3, PAYMENT_FEE).length > 0);
});
