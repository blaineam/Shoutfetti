// Plan and billing for a signed-in customer: the view, the entitlement-to-plan mapping, checkout and the portal being the licensing service's
// hosted pages (this service holds no payment key and no card), the quota check on checkout, the store case, and nothing for the operator but plan, status and usage.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { type Entitlement, HttpLicensing, type Licensing, LicensingError } from '../src/server/managed/controlplane/licensing.ts';
import { periodEndMs } from '../src/server/managed/controlplane/service.ts';
import { harness } from './managed-cp-harness.ts';

function setup() {
  const e: Entitlement = { status: 'none', active: false, plan: null, tier: null, source: null, periodEnd: null, period: null, cancelling: false, manageUrl: null };
  const calls: string[] = [];
  const licensing: Licensing = {
    async ensureAccount(ref) { return `lic-${ref}`; }, async entitlement() { return { ...e }; }, async remove() {},
    async checkout(o) { calls.push(`checkout ${o.planId} ${o.accountId}`); return 'https://checkout.example/test'; },
    async portal(o) { calls.push(`portal ${o.accountId}`); return 'https://portal.example/test'; },
  };
  return { e, licensing, calls };
}
const OPEN = { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial', SHOUTFETTI_CP_BILLING_OPEN: '1' };
const post = (h: Awaited<ReturnType<typeof harness>>, jar: unknown, path: string, body: unknown = {}) => h.req(path, { method: 'POST', jar: jar as never, body });

test('a trial sees a plan view with offers, usage and the notes; checkout asks licensing for the plan id of the plan and period', async (t) => {
  const f = setup();
  const h = await harness(t, OPEN, f.licensing);
  const jar = await h.signUp('a@example.com');
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.state, 'trial');
  assert.equal(view.billingOpen, true);
  assert.deepEqual(view.offers.map((o: { key: string }) => o.key), ['starter', 'pooled-social']);
  assert.deepEqual(view.offers.map((o: { monthlyCents: number; yearlyCents: number }) => [o.monthlyCents, o.yearlyCents]), [[699, 7499], [1499, 15999]]);
  assert.ok(view.usage.some((u: { label: string }) => u.label === 'Storage'));
  assert.match(view.notes.optional, /completely optional/);
  assert.match(view.notes.ending, /nothing is deleted/);
  assert.deepEqual(view.can, { checkout: true, portal: false });
  const out = await (await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'yearly' })).json() as { url: string };
  assert.equal(out.url, 'https://checkout.example/test');
  assert.deepEqual(f.calls, ['checkout starter-yearly lic-cp:1']);
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'trial', period: 'monthly' })).status, 400, 'only sold plans');
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'weekly' })).status, 400);
  assert.equal((await h.req('/cp/api/plan', { jar: h.jar() })).status, 401, 'signed in only');
  for (const gone of ['change', 'cancel', 'resume']) assert.equal((await post(h, jar, `/cp/api/plan/${gone}`)).status, 404, 'no call of our own: the portal does these');
});

test('an active entitlement puts the workspace on the plan by tier and shows period, end and cancelling; the portal is the one way to manage it', async (t) => {
  const f = setup();
  const h = await harness(t, OPEN, f.licensing);
  const jar = await h.signUp('a@example.com');
  Object.assign(f.e, { status: 'active', active: true, plan: 'starter-monthly', tier: 'starter', source: 'stripe', periodEnd: Date.UTC(2027, 0, 11) / 1000, period: 'monthly' }); // the licensing service reports Unix seconds
  await h.cp.syncLicences();
  let view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.key, view.state, view.period, view.endsAt, view.cancelling], ['starter', 'active', 'monthly', Date.UTC(2027, 0, 11), false]);
  assert.deepEqual(view.can, { checkout: false, portal: true });
  assert.equal(view.usage.find((u: { label: string }) => u.label === 'Storage').limit, 2 * 1024 ** 3);
  assert.equal(view.usage.find((u: { label: string }) => u.label === 'x:posts').limit, 70);
  assert.equal((await (await post(h, jar, '/cp/api/plan/portal')).json() as { url: string }).url, 'https://portal.example/test');
  // Cancelled in the portal, the next sync shows it; a switch to the pooled plan in the portal changes the plan; yearly shows as yearly.
  Object.assign(f.e, { cancelling: true });
  await h.cp.syncLicences();
  assert.equal(((await (await h.req('/cp/api/plan', { jar })).json()) as Record<string, any>).cancelling, true);
  Object.assign(f.e, { cancelling: false, plan: 'pooled-social-yearly', tier: 'pooled-social', period: 'yearly' });
  await h.cp.syncLicences();
  view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.key, view.period, view.cancelling], ['pooled-social', 'yearly', false]);
  // Lapsed: the workspace is paused, never deleted.
  Object.assign(f.e, { status: 'expired', active: false });
  await h.cp.syncLicences();
  assert.equal(h.cp.overview()[0]!.status, 'suspended');
});

test('a plan the stored data does not fit is refused at checkout with a plain message, and the provider is never asked', async (t) => {
  const f = setup();
  const h = await harness(t, OPEN, f.licensing);
  const jar = await h.signUp('a@example.com');
  h.meter.measure(1, 'storageBytes', 3 * 1024 ** 3);
  const refused = await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'monthly' });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /using 3\.0 GB of storage and this plan includes 2\.0 GB/);
  assert.deepEqual(f.calls, []);
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'pooled-social', period: 'monthly' })).status, 200);
  // A plan change made in the portal that leaves the workspace over its storage is shown, and uploads stop until it is under.
  Object.assign(f.e, { status: 'active', active: true, plan: 'starter-monthly', tier: 'starter', source: 'stripe', period: 'monthly' });
  await h.cp.syncLicences();
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.overQuota, true);
});

test('a customer who bought in the App Store or Google Play sees the store, with no web buttons and no web calls', async (t) => {
  const f = setup();
  const h = await harness(t, OPEN, f.licensing);
  const jar = await h.signUp('a@example.com');
  Object.assign(f.e, { status: 'active', active: true, plan: 'starter-monthly', tier: 'starter', source: 'apple', manageUrl: 'https://apps.apple.com/account/subscriptions' });
  await h.cp.syncLicences();
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.deepEqual([view.state, view.store, view.manageUrl], ['store', 'App Store', 'https://apps.apple.com/account/subscriptions']);
  assert.deepEqual(view.can, { checkout: false, portal: false });
  for (const path of ['checkout', 'portal']) assert.equal((await post(h, jar, `/cp/api/plan/${path}`, { plan: 'starter', period: 'monthly' })).status, 409, path);
  assert.deepEqual(f.calls, []);
});

test('with billing closed, the screen says so and every call is refused; a complimentary plan has nothing to pay', async (t) => {
  const f = setup();
  const h = await harness(t, {}, f.licensing);
  const jar = await h.signUp('a@example.com');
  const view = await (await h.req('/cp/api/plan', { jar })).json() as Record<string, any>;
  assert.equal(view.billingOpen, false);
  assert.equal(view.complimentary, true, 'the launch default plan is a comp');
  assert.deepEqual(view.can, { checkout: false, portal: false });
  assert.equal((await post(h, jar, '/cp/api/plan/checkout', { plan: 'starter', period: 'monthly' })).status, 503);
  assert.equal((await post(h, jar, '/cp/api/plan/portal')).status, 503);
});

test('the licensing adapter sends checkout and portal with the service key, the plan id and only https addresses come back', async () => {
  const seen: Array<{ path: string; auth: string; body: Record<string, unknown> }> = [];
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ path: req.url!, auth: String(req.headers.authorization), body: raw ? JSON.parse(raw) : {} });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/v1/portal' ? { url: 'http://insecure.example/' } : { url: 'https://checkout.stripe.com/c/pay/cs_test_1' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const l = new HttpLicensing(`http://127.0.0.1:${(server.address() as { port: number }).port}`, 'service-key-1234');
    assert.equal(await l.checkout({ accountId: 'acc_1', planId: 'starter-monthly', successUrl: 'https://s.example/ok', cancelUrl: 'https://s.example/no' }), 'https://checkout.stripe.com/c/pay/cs_test_1');
    assert.deepEqual(seen[0], { path: '/v1/checkout', auth: 'Bearer service-key-1234', body: { product: 'shoutfetti-managed', plan: 'starter-monthly', account_id: 'acc_1', success_url: 'https://s.example/ok', cancel_url: 'https://s.example/no' } });
    await assert.rejects(() => l.portal({ accountId: 'acc_1', returnUrl: 'https://s.example/' }), /no portal address/);
    assert.deepEqual(seen[1]!.body, { account_id: 'acc_1', return_url: 'https://s.example/' });
  } finally { server.close(); }
});

test('the operator sees plan, status and usage only; nothing about payment or content', async (t) => {
  const f = setup();
  const h = await harness(t, {}, f.licensing);
  await h.signUp('a@example.com');
  assert.deepEqual(Object.keys(h.cp.overview()[0]! as Record<string, unknown>).sort(), ['accountId', 'approval', 'comped', 'createdAt', 'email', 'id', 'lastSeen', 'name', 'plan', 'pooledPosts', 'running', 'sendQueue', 'status', 'storageBytes', 'texting']);
});

test('the end of a paid period arrives in seconds and shows as the right date, never 1970', () => {
  const end = Date.UTC(2027, 0, 11, 15, 30);
  assert.equal(periodEndMs(end / 1000), end, 'seconds from the licensing service become milliseconds');
  assert.equal(periodEndMs(String(end / 1000)), end);
  assert.equal(periodEndMs(end), end, 'a value already in milliseconds is left alone');
  assert.equal(periodEndMs(1_790_000_000), 1_790_000_000_000);
  assert.deepEqual([periodEndMs(null), periodEndMs(0), periodEndMs('x'), periodEndMs(undefined)], [null, null, null, null]);
});

test('the licensing service is switched: stored account ids it does not know are minted again, comps stay, old paid assignments go, nothing is paused or deleted', async (t) => {
  const f = setup();
  const known = (id: string) => { if (id.startsWith('old-')) throw new LicensingError(404); };
  const licensing: Licensing = {
    ...f.licensing,
    async entitlement(id) { known(id); return { ...f.e }; },
    async checkout(o) { known(o.accountId); f.calls.push(`checkout ${o.accountId}`); return 'https://checkout.example/test'; },
    async portal(o) { known(o.accountId); f.calls.push(`portal ${o.accountId}`); return 'https://portal.example/test'; },
  };
  const h = await harness(t, OPEN, licensing);
  const jars = [await h.signUp('a@example.com'), await h.signUp('b@example.com'), await h.signUp('c@example.com'), await h.signUp('d@example.com')];
  const stale = (n: number, status: string) => h.db.prepare('UPDATE cp_accounts SET lic_id = ?, lic_status = ?, lic_plan = ? WHERE id = ?').run(`old-${n}`, status, 'pooled-social-monthly', n);
  const account = (n: number) => h.db.prepare('SELECT lic_id, lic_status, lic_plan, lic_paused FROM cp_accounts WHERE id = ?').get(n) as Record<string, unknown>;
  // 1: a former test subscriber (paid assignment, no comp). 2: a comp from the operator. 3: paused by the old licence. 4: a customer who opens checkout and the portal.
  stale(1, 'active'); h.meter.assign(1, 'pooled-social');
  stale(2, 'none'); h.meter.comp(2, 'starter', 'owner');
  stale(3, 'expired'); h.meter.assign(3, 'starter');
  await h.cp.suspend(3, 'licensing', 'licence expired'); h.db.prepare('UPDATE cp_accounts SET lic_paused = 1 WHERE id = 3').run();
  stale(4, 'none');
  const out = await h.cp.syncLicences();
  assert.deepEqual(out, { checked: 4, paused: 0, resumed: 0 });
  for (const n of [1, 2, 3, 4]) assert.equal(account(n).lic_id, `lic-cp:${n}`, 'a new account id from our own reference');
  assert.deepEqual([account(1).lic_status, account(1).lic_plan], ['none', null], 'what the old service said is forgotten');
  assert.equal(h.meter.planOf(1)?.key, 'trial', 'the old paid plan does not outlive its licence; the workspace is on the free trial');
  assert.equal(h.meter.isComp(1), true);
  assert.equal(h.meter.planOf(2)?.key, 'starter', 'a complimentary plan stays');
  assert.equal(h.meter.planOf(3)?.key, 'trial');
  const status = (id: number) => (h.db.prepare('SELECT status FROM cp_workspaces WHERE id = ?').get(id) as { status: string }).status;
  assert.deepEqual([1, 2, 3, 4].map(status), ['active', 'active', 'active', 'active'], 'nobody is paused, and the one the old licence had paused is resumed');
  assert.equal(Number(account(3).lic_paused), 0);
  assert.equal(h.cp.auditLog().filter((r) => r.action === 'licence.rebound').length, 4);
  // Already moved: a second sync changes nothing more.
  assert.equal(h.cp.auditLog().filter((r) => r.action === 'licence.rebound').length, (await h.cp.syncLicences(), 4));
  // The same switch seen first by checkout and by the portal.
  stale(4, 'none');
  assert.equal((await (await post(h, jars[3], '/cp/api/plan/checkout', { plan: 'starter', period: 'monthly' })).json() as { url: string }).url, 'https://checkout.example/test');
  assert.equal(account(4).lic_id, 'lic-cp:4');
  stale(4, 'none');
  assert.equal((await (await post(h, jars[3], '/cp/api/plan/portal')).json() as { url: string }).url, 'https://portal.example/test');
  assert.deepEqual(f.calls.slice(-2), ['checkout lic-cp:4', 'portal lic-cp:4']);
});

test('a licence the new service does have is picked up after the switch', async (t) => {
  const f = setup();
  const licensing: Licensing = { ...f.licensing, async entitlement(id) { if (id.startsWith('old-')) throw new LicensingError(404); return { ...f.e, status: 'active', active: true, plan: 'starter-monthly', tier: 'starter', source: 'stripe' }; } };
  const h = await harness(t, OPEN, licensing);
  await h.signUp('a@example.com');
  h.db.prepare("UPDATE cp_accounts SET lic_id = 'old-1', lic_status = 'active' WHERE id = 1").run();
  await h.cp.syncLicences();
  assert.equal(h.meter.planOf(1)?.key, 'starter');
  assert.equal(h.meter.isComp(1), false, 'a paid assignment, from the new service');
});
