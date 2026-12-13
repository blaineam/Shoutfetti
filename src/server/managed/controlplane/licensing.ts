// Who has paid, asked of the shared licensing service (blaineam/Licensing). The control plane keeps no payment data: it keeps the
// licensing account id of each customer account, the last status it was told, and when. Nothing about a workspace's content is ever sent.
//   POST   /v1/accounts {external_ref: "cp:<cp account id>"}          once per customer account (idempotent)
//   GET    /v1/accounts/:id/entitlement?product=shoutfetti-managed    pulled on a timer
//   DELETE /v1/accounts/:id                                           when the customer's last workspace is deleted
// A failed or slow answer is never a reason to pause anyone: the last known status stands.
import { readFileSync } from 'node:fs';

export const PRODUCT = 'shoutfetti-managed';

export type LicenceStatus = 'active' | 'grace' | 'expired' | 'refunded' | 'revoked' | 'none';
export interface Entitlement {
  status: LicenceStatus; active: boolean; plan: string | null; source: string | null; periodEnd: number | null;
  /** monthly or yearly, when the service says. */
  period: 'monthly' | 'yearly' | null;
  /** The plan family (starter, pooled-social); the plan id is `<tier>-monthly` or `<tier>-yearly`. */
  tier: string | null;
  /** Cancelled, and ends at the end of the paid period. */
  cancelling: boolean;
  /** Where an App Store or Google Play purchase is managed, when the service gives a link. */
  manageUrl: string | null;
}

export interface Licensing {
  /** The licensing service's id for this customer account, made on first use. */
  ensureAccount(externalRef: string): Promise<string>;
  entitlement(licenceAccountId: string): Promise<Entitlement>;
  /** Erases the customer at the licensing service. Does not cancel anything at Stripe or Apple. */
  remove(licenceAccountId: string): Promise<void>;
  /** A hosted checkout page (the licensing service owns checkout and the payment webhook; test mode is enforced there). */
  checkout(o: { accountId: string; planId: string; successUrl: string; cancelUrl: string }): Promise<string>;
  /** The payment provider's customer portal: plan switching, cancelling, payment method, invoices. */
  portal(o: { accountId: string; returnUrl: string }): Promise<string>;
}

/** The licensing service's address, checked: https, except plain http where the traffic never leaves the machine or the home network
 * (loopback, a single-word docker service name such as http://licensing:8787, or a private LAN address). Returns its origin. */
/** The licensing service answered, and not with success. `status` is its HTTP status (404: it does not know that account). */
export class LicensingError extends Error {
  readonly status: number;
  constructor(status: number) { super(`The licensing service answered ${status}.`); this.status = status; }
}
export const isUnknownAccount = (error: unknown): boolean => error instanceof LicensingError && error.status === 404;

export function checkLicenceAddress(base: string): string {
  const url = new URL(base);
  const host = url.hostname;
  const private10 = /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(host);
  const local = host === 'localhost' || host === '127.0.0.1' || (!host.includes('.') && !host.includes(':')) || private10;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('The licensing service address must use https:// (plain http is allowed only for localhost, a docker service name or a private LAN address).');
  return url.origin;
}

export class HttpLicensing implements Licensing {
  readonly #base: string;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  constructor(base: string, key: string, fetcher: typeof fetch = fetch) {
    this.#base = checkLicenceAddress(base);
    this.#key = key.trim();
    this.#fetch = fetcher;
  }
  async #call(method: string, path: string, body?: unknown): Promise<Record<string, any>> {
    const answer = await this.#fetch(`${this.#base}${path}`, {
      method, signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${this.#key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!answer.ok) throw new LicensingError(answer.status);
    return (await answer.json().catch(() => ({}))) as Record<string, any>;
  }
  async ensureAccount(externalRef: string): Promise<string> {
    const made = await this.#call('POST', '/v1/accounts', { external_ref: externalRef });
    if (typeof made.account_id !== 'string' && typeof made.account_id !== 'number') throw new Error('The licensing service gave no account id.');
    return String(made.account_id);
  }
  async entitlement(id: string): Promise<Entitlement> {
    const e = await this.#call('GET', `/v1/accounts/${encodeURIComponent(id)}/entitlement?product=${PRODUCT}`);
    const known: LicenceStatus[] = ['active', 'grace', 'expired', 'refunded', 'revoked', 'none'];
    const status = known.includes(e.status) ? (e.status as LicenceStatus) : 'none';
    return { status, active: e.active === true, plan: typeof e.plan === 'string' ? e.plan : null, source: typeof e.source === 'string' ? e.source : null, periodEnd: typeof e.current_period_end === 'number' ? e.current_period_end : null,
      period: /^(month|monthly)$/.test(String(e.interval ?? e.period ?? '')) ? 'monthly' : /^(year|yearly|annual)$/.test(String(e.interval ?? e.period ?? '')) ? 'yearly' : null,
      tier: typeof e.tier === 'string' ? e.tier : typeof e.plan === 'string' ? e.plan.replace(/-(monthly|yearly)$/, '') : null,
      cancelling: e.cancel_at_period_end === true, manageUrl: typeof e.manage_url === 'string' && /^https:\/\//.test(e.manage_url) ? e.manage_url : null };
  }
  async checkout(o: { accountId: string; planId: string; successUrl: string; cancelUrl: string }): Promise<string> {
    const made = await this.#call('POST', '/v1/checkout', { product: PRODUCT, plan: o.planId, account_id: o.accountId, success_url: o.successUrl, cancel_url: o.cancelUrl });
    if (typeof made.url !== 'string' || !/^https:\/\//.test(made.url)) throw new Error('The licensing service gave no checkout address.');
    return made.url;
  }
  async portal(o: { accountId: string; returnUrl: string }): Promise<string> {
    const made = await this.#call('POST', '/v1/portal', { account_id: o.accountId, return_url: o.returnUrl });
    if (typeof made.url !== 'string' || !/^https:\/\//.test(made.url)) throw new Error('The licensing service gave no portal address.');
    return made.url;
  }
  async remove(id: string): Promise<void> {
    await this.#call('DELETE', `/v1/accounts/${encodeURIComponent(id)}`);
  }
}

/** From the environment: the address and a key file (0600, outside the repository). Neither set means no licensing and no pausing. */
export function licensingFromEnv(env: NodeJS.ProcessEnv): Licensing | null {
  const url = env.SHOUTFETTI_CP_LICENCE_URL;
  if (!url) return null;
  const key = env.SHOUTFETTI_CP_LICENCE_KEY_FILE ? readFileSync(env.SHOUTFETTI_CP_LICENCE_KEY_FILE, 'utf8') : '';
  // An empty key file means "no licensing yet": the service starts, and nobody is paused.
  if (!key.trim()) return null;
  return new HttpLicensing(url, key);
}
