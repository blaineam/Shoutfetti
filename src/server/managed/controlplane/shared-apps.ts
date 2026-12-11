// The hosted edition's own developer apps for X, YouTube and Meta: one app per network, used by every workspace.
//
// What this holds, and what it never gives out:
//  - Each app's client secret, read from a root-only file at start. It is never put in an environment variable, a command line, a log,
//    a workspace's folder or a workspace's memory. A workspace asks this service to make the one request that needs it (`relay`), and
//    this service sends it only to that network's own token address.
//  - The public client IDs, which a workspace needs to start a sign-in.
//  - The switches and limits that protect the operator's developer accounts: an off switch for each network, a block for one
//    workspace and one network, an hourly limit on sign-in requests for each workspace, a daily or monthly limit for the whole service,
//    and each plan's own allowance (kept in the usage meter).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../../shared/i18n/core.ts';
import type { DB } from '../../db.ts';
import { UserError } from '../../normalize.ts';
import { QuotaExceeded, X_LINK_UNITS } from '../usage.ts';
import type { UsageMeter } from '../usage.ts';
import { SHARED_PLACEHOLDER } from '../../secrets.ts';
import { rateLimiter } from './service.ts';

export const SHARED_NETWORKS = ['meta', 'instagram', 'threads', 'youtube', 'x'] as const;
export type SharedNetwork = (typeof SHARED_NETWORKS)[number];

export const NETWORK_LABEL: Record<SharedNetwork, string> = { meta: 'Facebook', instagram: 'Instagram', threads: 'Threads', youtube: 'YouTube', x: 'X' };

/** The only requests a client secret may ride on: method and exact address, per network. Anything else is refused, whatever it carries. */
const ALLOWED: Record<SharedNetwork, RegExp[]> = {
  x: [/^POST https:\/\/api\.(x|twitter)\.com\/2\/oauth2\/token$/],
  youtube: [/^POST https:\/\/oauth2\.googleapis\.com\/token$/],
  meta: [/^GET https:\/\/graph\.facebook\.com(\/v[\d.]+)?\/oauth\/access_token$/],
  instagram: [/^POST https:\/\/api\.instagram\.com\/oauth\/access_token$/, /^GET https:\/\/graph\.instagram\.com(\/v[\d.]+)?\/(access_token|refresh_access_token)$/],
  threads: [/^(POST|GET) https:\/\/graph\.threads\.net(\/v[\d.]+)?\/(oauth\/access_token|access_token|refresh_access_token)$/],
};

export interface Caps {
  /** Whole-service ceilings, in each network's own allowance units. A network left out has none. */
  perDay: Partial<Record<SharedNetwork, number>>;
  perMonth: Partial<Record<SharedNetwork, number>>;
}
/** YouTube: Google's separate upload bucket is 100 a day (kept a tenth under it). X: a day's budget of 270 units is about $4 and a month's 3,000 units about $45, at 1.5 cents a unit. */
export const DEFAULT_CAPS: Caps = { perDay: { youtube: 90, x: 270 }, perMonth: { x: 3000 } };

interface Secrets { clientId: string; clientSecret: string }

export class SharedApps {
  readonly #db: DB;
  readonly #meter: UsageMeter;
  readonly #apps = new Map<SharedNetwork, Secrets>();
  readonly #caps: Caps;
  readonly #clock: () => number;
  readonly #fetch: typeof fetch;
  readonly #extraAllow: RegExp[];
  readonly #hourly = rateLimiter(30, 3600_000);

  /** `dir` holds one file per network named `shared_<network>`, each `{"clientId": "...", "clientSecret": "..."}`. A missing file means that network is not offered. */
  constructor(o: { db: DB; meter: UsageMeter; dir: string | null; caps?: Caps; clock?: () => number; fetch?: typeof fetch; extraAllow?: RegExp[] }) {
    this.#db = o.db; this.#meter = o.meter; this.#caps = o.caps ?? DEFAULT_CAPS; this.#clock = o.clock ?? Date.now;
    this.#fetch = o.fetch ?? globalThis.fetch.bind(globalThis); this.#extraAllow = o.extraAllow ?? [];
    o.db.exec(`CREATE TABLE IF NOT EXISTS shared_switch (network TEXT PRIMARY KEY, off INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS shared_block (workspace_id INTEGER NOT NULL, network TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (workspace_id, network));
      CREATE TABLE IF NOT EXISTS shared_alert (network TEXT NOT NULL, period TEXT NOT NULL, cap INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (network, period));
      CREATE TABLE IF NOT EXISTS shared_global (network TEXT NOT NULL, period TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (network, period));`);
    if (o.dir) {
      for (const network of SHARED_NETWORKS) {
        let raw: string;
        try { raw = readFileSync(join(o.dir, `shared_${network}`), 'utf8'); } catch { continue; }
        if (!raw.trim()) continue;
        try {
          const j = JSON.parse(raw) as Partial<Secrets>;
          if (typeof j.clientId === 'string' && j.clientId.length >= 4 && typeof j.clientSecret === 'string' && j.clientSecret.length >= 4) this.#apps.set(network, { clientId: j.clientId, clientSecret: j.clientSecret });
          else console.error(`CONTROL PLANE: shared_${network} is not {"clientId","clientSecret"}; ${network} is not offered`);
        } catch { console.error(`CONTROL PLANE: shared_${network} is not valid JSON; ${network} is not offered`); }
      }
    }
  }

  offered(): SharedNetwork[] { return SHARED_NETWORKS.filter((n) => this.#apps.has(n)); }
  /** Public client IDs only: what a workspace process is told at start. */
  publicIds(): Partial<Record<SharedNetwork, string>> { return Object.fromEntries(this.offered().map((n) => [n, this.#apps.get(n)!.clientId])); }

  /** The public ids a workspace on this plan may use: only networks the plan gives an allowance for. A plan with none (own keys) gets none, and enters its own apps. */
  publicIdsFor(plan: { quota: Partial<Record<string, number>> } | null): Partial<Record<SharedNetwork, string>> {
    const all = this.publicIds();
    return Object.fromEntries(Object.entries(all).filter(([n]) => (plan?.quota[`pooledPosts:${n}`] ?? 0) > 0)) as Partial<Record<SharedNetwork, string>>;
  }

  // ---- Switches ----------------------------------------------------------------------------------

  setSwitch(network: SharedNetwork, off: boolean, reason: string): void {
    this.#db.prepare('INSERT INTO shared_switch (network, off, reason, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET off = excluded.off, reason = excluded.reason, at = excluded.at').run(network, off ? 1 : 0, reason.slice(0, 200), this.#clock());
  }
  isOff(network: SharedNetwork): boolean { return this.#db.prepare('SELECT off FROM shared_switch WHERE network = ?').get(network)?.off === 1; }
  block(workspaceId: number, network: SharedNetwork, reason: string): void {
    this.#db.prepare('INSERT INTO shared_block (workspace_id, network, reason, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET reason = excluded.reason, at = excluded.at').run(workspaceId, network, reason.slice(0, 200), this.#clock());
  }
  unblock(workspaceId: number, network: SharedNetwork): void { this.#db.prepare('DELETE FROM shared_block WHERE workspace_id = ? AND network = ?').run(workspaceId, network); }
  isBlocked(workspaceId: number, network: SharedNetwork): boolean { return this.#db.prepare('SELECT 1 FROM shared_block WHERE workspace_id = ? AND network = ?').get(workspaceId, network) !== undefined; }
  switches(): Array<{ network: SharedNetwork; offered: boolean; off: boolean }> { return SHARED_NETWORKS.map((network) => ({ network, offered: this.#apps.has(network), off: this.isOff(network) })); }

  /** Why this workspace may not use this network's shared app right now, in words the customer reads, or null. */
  #refusal(workspaceId: number, network: SharedNetwork): UserError | null {
    const label = NETWORK_LABEL[network];
    if (!this.#apps.has(network)) return new UserError(msg('The service does not have a {network} app set up yet.', { network: label }), 503);
    if (this.isOff(network)) return new UserError(msg('Posting to {network} through the service is switched off for now. Nothing was sent.', { network: label }), 503);
    if (this.isBlocked(workspaceId, network)) return new UserError(msg('Posting to {network} through the service is switched off for your workspace. Contact the operator.', { network: label }), 403);
    return null;
  }

  // ---- Allowance ---------------------------------------------------------------------------------

  /** One post's worth of a network's allowance (`units` for an X post with a link). Nothing is taken if any limit says no. */
  consume(workspaceId: number, network: SharedNetwork, units: number): void {
    const no = this.#refusal(workspaceId, network);
    if (no) throw no;
    const label = NETWORK_LABEL[network];
    const metric = `pooledPosts:${network}` as const;
    // The whole service's ceiling first (it is what protects the developer account), then the plan's own.
    const now = new Date(this.#clock()).toISOString();
    const periods: Array<[string, number | undefined]> = [[now.slice(0, 10), this.#caps.perDay[network]], [now.slice(0, 7), this.#caps.perMonth[network]]];
    for (const [period, cap] of periods) {
      if (cap === undefined) continue;
      const used = Number(this.#db.prepare('SELECT amount FROM shared_global WHERE network = ? AND period = ?').get(network, period)?.amount ?? 0);
      if (used + units > cap) {
        this.#alert(network, period, cap);
        throw new UserError(msg('{network} is at its limit for everyone right now. Try again later. Nothing was sent.', { network: label }), 429);
      }
    }
    try {
      this.#meter.consume(workspaceId, metric, units);
    } catch (error) {
      if (error instanceof QuotaExceeded) {
        throw new UserError(error.limit === 0
          ? msg('Your plan does not include posting to {network} through the service.', { network: label })
          : msg('{network} allowance this month: {used} of {limit} used. A post with a link counts as {link} plain posts. It starts again on the 1st.', { network: label, used: String(this.#meter.used(workspaceId, metric)), limit: String(error.limit), link: String(X_LINK_UNITS) }), 429);
      }
      throw error;
    }
    for (const [period, cap] of periods) {
      if (cap === undefined) continue;
      this.#db.prepare('INSERT INTO shared_global (network, period, amount) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET amount = amount + excluded.amount').run(network, period, units);
    }
  }

  readonly #alerted = new Set<string>();
  /** Said once per network and period, loudly, so a runaway shows in the logs and the admin view; the cap itself is what stops it. */
  #alert(network: SharedNetwork, period: string, cap: number): void {
    const key = `${network}:${period}`;
    if (this.#alerted.has(key)) return;
    this.#alerted.add(key);
    this.#db.prepare('INSERT OR IGNORE INTO shared_alert (network, period, cap, at) VALUES (?, ?, ?, ?)').run(network, period, cap, this.#clock());
    console.error(`CONTROL PLANE: ALERT: the whole-service ${NETWORK_LABEL[network]} limit for ${period} (${cap}) was reached; further posts are refused until it resets.`);
  }
  /** Limits reached, newest first, for the operator's view. */
  alerts(): Array<{ network: string; period: string; cap: number; at: number }> {
    return this.#db.prepare('SELECT network, period, cap, at FROM shared_alert ORDER BY at DESC LIMIT 20').all().map((r) => ({ network: String(r.network), period: String(r.period), cap: Number(r.cap), at: Number(r.at) }));
  }
  /** What the whole service has used so far this day and month, per capped network, against its caps. */
  totals(): Array<{ network: string; day: number; dayCap: number | null; month: number; monthCap: number | null }> {
    const t = new Date(this.#clock()).toISOString();
    const used = (n: string, p: string) => Number(this.#db.prepare('SELECT amount FROM shared_global WHERE network = ? AND period = ?').get(n, p)?.amount ?? 0);
    return SHARED_NETWORKS.map((n) => ({ network: n, day: used(n, t.slice(0, 10)), dayCap: this.#caps.perDay[n] ?? null, month: used(n, t.slice(0, 7)), monthCap: this.#caps.perMonth[n] ?? null }));
  }

  // ---- The one request that needs a secret ---------------------------------------------------------

  /**
   * Sends a token request for a workspace, with the real secret in place of the stand-in. The request must be a token request of
   * the network the stand-in names, to that network's own address, or it is refused and the secret goes nowhere.
   */
  async relay(workspaceId: number, req: { method: string; url: string; headers: Record<string, string>; body: string }): Promise<{ status: number; body: string; contentType: string }> {
    const everything = [req.url, decodeURIComponent(req.url), req.body, decodeURIComponent(req.body), ...Object.values(req.headers).map((h) => /^Basic /.test(h) ? Buffer.from(h.slice(6), 'base64').toString('utf8') : h)].join('\n');
    const named = new Set([...everything.matchAll(new RegExp(`${SHARED_PLACEHOLDER}([a-z]+)`, 'g'))].map((m) => m[1]!));
    const network = [...named][0] as SharedNetwork | undefined;
    if (named.size !== 1 || !network || !(SHARED_NETWORKS as readonly string[]).includes(network)) throw new UserError(msg('That request was refused.'), 403);
    const no = this.#refusal(workspaceId, network);
    if (no) throw no;
    let target: URL;
    try { target = new URL(req.url); } catch { throw new UserError(msg('That request was refused.'), 403); }
    const key = `${req.method.toUpperCase()} ${target.origin}${target.pathname}`;
    if (!ALLOWED[network].some((r) => r.test(key)) && !this.#extraAllow.some((r) => r.test(key))) throw new UserError(msg('That request was refused.'), 403);
    if (!this.#hourly(`${workspaceId}:${network}`)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    const app = this.#apps.get(network)!;
    const swap = (text: string) => text.split(SHARED_PLACEHOLDER + network).join(app.clientSecret);
    const swapEncoded = (text: string) => swap(text).split(encodeURIComponent(SHARED_PLACEHOLDER + network)).join(encodeURIComponent(app.clientSecret));
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (/^(host|content-length|connection|cookie|x-sf-)/i.test(name)) continue;
      headers[name] = /^Basic /.test(value) ? `Basic ${Buffer.from(swap(Buffer.from(value.slice(6), 'base64').toString('utf8'))).toString('base64')}` : swap(value);
    }
    const response = await this.#fetch(swapEncoded(req.url), { method: req.method, headers, body: req.method.toUpperCase() === 'GET' || !req.body ? undefined : swapEncoded(req.body), redirect: 'error', signal: AbortSignal.timeout(20_000) });
    const text = (await response.text()).slice(0, 64 * 1024);
    // A network that echoes the secret back is never passed on.
    return { status: response.status, body: text.split(app.clientSecret).join('[removed]'), contentType: response.headers.get('content-type') ?? 'application/json' };
  }
}
