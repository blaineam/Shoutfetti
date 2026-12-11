// Stripe, TEST MODE ONLY. The control plane asks Stripe for hosted pages (Checkout, the Customer Portal) and for subscription changes; it never
// sees or stores a card. The key is read from a root-only file, never an environment variable, and a live key is refused here: going live
// is a separate, deliberate change the owner makes, not a setting.
import { readFileSync } from 'node:fs';
import { msg } from '../../../shared/i18n/core.ts';
import { UserError } from '../../normalize.ts';
import type { BillingProvider, Period } from './billing.ts';
import type { Plan } from '../usage.ts';

const NAMES: Record<string, string> = { starter: 'Starter', 'pooled-social': 'Pooled social' };

export class StripeBilling implements BillingProvider {
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #base: string;
  constructor(key: string, fetcher: typeof fetch = fetch, base = 'https://api.stripe.com') {
    const k = key.trim();
    if (!/^(sk|rk)_test_[A-Za-z0-9]{8,}$/.test(k)) throw new Error('Stripe is in TEST MODE ONLY: the key must be a test key (sk_test_ or rk_test_). A live key is refused.');
    this.#key = k; this.#fetch = fetcher; this.#base = base;
  }

  /** Stripe takes nested form fields (a[b][0]=c). */
  static form(values: Record<string, unknown>, prefix = ''): string[] {
    const out: string[] = [];
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined || v === null) continue;
      const name = prefix ? `${prefix}[${k}]` : k;
      if (Array.isArray(v)) v.forEach((item, i) => out.push(...(typeof item === 'object' ? StripeBilling.form(item as Record<string, unknown>, `${name}[${i}]`) : [`${encodeURIComponent(`${name}[${i}]`)}=${encodeURIComponent(String(item))}`])));
      else if (typeof v === 'object') out.push(...StripeBilling.form(v as Record<string, unknown>, name));
      else out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(v))}`);
    }
    return out;
  }

  async #call(method: 'GET' | 'POST', path: string, values: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const body = StripeBilling.form(values).join('&');
    const url = `${this.#base}${path}${method === 'GET' && body ? `?${body}` : ''}`;
    const answer = await this.#fetch(url, {
      method, signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${this.#key}`, ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: method === 'POST' ? body : undefined,
    });
    const json = (await answer.json().catch(() => ({}))) as Record<string, any>;
    if (!answer.ok) {
      // The provider's own words are not shown to a customer (they can name internals); the status is logged for the operator.
      console.error(`CONTROL PLANE: Stripe ${method} ${path} answered ${answer.status} ${String(json.error?.code ?? json.error?.type ?? '')}`);
      throw new UserError(msg('The payment provider could not do that right now. Nothing was changed. Try again in a few minutes.'), 502);
    }
    return json;
  }

  async #subscription(licId: string): Promise<Record<string, any>> {
    const found = await this.#call('GET', '/v1/subscriptions/search', { query: `metadata['lic_id']:'${licId.replace(/'/g, '')}'`, limit: 5 });
    const sub = (found.data as Array<Record<string, any>> | undefined)?.find((s) => ['active', 'trialing', 'past_due'].includes(String(s.status)));
    if (!sub) throw new UserError(msg('There is no subscription to change.'), 404);
    return sub;
  }

  async checkout(o: { licId: string; email: string; plan: Plan; period: Period; successUrl: string; cancelUrl: string }): Promise<string> {
    const cents = o.period === 'yearly' ? o.plan.yearlyCents : o.plan.priceCents;
    if (!cents) throw new UserError(msg('Choose monthly or yearly.'), 400);
    const meta = { lic_id: o.licId, plan: o.plan.key, period: o.period };
    const session = await this.#call('POST', '/v1/checkout/sessions', {
      mode: 'subscription', client_reference_id: o.licId, customer_email: o.email, success_url: o.successUrl, cancel_url: o.cancelUrl,
      line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: cents, recurring: { interval: o.period === 'yearly' ? 'year' : 'month' }, product_data: { name: `Shoutfetti ${NAMES[o.plan.key] ?? o.plan.key}` } } }],
      metadata: meta, subscription_data: { metadata: meta },
    });
    if (typeof session.url !== 'string' || !/^https:\/\/checkout\.stripe\.com\//.test(session.url)) throw new UserError(msg('The payment provider could not do that right now. Nothing was changed. Try again in a few minutes.'), 502);
    return session.url;
  }

  async portal(o: { licId: string; returnUrl: string }): Promise<string> {
    const sub = await this.#subscription(o.licId);
    const session = await this.#call('POST', '/v1/billing_portal/sessions', { customer: sub.customer, return_url: o.returnUrl });
    if (typeof session.url !== 'string' || !/^https:\/\/billing\.stripe\.com\//.test(session.url)) throw new UserError(msg('The payment provider could not do that right now. Nothing was changed. Try again in a few minutes.'), 502);
    return session.url;
  }

  async change(o: { licId: string; plan: Plan; period: Period }): Promise<void> {
    const cents = o.period === 'yearly' ? o.plan.yearlyCents : o.plan.priceCents;
    if (!cents) throw new UserError(msg('Choose monthly or yearly.'), 400);
    const sub = await this.#subscription(o.licId);
    const item = sub.items?.data?.[0];
    await this.#call('POST', `/v1/subscriptions/${encodeURIComponent(String(sub.id))}`, {
      items: [{ id: item.id, price_data: { currency: 'usd', unit_amount: cents, recurring: { interval: o.period === 'yearly' ? 'year' : 'month' }, product: item.price.product } }],
      // The provider works out the credit for the unused part of the old plan and the charge for the new one.
      proration_behavior: 'create_prorations', cancel_at_period_end: false, metadata: { lic_id: o.licId, plan: o.plan.key, period: o.period },
    });
  }
  async cancel(o: { licId: string }): Promise<void> {
    const sub = await this.#subscription(o.licId);
    await this.#call('POST', `/v1/subscriptions/${encodeURIComponent(String(sub.id))}`, { cancel_at_period_end: true });
  }
  async resume(o: { licId: string }): Promise<void> {
    const sub = await this.#subscription(o.licId);
    await this.#call('POST', `/v1/subscriptions/${encodeURIComponent(String(sub.id))}`, { cancel_at_period_end: false });
  }
}

/** From a root-only key file. Missing or empty means billing is not open. A live key throws at start, loudly. */
export function billingFromEnv(env: NodeJS.ProcessEnv): StripeBilling | null {
  const file = env.SHOUTFETTI_CP_STRIPE_KEY_FILE;
  if (!file) return null;
  let key = '';
  try { key = readFileSync(file, 'utf8'); } catch { return null; }
  return key.trim() ? new StripeBilling(key) : null;
}
