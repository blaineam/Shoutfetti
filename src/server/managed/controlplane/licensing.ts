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
}

export class HttpLicensing implements Licensing {
  readonly #base: string;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  constructor(base: string, key: string, fetcher: typeof fetch = fetch) {
    const url = new URL(base);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !local) throw new Error('The licensing service address must use https://.');
    this.#base = url.origin;
    this.#key = key.trim();
    this.#fetch = fetcher;
  }
  async #call(method: string, path: string, body?: unknown): Promise<Record<string, any>> {
    const answer = await this.#fetch(`${this.#base}${path}`, {
      method, signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${this.#key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!answer.ok) throw new Error(`The licensing service answered ${answer.status}.`);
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
      cancelling: e.cancel_at_period_end === true, manageUrl: typeof e.manage_url === 'string' && /^https:\/\//.test(e.manage_url) ? e.manage_url : null };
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
