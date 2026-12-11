// Stripe in test mode only: a live key is refused, the key is read from a file, no card is ever handled, and each action is the right Stripe call.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { billingFromEnv, StripeBilling } from '../src/server/managed/controlplane/stripe.ts';
import { DEFAULT_PLANS } from '../src/server/managed/usage.ts';

const KEY = 'sk_test_abcdefghijklmnop';
const starter = DEFAULT_PLANS.find((p) => p.key === 'starter')!;

function fake(answers: Record<string, unknown>) {
  const seen: Array<{ method: string; url: string; body: string; auth: string }> = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ method: String(init.method), url, body: String(init.body ?? ''), auth: String((init.headers as Record<string, string>).authorization) });
    const path = new URL(url).pathname;
    const hit = answers[path];
    return hit === undefined ? new Response('{"error":{"code":"nope"}}', { status: 404 }) : Response.json(hit);
  }) as unknown as typeof fetch;
  return { f, seen };
}

test('a live key is refused, a test key is accepted, and the key comes from a file', () => {
  for (const bad of ['sk_live_abcdefghijklmnop', 'rk_live_abcdefghijklmnop', '', 'whsec_abcdefghijkl', 'pk_test_abcdefghijkl']) assert.throws(() => new StripeBilling(bad), /TEST MODE ONLY/);
  new StripeBilling(KEY);
  new StripeBilling('rk_test_abcdefghijklmnop');
  const dir = mkdtempSync(join(tmpdir(), 'sf-stripe-'));
  try {
    assert.equal(billingFromEnv({}), null, 'no file named: billing is not open');
    writeFileSync(join(dir, 'k'), '');
    assert.equal(billingFromEnv({ SHOUTFETTI_CP_STRIPE_KEY_FILE: join(dir, 'k') }), null, 'an empty file: billing is not open');
    assert.equal(billingFromEnv({ SHOUTFETTI_CP_STRIPE_KEY_FILE: join(dir, 'missing') }), null);
    writeFileSync(join(dir, 'k'), `${KEY}\n`);
    assert.ok(billingFromEnv({ SHOUTFETTI_CP_STRIPE_KEY_FILE: join(dir, 'k') }));
    writeFileSync(join(dir, 'k'), 'sk_live_abcdefghijklmnop\n');
    assert.throws(() => billingFromEnv({ SHOUTFETTI_CP_STRIPE_KEY_FILE: join(dir, 'k') }), /TEST MODE ONLY/, 'a live key in the file stops the service from starting');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('checkout is a hosted subscription session with the plan price and the licensing id, and only a Stripe-hosted address is returned', async () => {
  const { f, seen } = fake({ '/v1/checkout/sessions': { url: 'https://checkout.stripe.com/c/pay/cs_test_1' } });
  const url = await new StripeBilling(KEY, f).checkout({ licId: 'lic-1', email: 'a@example.com', plan: starter, period: 'yearly', successUrl: 'https://s.example/#ok', cancelUrl: 'https://s.example/#no' });
  assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_1');
  const body = decodeURIComponent(seen[0]!.body);
  assert.equal(seen[0]!.auth, `Bearer ${KEY}`);
  for (const part of ['mode=subscription', 'client_reference_id=lic-1', 'line_items[0][price_data][unit_amount]=5999', 'line_items[0][price_data][recurring][interval]=year', 'metadata[lic_id]=lic-1', 'subscription_data[metadata][plan]=starter']) assert.ok(body.includes(part), part);
  assert.ok(!/card|payment_method/i.test(body.replace('payment_method_types', '')), 'no card detail is ever sent or handled here');
  const evil = fake({ '/v1/checkout/sessions': { url: 'https://evil.example/pay' } });
  await assert.rejects(() => new StripeBilling(KEY, evil.f).checkout({ licId: 'l', email: 'a@example.com', plan: starter, period: 'monthly', successUrl: 'https://s.example/', cancelUrl: 'https://s.example/' }), /could not do that/);
});

test('change is prorated by Stripe, cancel and resume are at the end of the period, and the portal is a Stripe-hosted page', async () => {
  const sub = { id: 'sub_1', customer: 'cus_1', status: 'active', items: { data: [{ id: 'si_1', price: { product: 'prod_1' } }] } };
  const { f, seen } = fake({ '/v1/subscriptions/search': { data: [sub] }, '/v1/subscriptions/sub_1': sub, '/v1/billing_portal/sessions': { url: 'https://billing.stripe.com/p/session/test_1' } });
  const s = new StripeBilling(KEY, f);
  const pooled = DEFAULT_PLANS.find((p) => p.key === 'pooled-social')!;
  await s.change({ licId: 'lic-1', plan: pooled, period: 'monthly' });
  const change = decodeURIComponent(seen.find((x) => x.method === 'POST')!.body);
  for (const part of ['proration_behavior=create_prorations', 'items[0][id]=si_1', 'items[0][price_data][unit_amount]=1299', 'items[0][price_data][product]=prod_1']) assert.ok(change.includes(part), part);
  await s.cancel({ licId: 'lic-1' });
  assert.ok(decodeURIComponent(seen.at(-1)!.body).includes('cancel_at_period_end=true'));
  await s.resume({ licId: 'lic-1' });
  assert.ok(decodeURIComponent(seen.at(-1)!.body).includes('cancel_at_period_end=false'));
  assert.equal(await s.portal({ licId: 'lic-1', returnUrl: 'https://s.example/' }), 'https://billing.stripe.com/p/session/test_1');
  assert.ok(seen[0]!.url.includes('/v1/subscriptions/search?query='), 'the subscription is found by the licensing id in its metadata');
  const none = fake({ '/v1/subscriptions/search': { data: [] } });
  await assert.rejects(() => new StripeBilling(KEY, none.f).cancel({ licId: 'x' }), /no subscription/);
});

test('a Stripe error is never shown to the customer in the provider\'s own words', async () => {
  const f = (async () => new Response('{"error":{"code":"secret_internal","message":"acct_123 internals"}}', { status: 500 })) as unknown as typeof fetch;
  const log = console.error; const lines: string[] = []; console.error = (m: string) => { lines.push(String(m)); };
  try {
    await assert.rejects(() => new StripeBilling(KEY, f).portal({ licId: 'x', returnUrl: 'https://s.example/' }), (e: Error) => !e.message.includes('acct_123') && /could not do that/.test(e.message));
  } finally { console.error = log; }
  assert.ok(lines[0]!.includes('answered 500'));
});
