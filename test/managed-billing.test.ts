// Plan and billing for a signed-in customer: the view, the entitlement-to-plan mapping, every change going to the payment provider and
// never handled here, the quota check on a downgrade, the store case, and that no customer data or card detail reaches the operator.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BillingProvider } from '../src/server/managed/controlplane/billing.ts';
import type { Entitlement, Licensing } from '../src/server/managed/controlplane/licensing.ts';
import { harness } from './managed-cp-harness.ts';

function setup() {
  const e: Entitlement = { status: 'none', active: false, plan: null, source: null, periodEnd: null, period: null, cancelling: false, manageUrl: null };
  const licensing: Licensing = { async ensureAccount(ref) { return `lic-${ref}`; }, async entitlement() { return { ...e }; }, async remove() {} };
  const calls: string[] = [];
  const billing: BillingProvider = {
    async checkout(o) { calls.push(`checkout ${o.plan.key} ${o.period} ${o.licId}`); return 'https://checkout.example/test'; },
    async portal(o) { calls.push(`portal ${o.licId}`); return 'https://portal.example/test'; },
    async change(o) { calls.push(`change ${o.plan.key} ${o.period}`); e.plan = o.plan.key; e.period = o.period; },
    async cancel() { calls.push('cancel'); e.cancelling = true; },
    async resume() { calls.push('resume'); e.cancelling = false; },
  };
  return { e, licensing, billing, calls };
}
const post = (h: Awaited<ReturnType<typeof harness>>, jar: unknown, path: string, body: unknown = {}) => h.req(path, { method: 'POST', jar: jar as never, body });

test('a trial sees a plan view with offers, usage and the notes, and checkout goes to the provider with the licensing id', async (t) => {
  const f = setup();
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' }, f.licensing, f.billing);
  const jar = await h.signUp('a@example.com');
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.state, 'trial');
  assert.equal(view.billingOpen, true);
  assert.deepEqual(view.offers.map((o: { key: string }) => o.key), ['starter', 'pooled-social']);
  assert.deepEqual(view.offers.map((o: { monthlyCents: number; yearlyCents: number }) => [o.monthlyCents, o.yearlyCents]), [[599, 5999], [1299, 12999]]);
  assert.ok(view.usage.some((u: { label: string }) => u.label === 'Storage'));
  assert.match(view.notes.optional, /completely optional/);
  assert.match(view.notes.ending, /nothing is deleted/);
  assert.equal(view.can.checkout, true);
  assert.equal(view.can.cancel, false);
  const out = await (await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'yearly' })).json() as { url: string };
  assert.equal(out.url, 'https://checkout.example/test');
  assert.deepEqual(f.calls, ['checkout starter yearly lic-cp:1']);
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'trial', period: 'monthly' })).status, 400, 'only sold plans');
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'weekly' })).status, 400);
  assert.equal((await h.req('/cp/api/plan', { jar: h.jar() })).status, 401, 'signed in only');
});

test('an active entitlement puts the workspace on the plan; cancel, resume and change go to the provider and the view follows', async (t) => {
  const f = setup();
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' }, f.licensing, f.billing);
  const jar = await h.signUp('a@example.com');
  Object.assign(f.e, { status: 'active', active: true, plan: 'starter', source: 'stripe', periodEnd: Date.UTC(2027, 0, 11), period: 'monthly' });
  await h.cp.syncLicences();
  let view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.key, view.state, view.period, view.endsAt, view.cancelling], ['starter', 'active', 'monthly', Date.UTC(2027, 0, 11), false]);
  assert.equal(view.can.cancel, true);
  assert.equal(view.can.portal, true);
  assert.equal(view.usage.find((u: { label: string }) => u.label === 'Storage').limit, 2 * 1024 ** 3);
  assert.equal(view.usage.find((u: { label: string }) => u.label === 'x:posts').limit, 70);
  await post(h, jar, '/cp/api/plan/cancel');
  view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.cancelling, true);
  assert.equal(view.can.resume, true);
  await post(h, jar, '/cp/api/plan/resume');
  assert.equal(((await (await h.req('/cp/api/plan', { jar })).json()) as Record<string, any>).cancelling, false);
  // Upgrade and switch to yearly.
  await post(h, jar, '/cp/api/plan/change', { plan: 'pooled-social', period: 'yearly' });
  view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.key, view.period], ['pooled-social', 'yearly']);
  assert.deepEqual(f.calls, ['cancel', 'resume', 'change pooled-social yearly']);
  const portal = await (await post(h, jar, '/cp/api/plan/portal')).json() as { url: string };
  assert.equal(portal.url, 'https://portal.example/test');
  // Lapsed: the workspace is paused, never deleted, and the view says expired.
  Object.assign(f.e, { status: 'expired', active: false });
  await h.cp.syncLicences();
  assert.equal(h.cp.overview()[0]!.status, 'suspended');
});

test('a downgrade is refused with a plain message when current storage does not fit the new plan', async (t) => {
  const f = setup();
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' }, f.licensing, f.billing);
  const jar = await h.signUp('a@example.com');
  Object.assign(f.e, { status: 'active', active: true, plan: 'pooled-social', source: 'stripe', period: 'monthly' });
  await h.cp.syncLicences();
  h.meter.measure(1, 'storageBytes', 3 * 1024 ** 3);
  const refused = await post(h, jar, '/cp/api/plan/change', { plan: 'starter', period: 'monthly' });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /using 3\.0 GB of storage and this plan includes 2\.0 GB/);
  assert.deepEqual(f.calls, [], 'the provider was never asked');
  h.meter.measure(1, 'storageBytes', 1 * 1024 ** 3);
  assert.equal((await post(h, jar, '/cp/api/plan/change', { plan: 'starter', period: 'monthly' })).status, 200);
});

test('a customer who bought in the App Store or Google Play sees the store, with no web buttons and no web changes', async (t) => {
  const f = setup();
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' }, f.licensing, f.billing);
  const jar = await h.signUp('a@example.com');
  Object.assign(f.e, { status: 'active', active: true, plan: 'starter', source: 'apple', manageUrl: 'https://apps.apple.com/account/subscriptions' });
  await h.cp.syncLicences();
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.state, view.store, view.manageUrl], ['store', 'App Store', 'https://apps.apple.com/account/subscriptions']);
  assert.deepEqual(Object.values(view.can), [false, false, false, false, false]);
  for (const path of ['checkout', 'portal', 'change', 'cancel', 'resume']) assert.equal((await post(h, jar, `/cp/api/plan/${path}`, { plan: 'starter', period: 'monthly' })).status, 409, path);
  assert.deepEqual(f.calls, []);
});

test('with no provider, billing is shown as not open and every change is refused; a complimentary plan has nothing to pay', async (t) => {
  const f = setup();
  const h = await harness(t, {}, f.licensing, null);
  const jar = await h.signUp('a@example.com');
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.billingOpen, false);
  assert.equal(view.complimentary, true, 'the launch default plan is a comp');
  assert.deepEqual(Object.values(view.can), [false, false, false, false, false]);
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'monthly' })).status, 503);
});

test('the operator sees plan, status and usage only; nothing about payment or content', async (t) => {
  const f = setup();
  const h = await harness(t, {}, f.licensing, f.billing);
  await h.signUp('a@example.com');
  const row = h.cp.overview()[0]! as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ['createdAt', 'email', 'id', 'lastSeen', 'name', 'plan', 'pooledPosts', 'running', 'sendQueue', 'status', 'storageBytes', 'texting']);
});
