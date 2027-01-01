// The control plane's logic, with no HTTP in it: accounts, sign-in links, sessions, tokens, workspace lifecycle, comps and the audit
// log. It knows who the customers are and nothing they make: it never opens a workspace's database.
import { createHash, randomBytes } from 'node:crypto';
import { UserError } from '../../normalize.ts';
import type { DB } from '../../db.ts';
import { msg } from '../../../shared/i18n/core.ts';
import { join } from 'node:path';
import { askLine, type LineAnswer } from '../linedoor.ts';
import { queuesOf, SendQueue } from '../sendqueue.ts';
import type { WorkspaceStore } from '../store.ts';
import { UsageMeter } from '../usage.ts';
import type { CpConfig } from './config.ts';
import { type Account, audit, type Workspace, workspaceOf } from './db.ts';
import { type Entitlement, isUnknownAccount, type Licensing } from './licensing.ts';
import type { Mailer } from './mail.ts';
import { OperatorPasskeys, type OperatorSession } from './passkeys.ts';
import type { WorkerPool } from './pool.ts';
import type { SharedApps } from './shared-apps.ts';
import { translator } from '../chrome.ts';
import { assertFits, ENDING_NOTE, offers, OPTIONAL_NOTE, type Period, periodOf, planByKey, planId, type PlanState } from './billing.ts';
import { DEFAULT_PLANS } from '../usage.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const LINK_MS = 15 * 60_000;
export const SESSION_MS = 30 * 24 * 3600_000;
export const ADMIN_SESSION_MS = 8 * 3600_000;
export const TOKEN_PREFIX = 'sfc_';
/** What an access token for work that runs by itself may do. */
export const TOKEN_CAN = ['read edit', 'read edit send'];
export const DECISION_MS = 7 * 24 * 3600_000;
const DECISION_LINK_MS = 48 * 3600_000;

export function rateLimiter(limit: number, windowMs: number, clock: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const cutoff = clock() - windowMs;
    if (hits.size > 10_000) hits.clear();
    const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);
    // A refused try is not counted: trying on while refused never makes the wait longer.
    const ok = recent.length < limit;
    if (ok) recent.push(clock());
    hits.set(key, recent);
    return ok;
  };
}

export const normalizeEmail = (value: unknown): string => {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw new UserError(msg('Enter a valid email address.'));
  return email;
};

/** The networks an owner can connect to their token line. */
export type LineNetwork = 'meta' | 'instagram';
export interface Tenant { account: Account; workspace: Workspace }
export type Via = 'session' | 'token';

export class ControlPlane {
  readonly db: DB;
  readonly meter: UsageMeter;
  readonly config: CpConfig;
  readonly store: WorkspaceStore;
  readonly pool: WorkerPool;
  readonly mailer: Mailer;
  readonly clock: () => number;
  readonly licensing: Licensing | null;
  /** The service's own developer apps, or null where none is set up. */
  readonly shared: SharedApps | null;
  readonly passkeys: OperatorPasskeys;
  readonly #byIp = rateLimiter(10, 15 * 60_000);
  readonly #byCaller = rateLimiter(5, 60 * 60_000);
  readonly #byEmail = rateLimiter(5, 60 * 60_000);
  // Approval mode: how many NEW requests one address, and the whole service, may make in a day, how many may wait at once, and how often the owners are mailed.
  readonly #newByIp = rateLimiter(3, 24 * 3600_000);
  readonly #newAll = rateLimiter(50, 24 * 3600_000);
  readonly #noticeAll = rateLimiter(5, 3600_000);
  readonly #digest = rateLimiter(1, 3600_000);
  readonly #decide = rateLimiter(20, 15 * 60_000);
  static readonly PENDING_CAP = 200;

  constructor(o: { db: DB; meter: UsageMeter; config: CpConfig; store: WorkspaceStore; pool: WorkerPool; mailer: Mailer; licensing?: Licensing | null; shared?: SharedApps | null; clock?: () => number }) {
    this.licensing = o.licensing ?? null;
    this.shared = o.shared ?? null;
    this.clock = o.clock ?? Date.now;
    this.db = o.db; this.meter = o.meter; this.config = o.config; this.store = o.store; this.pool = o.pool; this.mailer = o.mailer;
    this.passkeys = new OperatorPasskeys(o.db, o.config.origin, this.clock);
  }

  // ---- Sign-in links -------------------------------------------------------------------------

  /**
   * Always answers the same, whether or not the address has an account, so the form cannot be used to find out who is a customer.
   * The mail is sent after the answer, so timing says nothing either. A new address gets a link only while sign-up is open.
   */
  requestLink(input: { email: unknown; acceptTerms: unknown; signin?: boolean; language: string; purpose: 'customer' | 'admin'; ip: string }): void {
    const email = normalizeEmail(input.email);
    // Signing in needs no terms again, but then only an existing account is sent a link: a new address has to join (and accept the terms) first.
    const signinOnly = input.signin === true && input.acceptTerms !== true && input.purpose === 'customer';
    // An operator is not a customer: no terms to accept, only the allow-list (checked after the answer, so the reply is the same for everyone).
    if (input.purpose === 'customer' && input.acceptTerms !== true && !signinOnly) throw new UserError(msg('Accept the terms and the privacy notice to continue.'));
    // Who asks is what is limited. An address that many have asked for is never refused: it gets no more mail while a link sent to it still
    // works, and a new one as soon as none does, so its owner always has a way in.
    if (!this.#byIp(input.ip) || !this.#byCaller(`${input.ip} ${email}`)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    const enough = !this.#byEmail(email);
    void this.#sendLink(email, input.language, input.purpose, signinOnly, input.ip, enough).catch((error: Error) => console.error(`CONTROL PLANE: sign-in link failed: ${error.stack ?? error.message}`));
  }

  async #sendLink(email: string, language: string, purpose: 'customer' | 'admin', signinOnly = false, ip = 'direct', enough = false): Promise<void> {
    if (enough && this.#hasLink(email, purpose)) return;
    if (purpose === 'admin') {
      if (!this.config.operators.includes(email)) return;
    } else {
      const known = this.db.prepare('SELECT approval FROM cp_accounts WHERE email = ?').get(email);
      // Only an approved account is sent a link. Pending, rejected and revoked addresses get the same reply and nothing else.
      if (known) { if (known.approval !== 'approved') return; }
      else if (signinOnly || this.config.signup === 'closed') return;
      else if (this.config.signup === 'approval' && !this.#mayAsk(ip)) return;
    }
    const token = this.#mintLink(email, language, purpose, LINK_MS);
    const path = purpose === 'admin' ? '/cp/admin/enter' : '/cp/enter';
    await this.mailer.send({
      to: email, subject: msg('Your Shoutfetti sign-in link'),
      text: `${msg('Open this link to sign in to Shoutfetti. It works once and expires in 15 minutes.')}\n\n${this.config.origin}${path}#${token}\n\n${msg('If you did not ask for this, ignore this email. Nothing happens unless the link is opened.')}`,
    });
  }

  /** Whether a link sent in the last 15 minutes is still unused. One that was made to last longer counts only in its last 15 minutes. */
  #hasLink(email: string, purpose: 'customer' | 'admin'): boolean {
    return this.db.prepare('SELECT 1 FROM cp_links WHERE email = ? AND purpose = ? AND expires_at > ? AND expires_at <= ?').get(email, purpose, this.clock(), this.clock() + LINK_MS) !== undefined;
  }

  #mintLink(email: string, language: string, purpose: 'customer' | 'admin', ttlMs: number): string {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM cp_links WHERE expires_at < ?').run(this.clock());
    this.db.prepare('INSERT INTO cp_links (hash, email, purpose, accepted_terms, language, expires_at) VALUES (?, ?, ?, 1, ?, ?)')
      .run(hash(token), email, purpose, language.slice(0, 8), this.clock() + ttlMs);
    return token;
  }

  /** Approval mode, a new address: a few requests per address and per day, and a ceiling on how many can wait. Over any of them the request is quietly dropped. */
  #mayAsk(ip: string): boolean {
    const waiting = Number(this.db.prepare("SELECT count(*) AS n FROM cp_accounts WHERE approval = 'pending'").get()?.n ?? 0);
    return this.#newByIp(ip) && this.#newAll('all') && waiting < ControlPlane.PENDING_CAP;
  }

  /** Uses a link up (once, atomically). A customer link makes the account, and its workspace, the first time. */
  /** Who a link is for and how long it has left, without using it up. A link that is unknown, used or expired is refused the same way a redeem would be. */
  peek(token: string, purpose: 'customer' | 'admin'): { email: string; minutes: number; firstTime: boolean } {
    const row = this.db.prepare('SELECT email, expires_at FROM cp_links WHERE hash = ? AND purpose = ?').get(hash(String(token)), purpose);
    if (!row || Number(row.expires_at) < this.clock()) throw new UserError(msg('That link has expired or was already used. Ask for a new one.'), 410);
    const email = String(row.email);
    const known = purpose === 'admin' || this.db.prepare('SELECT 1 FROM cp_accounts WHERE email = ?').get(email) !== undefined;
    return { email, minutes: Math.max(1, Math.ceil((Number(row.expires_at) - this.clock()) / 60_000)), firstTime: !known };
  }

  redeem(token: string, purpose: 'customer' | 'admin'): { session: string; maxAge: number; created: boolean; pending?: boolean } {
    const row = this.db.prepare('DELETE FROM cp_links WHERE hash = ? AND purpose = ? RETURNING email, accepted_terms, language, expires_at').get(hash(String(token)), purpose);
    if (!row || Number(row.expires_at) < this.clock()) throw new UserError(msg('That link has expired or was already used. Ask for a new one.'), 410);
    const email = String(row.email);
    const session = randomBytes(32).toString('base64url');
    if (purpose === 'admin') {
      if (!this.config.operators.includes(email)) throw new UserError(msg('That link has expired or was already used. Ask for a new one.'), 410);
      this.db.prepare("INSERT INTO cp_sessions (hash, kind, admin_email, created_at, expires_at) VALUES (?, 'admin', ?, ?, ?)")
        .run(hash(session), email, this.clock(), this.clock() + ADMIN_SESSION_MS);
      audit(this.db, email, 'admin.sign-in', null);
      return { session, maxAge: ADMIN_SESSION_MS / 1000, created: false };
    }
    let account = this.db.prepare('SELECT id, approval FROM cp_accounts WHERE email = ?').get(email);
    let created = false;
    if (account && account.approval === 'pending') return { session: '', maxAge: 0, created: false, pending: true };
    if (account && account.approval !== 'approved') throw new UserError(msg('That link has expired or was already used. Ask for a new one.'), 410);
    if (!account) {
      if (this.config.signup === 'approval') {
        // Nothing is made for them yet: no workspace, no session, no process. The operators are asked.
        const id = Number(this.db.prepare("INSERT INTO cp_accounts (email, created_at, terms_at, language, approval) VALUES (?, ?, ?, ?, 'pending') RETURNING id")
          .get(email, this.clock(), this.clock(), String(row.language))!.id);
        audit(this.db, email, 'account.request', null, `account ${id}`);
        void this.#announceRequest(id, email, String(row.language)).catch((error: Error) => console.error(`CONTROL PLANE: approval notice failed: ${error.message}`));
        return { session: '', maxAge: 0, created: false, pending: true };
      }
      if (this.config.signup !== 'open') throw new UserError(msg('Sign-up is closed right now.'), 403);
      const id = Number(this.db.prepare('INSERT INTO cp_accounts (email, created_at, terms_at, language) VALUES (?, ?, ?, ?) RETURNING id')
        .get(email, this.clock(), this.clock(), String(row.language))!.id);
      account = { id };
      created = true;
      this.createWorkspace(id, 'My business', 'signup');
    }
    this.db.prepare('DELETE FROM cp_sessions WHERE expires_at < ?').run(this.clock());
    this.db.prepare("INSERT INTO cp_sessions (hash, account_id, kind, created_at, expires_at) VALUES (?, ?, 'customer', ?, ?)")
      .run(hash(session), Number(account.id), this.clock(), this.clock() + SESSION_MS);
    return { session, maxAge: SESSION_MS / 1000, created };
  }

  // ---- Who is this request? ------------------------------------------------------------------

  /** The account and its one live workspace for a browser session, or null. This is the ONLY way a customer request names a workspace. */
  tenantOfSession(token: string | undefined): Tenant | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT account_id FROM cp_sessions WHERE hash = ? AND kind = 'customer' AND expires_at > ?").get(hash(token), this.clock());
    return row ? this.#tenant(Number(row.account_id)) : null;
  }

  tenantOfToken(token: string): Tenant | null {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const row = this.db.prepare('SELECT t.hash, w.account_id FROM cp_tokens t JOIN cp_workspaces w ON w.id = t.workspace_id WHERE t.hash = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)').get(hash(token), this.clock());
    if (!row) return null;
    this.db.prepare('UPDATE cp_tokens SET last_used_at = ? WHERE hash = ?').run(this.clock(), String(row.hash));
    return this.#tenant(Number(row.account_id));
  }

  #tenant(accountId: number): Tenant | null {
    const account = this.db.prepare("SELECT id, email, created_at, language FROM cp_accounts WHERE id = ? AND approval = 'approved'").get(accountId);
    const ws = this.db.prepare("SELECT * FROM cp_workspaces WHERE account_id = ? AND status != 'deleted' ORDER BY id LIMIT 1").get(accountId);
    if (!account || !ws) return null;
    return { account: { id: Number(account.id), email: String(account.email), createdAt: Number(account.created_at), language: String(account.language) }, workspace: workspaceOf(ws) };
  }

  /** A workspace by the hostname it is served on. Such a hostname is public: it never carries a customer's session. */
  workspaceOfHost(hostname: string): Workspace | null {
    const row = this.db.prepare("SELECT w.* FROM cp_hosts h JOIN cp_workspaces w ON w.id = h.workspace_id WHERE h.hostname = ? AND w.status != 'deleted'").get(hostname.toLowerCase());
    return row ? workspaceOf(row) : null;
  }

  /** A workspace by id, for the one public path that names it (a network fetching a picture). Deleted ones answer nothing. */
  workspaceForMedia(id: number): Workspace | null {
    const row = this.db.prepare("SELECT * FROM cp_workspaces WHERE id = ? AND status != 'deleted'").get(id);
    return row ? workspaceOf(row) : null;
  }

  publicOriginOf(id: number): string | null {
    const row = this.db.prepare('SELECT hostname FROM cp_hosts WHERE workspace_id = ? ORDER BY hostname LIMIT 1').get(id);
    return row ? `https://${String(row.hostname)}` : null;
  }

  textingOf(id: number): boolean {
    return Number(this.db.prepare('SELECT texting_off FROM cp_workspaces WHERE id = ?').get(id)?.texting_off ?? 0) !== 1;
  }

  /** An operator who opened the emailed link. That alone opens only the passkey step. */
  operatorSession(token: string | undefined): OperatorSession | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT admin_email, passkey_at FROM cp_sessions WHERE hash = ? AND kind = 'admin' AND expires_at > ?").get(hash(token), this.clock());
    return row && this.config.operators.includes(String(row.admin_email)) ? { id: hash(token), email: String(row.admin_email), done: row.passkey_at !== null } : null;
  }
  /** An operator who has also used their passkey. */
  adminOfSession(token: string | undefined): string | null {
    const s = this.operatorSession(token);
    return s?.done ? s.email : null;
  }
  passkeyDone(s: OperatorSession, added: boolean): void {
    this.db.prepare('UPDATE cp_sessions SET passkey_at = coalesce(passkey_at, ?) WHERE hash = ?').run(this.clock(), s.id);
    audit(this.db, s.email, added ? 'admin.passkey.add' : 'admin.passkey', null);
    if (added) this.showOperatorCode();
  }
  /** While an operator has no passkey, or when the operator asks for it at start: prints the code that adds one. */
  showOperatorCode(always = false): void {
    if (always || this.config.operators.some((email) => !this.passkeys.has(email))) console.log(`Operator setup code: ${this.passkeys.newCode()}`);
  }

  endSession(token: string): void {
    this.db.prepare('DELETE FROM cp_sessions WHERE hash = ?').run(hash(token));
  }

  // ---- Tokens for the phone and desktop apps --------------------------------------------------

  /**
   * `can` is what the token may do. `all`: a device of its owner's, which can do what they can and is locked out when their screens are.
   * `read edit` or `read edit send`: for work that runs by itself, held to those permissions, and able to work behind locked screens. That
   * reaches past the passphrase, so it takes the passphrase to make one. `days` is how long it works; nothing means no end.
   */
  async createToken(t: Tenant, name: unknown, can: unknown = 'all', passphrase: unknown = '', days: unknown = ''): Promise<string> {
    const label = String(name ?? '').trim().slice(0, 60);
    if (!label) throw new UserError(msg('Give the token a name.'));
    const scopes = this.#scopesOf(can);
    const ends = this.#endOf(days);
    if (scopes) await this.#vault(t, 'check', { passphrase });
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    this.db.prepare('INSERT INTO cp_tokens (hash, workspace_id, name, created_at, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(hash(token), t.workspace.id, label, this.clock(), scopes, ends);
    audit(this.db, t.account.email, 'token.create', t.workspace.id, scopes ? `${label}: ${scopes}` : label);
    return token;
  }
  #scopesOf(can: unknown): string | null {
    const wanted = String(can ?? 'all');
    if (wanted === 'all') return null;
    if (!TOKEN_CAN.includes(wanted)) throw new UserError(msg('Choose what the token may do.'));
    return wanted;
  }
  #endOf(days: unknown): number | null {
    if (days === undefined || days === null || days === '') return null;
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new UserError(msg('A token can last 1 to 365 days.'));
    return this.clock() + n * 24 * 3600_000;
  }
  /** Changes what a token may do, and until when if `days` says so, without changing the token itself, so whatever holds it carries on. */
  async changeToken(t: Tenant, rowid: number, can: unknown, passphrase: unknown, days: unknown = 'keep'): Promise<void> {
    const scopes = this.#scopesOf(can);
    const keep = days === 'keep' ? 1 : 0;
    const ends = keep ? null : this.#endOf(days);
    if (scopes) await this.#vault(t, 'check', { passphrase });
    const done = this.db.prepare('UPDATE cp_tokens SET scopes = ?, expires_at = iif(?, expires_at, ?) WHERE rowid = ? AND workspace_id = ? AND revoked_at IS NULL RETURNING name').get(scopes, keep, ends, rowid, t.workspace.id);
    if (!done) throw new UserError(msg('No such token.'), 404);
    audit(this.db, t.account.email, 'token.change', t.workspace.id, `${String(done.name)}: ${scopes ?? 'all'}`);
  }
  /** The permissions a token is held to. Null: a device of its owner's, or not a token of ours. */
  scopesOfToken(token: string): string | null {
    const row = this.db.prepare('SELECT scopes FROM cp_tokens WHERE hash = ? AND revoked_at IS NULL').get(hash(token));
    return typeof row?.scopes === 'string' ? row.scopes : null;
  }
  listTokens(t: Tenant): Array<{ id: number; name: string; createdAt: number; lastUsedAt: number | null; expiresAt: number | null; scopes: string | null }> {
    return this.db.prepare('SELECT rowid AS id, scopes, name, created_at AS createdAt, last_used_at AS lastUsedAt, expires_at AS expiresAt FROM cp_tokens WHERE workspace_id = ? AND revoked_at IS NULL ORDER BY created_at').all(t.workspace.id) as never;
  }
  revokeToken(t: Tenant, rowid: number): void {
    // Scoped by the tenant's workspace: another tenant's token id does nothing.
    this.db.prepare('UPDATE cp_tokens SET revoked_at = ? WHERE rowid = ? AND workspace_id = ? AND revoked_at IS NULL').run(this.clock(), rowid, t.workspace.id);
    audit(this.db, t.account.email, 'token.revoke', t.workspace.id);
  }

  // ---- Keeps working while locked ------------------------------------------------------------

  /** One call from the owner's account page to their own workspace's vault. Its answer is a status and, when refused, the reason. */
  async #vault(t: Tenant, what: 'check' | 'keep-open' | 'stop-keeping-open', body: Record<string, unknown>): Promise<void> {
    const w = await this.pool.ensure(t.workspace.id, t.workspace.name);
    const answer = await this.pool.call(w, 'k', 'POST', `/_sf/vault/${what}`, { headers: new Headers({ 'content-type': 'application/json' }), body: JSON.stringify(body) });
    if (answer.ok) return void (await answer.body?.cancel());
    const said = (await answer.json().catch(() => ({}))) as { error?: string };
    throw new UserError(said.error ?? msg('The service could not reach your workspace. Try again in a moment.'), answer.status);
  }

  /** Whether this owner may choose it at all: see `keepOpen` in config.ts. */
  mayKeepOpen(t: Tenant): boolean {
    return this.config.keepOpen.includes(t.account.email);
  }
  /** The same, for a workspace: whether the owner's access tokens may hand in release campaigns while it is locked (sendline.ts). */
  hasTokenLine(id: number): boolean {
    if (!this.config.sendKey || !this.config.workerKey) return false;
    const email = this.db.prepare('SELECT a.email FROM cp_workspaces w JOIN cp_accounts a ON a.id = w.account_id WHERE w.id = ?').get(id)?.email;
    return typeof email === 'string' && this.config.keepOpen.includes(email);
  }
  /** Whether a workspace is an operator's own. */
  isOperators(id: number): boolean {
    const email = this.db.prepare('SELECT a.email FROM cp_workspaces w JOIN cp_accounts a ON a.id = w.account_id WHERE w.id = ?').get(id)?.email;
    return typeof email === 'string' && this.config.operators.includes(email);
  }
  /** Hands one call to the send worker's line for this tenant's workspace. Nothing here can read what is in it. */
  askLine(t: Tenant, scopes: string | null, call: { method: string; path: string; name: string; json: unknown }, upload: NodeJS.ReadableStream | null): Promise<LineAnswer> {
    if (!this.hasTokenLine(t.workspace.id)) throw new UserError(msg('That is not available for this account.'), 403);
    if (call.method !== 'GET') audit(this.db, t.account.email, 'line.call', t.workspace.id, `${call.method} ${call.path}`);
    return askLine({ home: this.queueOf(t.workspace.id).dir, ws: t.workspace.id, sendKey: this.config.sendKey!, workerKey: this.config.workerKey! },
      { ...call, actor: 'token', scopes: scopes === null ? ['read', 'edit', 'send'] : scopes.split(' ') }, upload);
  }

  // ---- Accounts for the token line, connected by their owner while the workspace stays locked ------------------------------------------

  /** Sign-ins at a network that were started here and have not come back yet, by the fingerprint of their state. */
  readonly #logins = new Map<string, { ws: number; network: LineNetwork; at: number }>();
  /** What went wrong with the last one, for the page the person comes back to. */
  readonly #loginSaid = new Map<number, string>();

  /** A call to the line that only its owner, signed in with a browser, can make. An access token never carries this permission. */
  async #line<T>(t: Tenant, method: 'GET' | 'POST', path: string, json: unknown = null): Promise<T> {
    if (!this.hasTokenLine(t.workspace.id)) throw new UserError(msg('That is not available for this account.'), 403);
    if (t.workspace.status !== 'active') throw new UserError(msg('This workspace is paused. Nothing has been deleted. Contact the operator.'), 503);
    const answer = await askLine({ home: this.queueOf(t.workspace.id).dir, ws: t.workspace.id, sendKey: this.config.sendKey!, workerKey: this.config.workerKey! },
      { method, path: `/api/social/connect${path}`, name: '', json, actor: t.account.email, scopes: ['connect'] });
    if (answer.status !== 200) throw new UserError((answer.body as { error?: string } | null)?.error ?? msg('The service could not reach your workspace. Try again in a moment.'), answer.status);
    return answer.body as T;
  }
  async lineAccounts(t: Tenant): Promise<{ accounts: Array<{ name: string; platform: string; canPublish: boolean; added: boolean }>; problem: string }> {
    return { ...(await this.#line<{ accounts: Array<{ name: string; platform: string; canPublish: boolean; added: boolean }> }>(t, 'GET', '')), problem: this.#loginSaid.get(t.workspace.id) ?? '' };
  }
  /** Where to send the owner to say yes at the network. */
  async startLineLogin(t: Tenant, network: LineNetwork): Promise<string> {
    const { url } = await this.#line<{ url: string }>(t, 'POST', '/start', { network });
    this.#loginSaid.delete(t.workspace.id);
    for (const [key, login] of this.#logins) if (this.clock() - login.at > LINK_MS) this.#logins.delete(key);
    this.#logins.set(hash(new URL(url).searchParams.get('state') ?? ''), { ws: t.workspace.id, network, at: this.clock() });
    return url;
  }
  /** Whether a person coming back from a network started from the line's page. Everyone else is on the way to their own workspace. */
  isLineLogin(t: Tenant, network: string, state: string): boolean {
    const login = this.#logins.get(hash(state));
    return login !== undefined && login.ws === t.workspace.id && login.network === network;
  }
  /** Takes the answer in, once. What went wrong is kept for the page they land on. */
  async finishLineLogin(t: Tenant, network: LineNetwork, code: string, state: string): Promise<void> {
    this.#logins.delete(hash(state));
    try {
      if (!code) throw new UserError(network === 'instagram' ? msg('Instagram did not give permission, so nothing was connected.') : msg('Facebook did not give permission, so nothing was connected.'));
      await this.#line(t, 'POST', '/finish', { network, code, state });
      audit(this.db, t.account.email, 'line.connect', t.workspace.id, network);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      this.#loginSaid.set(t.workspace.id, error.message);
    }
  }
  async forgetLineAccounts(t: Tenant): Promise<void> {
    await this.#line(t, 'POST', '/forget', {});
    audit(this.db, t.account.email, 'line.disconnect', t.workspace.id);
  }
  serviceKeyOf(id: number): string | null {
    const key = this.db.prepare("SELECT service_key FROM cp_workspaces WHERE id = ? AND status = 'active'").get(id)?.service_key;
    return typeof key === 'string' ? key : null;
  }

  /**
   * The owner lets the service open their workspace so its work goes on while they are away. A new random key is made, their passphrase
   * adds it to their vault, and it is kept here, in the control plane's encrypted database, away from the workspace's own folder. The
   * passphrase is used for that and not kept.
   */
  async keepOpen(t: Tenant, passphrase: unknown): Promise<void> {
    if (!this.mayKeepOpen(t)) throw new UserError(msg('That is not available for this account.'), 403);
    if (t.workspace.status !== 'active') throw new UserError(msg('This workspace is paused. Nothing has been deleted. Contact the operator.'), 409);
    const key = randomBytes(32).toString('base64');
    await this.#vault(t, 'keep-open', { passphrase, key });
    this.db.prepare('UPDATE cp_workspaces SET service_key = ? WHERE id = ?').run(key, t.workspace.id);
    audit(this.db, t.account.email, 'workspace.keep-open', t.workspace.id);
  }
  /** Taken back: the key is destroyed first, so nothing here opens the workspace again whatever happens next. */
  async stopKeepingOpen(t: Tenant): Promise<void> {
    this.db.prepare('UPDATE cp_workspaces SET service_key = NULL WHERE id = ?').run(t.workspace.id);
    audit(this.db, t.account.email, 'workspace.stop-keeping-open', t.workspace.id);
    await this.#vault(t, 'stop-keeping-open', {});
  }
  /** Starts every workspace that is meant to keep working and is not running: at start, and after one has stopped for any reason. */
  async runKept(): Promise<void> {
    const kept = this.db.prepare("SELECT id, name FROM cp_workspaces WHERE status = 'active' AND service_key IS NOT NULL ORDER BY id").all();
    for (const w of kept) {
      const id = Number(w.id);
      if (this.pool.isRunning(id) || !this.meter.planOf(id)) continue;
      await this.pool.ensure(id, String(w.name)).catch((error: Error) => console.error(`CONTROL PLANE: workspace ${id} did not start: ${error.message}`));
    }
  }

  // ---- Workspace lifecycle -------------------------------------------------------------------

  createWorkspace(accountId: number, name: string, actor: string): Workspace {
    const row = this.db.prepare('INSERT INTO cp_workspaces (account_id, name, created_at) VALUES (?, ?, ?) RETURNING *').get(accountId, name.slice(0, 80), this.clock())!;
    const ws = workspaceOf(row);
    audit(this.db, actor, 'workspace.create', ws.id);
    if (this.config.defaultPlan) this.comp(ws.id, this.config.defaultPlan, 'default plan until billing exists', 'system');
    return ws;
  }

  /** A manual plan with no payment behind it: the owner's own workspace, a gift, or the launch default. Always recorded. */
  comp(id: number, plan: string, reason: string, actor: string): void {
    this.#must(id);
    this.meter.comp(id, plan, reason);
    audit(this.db, actor, 'plan.comp', id, `${plan}: ${reason}`);
  }

  /**
   * Takes a complimentary plan away: the workspace goes back to the trial (the same trial a new workspace gets), with a reason, audited.
   * Never touches a paid assignment, never deletes data, never pauses the workspace, and is refused for an account with a paid licence.
   * A workspace with no complimentary plan is a no-op (it returns false).
   */
  uncomp(id: number, reason: string, actor: string): boolean {
    const ws = this.#must(id);
    if (!reason.trim()) throw new UserError(msg('Give a reason.'));
    const lic = this.#licRow(ws.accountId);
    if (['stripe', 'apple', 'play'].includes(String(lic?.lic_source ?? '')) && ['active', 'grace'].includes(String(lic?.lic_status ?? ''))) {
      throw new UserError(msg('This account has a paid plan. Cancel or refund it with the payment provider instead.'), 409);
    }
    if (!this.meter.isComp(id) || this.meter.planOf(id)?.key === 'trial') return false;
    const was = this.meter.uncomp(id);
    this.meter.comp(id, 'trial', `complimentary plan removed: ${reason}`);
    audit(this.db, actor, 'plan.uncomp', id, `${was} -> trial: ${reason}`);
    return true;
  }

  #must(id: number): Workspace {
    const row = this.db.prepare('SELECT * FROM cp_workspaces WHERE id = ?').get(id);
    if (!row) throw new UserError(msg('No such workspace.'), 404);
    return workspaceOf(row);
  }

  async suspend(id: number, actor: string, reason: string): Promise<void> {
    const ws = this.#must(id);
    if (ws.status === 'deleted') throw new UserError(msg('That workspace was deleted.'), 409);
    this.db.prepare("UPDATE cp_workspaces SET status = 'suspended' WHERE id = ?").run(id);
    this.db.prepare('UPDATE cp_tokens SET revoked_at = coalesce(revoked_at, ?) WHERE workspace_id = ?').run(this.clock(), id);
    // A pause by anyone but licensing is not licensing's to lift: a renewed licence must not resume it.
    if (actor !== 'licensing') this.db.prepare('UPDATE cp_accounts SET lic_paused = 0 WHERE id = ?').run(ws.accountId);
    audit(this.db, actor, 'workspace.suspend', id, reason);
    // Stopping the process ends everything it was doing. Nothing in it is read.
    await this.pool.stop(id);
  }

  /** Texting is off for every workspace. Only the operator can switch it on for one, with a reason, and it is audited. Restarts the process. */
  async setTexting(id: number, enabled: boolean, reason: string, actor: string): Promise<void> {
    this.#must(id);
    if (!reason.trim()) throw new UserError(msg('Give a reason.'));
    this.db.prepare('UPDATE cp_workspaces SET texting_off = ? WHERE id = ?').run(enabled ? 0 : 1, id);
    audit(this.db, actor, enabled ? 'texting.enable' : 'texting.disable', id, reason);
    await this.pool.stop(id);
  }

  resume(id: number, actor: string): void {
    const ws = this.#must(id);
    if (ws.status !== 'suspended') throw new UserError(msg('That workspace is not suspended.'), 409);
    this.db.prepare("UPDATE cp_workspaces SET status = 'active' WHERE id = ?").run(id);
    audit(this.db, actor, 'workspace.resume', id);
  }

  /** Deleting shreds the keys first (so no copy of the data can be opened again), then removes the files. */
  async destroy(id: number, actor: string): Promise<void> {
    const ws = this.#must(id);
    if (ws.status === 'deleted') return;
    this.db.prepare("UPDATE cp_workspaces SET status = 'deleted', next_due = NULL, service_key = NULL WHERE id = ?").run(id);
    this.db.prepare('DELETE FROM cp_tokens WHERE workspace_id = ?').run(id);
    this.db.prepare('DELETE FROM cp_hosts WHERE workspace_id = ?').run(id);
    await this.pool.stop(id);
    this.store.destroy(id);
    // Its send queue goes with it: a deleted workspace leaves no envelope to be sent later.
    this.queueOf(id).destroy();
    // The customer's sign-in is not needed once nothing is left to sign in to.
    const left = this.db.prepare("SELECT 1 FROM cp_workspaces WHERE account_id = ? AND status != 'deleted'").get(ws.accountId);
    let forgotten: string | null = null;
    if (!left) {
      forgotten = String(this.db.prepare('SELECT email FROM cp_accounts WHERE id = ?').get(ws.accountId)?.email ?? '');
      await this.#forgetLicence(ws.accountId, id);
      this.db.prepare('DELETE FROM cp_sessions WHERE account_id = ?').run(ws.accountId);
      this.db.prepare('UPDATE cp_accounts SET email = ? WHERE id = ?').run(`deleted-${id}-${randomBytes(6).toString('hex')}@invalid`, ws.accountId);
    }
    audit(this.db, actor, 'workspace.delete', id, 'keys shredded');
    // Nothing that names the customer outlives their workspace: the operator's log keeps what was done, to which workspace number, but not their address.
    if (forgotten) this.db.prepare('UPDATE cp_audit SET actor = ? WHERE actor = ?').run(`customer-${id}`, forgotten);
  }

  /** Gives a workspace a public hostname for its sign-up pages and links. Its process restarts so it learns the new address. */
  async addHost(id: number, hostname: string, actor: string): Promise<void> {
    const host = hostname.trim().toLowerCase();
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) throw new UserError(msg('That is not a valid host name.'));
    if (new URL(this.config.origin).hostname === host) throw new UserError(msg('That host name is the service itself.'));
    this.#must(id);
    this.db.prepare('INSERT INTO cp_hosts (hostname, workspace_id) VALUES (?, ?)').run(host, id);
    audit(this.db, actor, 'host.add', id, host);
    await this.pool.stop(id);
  }

  // ---- Approval: ask first, nothing works until an operator says yes --------------------------------------------------------

  /** Mails the requester "received" and the operators a notice with a private link. Never throws into the request. */
  async #announceRequest(accountId: number, email: string, language: string): Promise<void> {
    const t = translator(language);
    await this.mailer.send({
      to: email, subject: t(msg('We received your Shoutfetti request')),
      text: `${t(msg('Thanks for asking for a Shoutfetti account. Each request is approved by hand while we test the service, and nothing is available until yours is. We will email you here when it is approved, and we cannot say how long that will take.'))}`,
    }).catch((error: Error) => console.error(`CONTROL PLANE: confirmation failed: ${error.message}`));
    const en = translator('en');
    if (!this.#noticeAll('all')) {
      // A burst: one mail an hour says the list is longer, instead of one mail each.
      if (this.#digest('all')) for (const to of this.config.operators) await this.mailer.send({ to, subject: en(msg('Several requests to join Shoutfetti are waiting')), text: `${en(msg('Several new requests are waiting for your approval. Open the operator page to see them.'))}\n\n${this.config.origin}/cp/admin` }).catch(() => undefined);
      return;
    }
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM cp_decisions WHERE expires_at < ?').run(this.clock());
    this.db.prepare('INSERT INTO cp_decisions (hash, account_id, expires_at) VALUES (?, ?, ?)').run(hash(token), accountId, this.clock() + DECISION_MS);
    for (const to of this.config.operators) {
      await this.mailer.send({
        to, subject: en(msg('Shoutfetti: a new account is waiting for approval')),
        text: `${en(msg('{email} asked for a Shoutfetti account.')).replace('{email}', email)}\n\n${en(msg('Open this private link to approve or decline. Nothing happens until you press a button on the page. It works once and expires in 7 days.'))}\n\n${this.config.origin}/cp/admin/review#${token}`,
      }).catch((error: Error) => console.error(`CONTROL PLANE: operator notice failed: ${error.message}`));
    }
  }

  /** Who a decision link is for, without using it up. */
  reviewPeek(token: string): { email: string; state: string } {
    const row = this.db.prepare('SELECT a.email, a.approval FROM cp_decisions d JOIN cp_accounts a ON a.id = d.account_id WHERE d.hash = ? AND d.expires_at > ?').get(hash(String(token)), this.clock());
    if (!row) throw new UserError(msg('That link has expired or was already used.'), 410);
    return { email: String(row.email), state: String(row.approval) };
  }

  /** The decision link: one use, either answer. A request already decided by someone else is left alone. */
  async reviewDecide(token: string, decision: unknown, ip: string): Promise<{ email: string; result: 'approved' | 'declined' | 'already' }> {
    if (!this.#decide(ip)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    if (decision !== 'approve' && decision !== 'reject') throw new UserError(msg('Choose approve or decline.'));
    const row = this.db.prepare('DELETE FROM cp_decisions WHERE hash = ? AND expires_at > ? RETURNING account_id').get(hash(String(token)), this.clock());
    if (!row) throw new UserError(msg('That link has expired or was already used.'), 410);
    const id = Number(row.account_id);
    const account = this.db.prepare('SELECT email, approval FROM cp_accounts WHERE id = ?').get(id);
    if (!account) throw new UserError(msg('That link has expired or was already used.'), 410);
    if (account.approval !== 'pending') return { email: String(account.email), result: 'already' };
    if (decision === 'approve') { await this.approve(id, 'review-link'); return { email: String(account.email), result: 'approved' }; }
    this.reject(id, 'declined from the review link', 'review-link');
    return { email: String(account.email), result: 'declined' };
  }

  /** Lets an account in: a workspace if it has none (with the default plan), suspended ones back on, and the sign-in link by email (good for 48 hours, once). */
  async approve(accountId: number, actor: string): Promise<void> {
    const account = this.db.prepare('SELECT email, language, approval FROM cp_accounts WHERE id = ?').get(accountId);
    if (!account) throw new UserError(msg('No such account.'), 404);
    if (account.approval === 'approved') throw new UserError(msg('That account is already approved.'), 409);
    this.db.prepare("UPDATE cp_accounts SET approval = 'approved' WHERE id = ?").run(accountId);
    this.db.prepare('DELETE FROM cp_decisions WHERE account_id = ?').run(accountId);
    const mine = this.db.prepare("SELECT id, status FROM cp_workspaces WHERE account_id = ? AND status != 'deleted'").all(accountId);
    if (mine.length === 0) this.createWorkspace(accountId, 'My business', 'approval');
    // A workspace a lapsed licence paused stays paused; one an earlier revoke paused comes back.
    const licPaused = Number(this.db.prepare('SELECT lic_paused FROM cp_accounts WHERE id = ?').get(accountId)?.lic_paused ?? 0) === 1;
    for (const w of mine) if (w.status === 'suspended' && !licPaused) this.resume(Number(w.id), actor);
    audit(this.db, actor, 'account.approve', null, `account ${accountId}`);
    const language = String(account.language);
    const t = translator(language);
    const email = String(account.email);
    const token = this.#mintLink(email, language, 'customer', DECISION_LINK_MS);
    await this.mailer.send({
      to: email, subject: t(msg('Your Shoutfetti account is approved')),
      text: `${t(msg('Your Shoutfetti account is approved.'))} ${t(msg('Open this link to sign in. It works once and expires in 48 hours.'))}\n\n${this.config.origin}/cp/enter#${token}\n\n${t(msg('After that, sign in any time at'))} ${this.config.origin}/signin\n\n${t(OPTIONAL_NOTE)}`,
    }).catch((error: Error) => console.error(`CONTROL PLANE: approval mail failed: ${error.message}`));
  }

  /** Declines a request. Silent: the requester is not told, and the address cannot ask again. */
  reject(accountId: number, reason: string, actor: string): void {
    if (!reason.trim()) throw new UserError(msg('Give a reason.'));
    const account = this.db.prepare('SELECT approval FROM cp_accounts WHERE id = ?').get(accountId);
    if (!account) throw new UserError(msg('No such account.'), 404);
    if (account.approval === 'approved') throw new UserError(msg('That account is approved. Revoke it instead.'), 409);
    this.db.prepare("UPDATE cp_accounts SET approval = 'rejected' WHERE id = ?").run(accountId);
    this.db.prepare('DELETE FROM cp_decisions WHERE account_id = ?').run(accountId);
    audit(this.db, actor, 'account.reject', null, `account ${accountId}: ${reason.slice(0, 200)}`);
  }

  /** Takes an approved account's access away: workspaces suspended, sign-ins ended. Nothing is deleted; approving again brings it back. */
  async revoke(accountId: number, reason: string, actor: string): Promise<void> {
    if (!reason.trim()) throw new UserError(msg('Give a reason.'));
    const account = this.db.prepare('SELECT approval FROM cp_accounts WHERE id = ?').get(accountId);
    if (!account) throw new UserError(msg('No such account.'), 404);
    if (account.approval !== 'approved') throw new UserError(msg('That account is not approved.'), 409);
    this.db.prepare("UPDATE cp_accounts SET approval = 'revoked' WHERE id = ?").run(accountId);
    this.db.prepare("DELETE FROM cp_sessions WHERE account_id = ? AND kind = 'customer'").run(accountId);
    for (const w of this.db.prepare("SELECT id, status FROM cp_workspaces WHERE account_id = ? AND status = 'active'").all(accountId)) await this.suspend(Number(w.id), actor, `access revoked: ${reason.slice(0, 120)}`);
    audit(this.db, actor, 'account.revoke', null, `account ${accountId}: ${reason.slice(0, 200)}`);
  }

  /** Everyone not approved (waiting, declined, revoked): address, state, when. */
  requests() {
    return this.db.prepare("SELECT id, email, approval, created_at AS createdAt, language FROM cp_accounts WHERE approval != 'approved' ORDER BY id DESC LIMIT 500").all();
  }

  // ---- Operator view: metadata only ----------------------------------------------------------

  /** One row per workspace: who, status, plan, usage, running or not. Nothing a customer made. */
  /** Erases the customer at the licensing service when nothing of theirs is left. A failure is recorded; the workspace is gone either way. */
  async #forgetLicence(accountId: number, workspaceId: number): Promise<void> {
    const row = this.db.prepare('SELECT lic_id FROM cp_accounts WHERE id = ?').get(accountId);
    if (!this.licensing || !row?.lic_id) return;
    try {
      await this.licensing.remove(String(row.lic_id));
      audit(this.db, 'licensing', 'licence.erased', workspaceId);
    } catch (error) {
      audit(this.db, 'licensing', 'licence.erase-failed', workspaceId, (error as Error).message);
    }
  }

  /**
   * Asks the licensing service whether each customer's access still stands. Paused, never deleted: a lapsed (expired, refunded, revoked)
   * customer who HAD paid is suspended, and resumed when they are active again. A customer who never had a licence (a trial) is never
   * touched, and an unreachable service changes nothing.
   */
  async syncLicences(onlyAccount?: number): Promise<{ checked: number; paused: number; resumed: number }> {
    const out = { checked: 0, paused: 0, resumed: 0 };
    if (!this.licensing) return out;
    for (const a of this.db.prepare("SELECT DISTINCT a.id, a.lic_id, a.lic_status, a.lic_paused FROM cp_accounts a JOIN cp_workspaces w ON w.account_id = a.id WHERE w.status != 'deleted' AND a.approval = 'approved'").all().filter((x) => onlyAccount === undefined || Number(x.id) === onlyAccount)) {
      try {
        let licId = a.lic_id ? String(a.lic_id) : await this.licensing.ensureAccount(`cp:${a.id}`);
        let e: Entitlement;
        try { e = await this.licensing.entitlement(licId); } catch (error) {
          if (!a.lic_id || !isUnknownAccount(error)) throw error;
          // The service no longer knows the stored id (it was switched to another licensing service): start again from nothing.
          licId = await this.#rebind(Number(a.id));
          a.lic_status = 'none'; a.lic_paused = 0;
          e = await this.licensing.entitlement(licId);
        }
        out.checked++;
        this.db.prepare('UPDATE cp_accounts SET lic_id = ?, lic_status = ?, lic_checked_at = ?, lic_plan = ?, lic_source = ?, lic_period_end = ?, lic_period = ?, lic_cancelling = ?, lic_manage_url = ? WHERE id = ?')
          .run(licId, e.status, this.clock(), e.plan, e.source, e.periodEnd, e.period, e.cancelling ? 1 : 0, e.manageUrl, a.id);
        // What they pay for is what they get: an active or grace entitlement for a plan we sell puts the workspace on it (a paid assignment wins over a comp).
        const sold = DEFAULT_PLANS.find((p) => p.key === (e.tier ?? e.plan) && p.priceCents !== null);
        if (sold && (e.status === 'active' || e.status === 'grace')) {
          for (const w of this.db.prepare("SELECT id FROM cp_workspaces WHERE account_id = ? AND status != 'deleted'").all(a.id)) {
            try { this.meter.assign(Number(w.id), sold.key); } catch (error) { console.error(`CONTROL PLANE: could not assign ${sold.key}: ${(error as Error).message}`); }
          }
        }
        const lapsed = e.status === 'expired' || e.status === 'refunded' || e.status === 'revoked';
        const everPaid = ['active', 'grace', 'expired', 'refunded', 'revoked'].includes(String(a.lic_status ?? ''));
        for (const w of this.db.prepare("SELECT id, status FROM cp_workspaces WHERE account_id = ? AND status != 'deleted'").all(a.id)) {
          if (lapsed && everPaid && w.status === 'active') { await this.suspend(Number(w.id), 'licensing', `licence ${e.status}`); this.db.prepare('UPDATE cp_accounts SET lic_paused = 1 WHERE id = ?').run(a.id); out.paused++; }
          else if ((e.status === 'active' || e.status === 'grace') && w.status === 'suspended' && Number(a.lic_paused) === 1) { this.resume(Number(w.id), 'licensing'); this.db.prepare('UPDATE cp_accounts SET lic_paused = 0 WHERE id = ?').run(a.id); out.resumed++; }
        }
      } catch { /* unreachable or refused: keep the last known status */ }
    }
    return out;
  }

  /** A workspace's send queue folder. The control plane can count what is in it and delete it; it holds no key that opens an envelope. */
  queueOf(id: number): SendQueue {
    return new SendQueue(join(this.config.root, 'sendqueue', String(id)));
  }

  /** A picture the send worker published for a network to fetch, from either of a workspace's queues. */
  queuedPicture(id: number, name: string): { data: Buffer; type: string } | null {
    for (const queue of queuesOf(this.queueOf(id))) {
      const found = queue.readPublic(name);
      if (found) return found;
    }
    return null;
  }

  // ---- Plan and billing ------------------------------------------------------------------------------------------------------

  #licRow(accountId: number) {
    return this.db.prepare('SELECT lic_id, lic_status, lic_plan, lic_source, lic_period_end, lic_period, lic_cancelling, lic_manage_url FROM cp_accounts WHERE id = ?').get(accountId);
  }

  /** What the Plan and billing screen shows: the plan, its state and dates, usage against the plan's limits. Counts and plan names only. */
  planView(t: Tenant) {
    const row = this.#licRow(t.account.id);
    const plan = this.meter.planOf(t.workspace.id);
    const key = plan?.key ?? 'trial';
    const source = row?.lic_source ? String(row.lic_source) : null;
    const status = String(row?.lic_status ?? 'none');
    const store = source === 'apple' ? 'App Store' : source === 'play' ? 'Google Play' : null;
    let state: PlanState = key === 'trial' ? 'trial' : 'active';
    if (store) state = 'store';
    else if (status === 'grace') state = 'grace';
    else if (status === 'refunded') state = 'refunded';
    else if (status === 'expired' || status === 'revoked') state = 'expired';
    const quota = plan?.quota ?? {};
    const usage: Array<{ label: string; unit: 'bytes' | 'posts'; used: number; limit: number | null }> = [
      { label: 'Storage', unit: 'bytes', used: this.meter.used(t.workspace.id, 'storageBytes'), limit: quota.storageBytes ?? null },
    ];
    for (const metric of Object.keys(quota).filter((m) => m.startsWith('pooledPosts:')).sort()) {
      const network = metric.slice('pooledPosts:'.length);
      usage.push({ label: `${network}:posts`, unit: 'posts', used: this.meter.used(t.workspace.id, metric as `pooledPosts:${string}`), limit: quota[metric as keyof typeof quota] ?? null });
    }
    const paying = source === 'stripe' && (status === 'active' || status === 'grace');
    return {
      key, state,
      endsAt: periodEndMs(row?.lic_period_end),
      period: (row?.lic_period as Period | null) ?? null,
      cancelling: Number(row?.lic_cancelling ?? 0) === 1,
      store,
      manageUrl: store && row?.lic_manage_url ? String(row.lic_manage_url) : null,
      // A plan with no subscription behind it (the owner's own, a gift) is complimentary: nothing to pay, nothing to cancel.
      complimentary: key !== 'trial' && !source,
      usage,
      billingOpen: this.#billingOpen(),
      offers: offers(),
      // Cancelling, resuming and switching plan happen only in the payment provider's portal (one 'Manage subscription' button): this service has no call of its own for them.
      can: { checkout: this.#billingOpen() && !store && !paying, portal: this.#billingOpen() && source === 'stripe' },
      overQuota: (quota.storageBytes ?? 0) < this.meter.used(t.workspace.id, 'storageBytes'),
      notes: { optional: OPTIONAL_NOTE, ending: ENDING_NOTE },
    };
  }

  #billingOpen(): boolean { return this.config.billingOpen && this.licensing !== null; }

  async #licenceOf(t: Tenant): Promise<string> {
    if (!this.#billingOpen() || !this.licensing) throw new UserError(msg('Billing is not open yet.'), 503);
    const row = this.#licRow(t.account.id);
    if (row?.lic_source === 'apple' || row?.lic_source === 'play') throw new UserError(msg('Your plan is managed in the App Store or Google Play.'), 409);
    const id = row?.lic_id ? String(row.lic_id) : await this.licensing.ensureAccount(`cp:${t.account.id}`);
    this.db.prepare('UPDATE cp_accounts SET lic_id = ? WHERE id = ?').run(id, t.account.id);
    return id;
  }

  /**
   * The licensing service answered "no such account" for a stored id: it was switched to another service, and the old ids mean nothing there.
   * Mint the account again from our own reference (cp:<id>), forget everything the old service said, and put the workspaces where a customer
   * with no licence is: a paid assignment goes (the next sync assigns it again if the new service has a live licence), a comp stays, a workspace
   * the old licence had paused is resumed (no licence is never a reason to pause), and one left with no plan at all goes on the free trial.
   * Nothing is deleted. Audited.
   */
  async #rebind(accountId: number): Promise<string> {
    const id = await this.licensing!.ensureAccount(`cp:${accountId}`);
    const was = this.db.prepare('SELECT lic_status, lic_paused FROM cp_accounts WHERE id = ?').get(accountId);
    this.db.prepare("UPDATE cp_accounts SET lic_id = ?, lic_status = 'none', lic_checked_at = ?, lic_plan = NULL, lic_source = NULL, lic_period_end = NULL, lic_period = NULL, lic_cancelling = 0, lic_manage_url = NULL, lic_paused = 0 WHERE id = ?")
      .run(id, this.clock(), accountId);
    for (const w of this.db.prepare("SELECT id, status FROM cp_workspaces WHERE account_id = ? AND status != 'deleted'").all(accountId)) {
      const wid = Number(w.id);
      const dropped = this.meter.unassign(wid);
      if (!this.meter.planOf(wid)) this.meter.comp(wid, 'trial', 'the licensing service no longer has this account');
      if (w.status === 'suspended' && Number(was?.lic_paused ?? 0) === 1) this.resume(wid, 'licensing');
      audit(this.db, 'licensing', 'licence.rebound', wid, `account no longer known (was ${String(was?.lic_status ?? 'none')}${dropped ? `, plan ${dropped} removed` : ''})`);
    }
    return id;
  }

  /** Runs one licensing call for a customer; if the service does not know their stored account, rebinds once and tries again. */
  async #withLicence<T>(t: Tenant, call: (accountId: string) => Promise<T>): Promise<T> {
    const accountId = await this.#licenceOf(t);
    try { return await call(accountId); } catch (error) {
      if (!isUnknownAccount(error)) throw error;
      return await call(await this.#rebind(t.account.id));
    }
  }

  /** A hosted checkout page from the licensing service. A plan the customer's storage does not fit is refused first. */
  async startCheckout(t: Tenant, input: { plan: unknown; period: unknown }): Promise<string> {
    const plan = planByKey(input.plan);
    const period = periodOf(input.period, plan);
    assertFits(plan, this.meter.used(t.workspace.id, 'storageBytes'));
    await this.#licenceOf(t);
    audit(this.db, t.account.email, 'billing.checkout', t.workspace.id, `${plan.key} ${period}`);
    try {
      return await this.#withLicence(t, (accountId) => this.licensing!.checkout({ accountId, planId: planId(plan, period), successUrl: `${this.config.origin}/#/settings/plan?paid=1`, cancelUrl: `${this.config.origin}/#/settings/plan` }));
    } catch (error) {
      console.error(`CONTROL PLANE: checkout failed: ${(error as Error).message}`);
      throw new UserError(msg('The payment provider could not do that right now. Nothing was changed. Try again in a few minutes.'), 502);
    }
  }
  /** The provider's portal: switch plan, cancel, resume, payment method, invoices. */
  async openPortal(t: Tenant): Promise<string> {
    await this.#licenceOf(t);
    try {
      return await this.#withLicence(t, (accountId) => this.licensing!.portal({ accountId, returnUrl: `${this.config.origin}/#/settings/plan` }));
    } catch (error) {
      console.error(`CONTROL PLANE: portal failed: ${(error as Error).message}`);
      throw new UserError(msg('The payment provider could not do that right now. Nothing was changed. Try again in a few minutes.'), 502);
    }
  }

  overview() {
    return this.db.prepare('SELECT w.*, a.email, a.approval FROM cp_workspaces w JOIN cp_accounts a ON a.id = w.account_id ORDER BY w.id').all().map((r) => {
      const ws = workspaceOf(r);
      const plan = this.meter.planOf(ws.id);
      const queue = queuesOf(this.queueOf(ws.id)).flatMap((q) => q.meta()).sort((a, b) => a.dueAt - b.dueAt);
      return {
        id: ws.id, accountId: ws.accountId, approval: String(r.approval), email: String(r.email), name: ws.name, status: ws.status, createdAt: ws.createdAt, lastSeen: ws.lastSeen, running: this.pool.isRunning(ws.id), texting: ws.texting, comped: this.meter.isComp(ws.id) && plan?.key !== 'trial',
        plan: plan?.key ?? null,
        storageBytes: this.meter.used(ws.id, 'storageBytes'),
        pooledPosts: this.meter.used(ws.id, 'pooledPosts'),
        // Counts, the next time and failure codes only. There is no route that returns an envelope.
        sendQueue: { queued: queue.length, nextDue: queue[0]?.dueAt ?? null, failing: queue.filter((m) => m.lastError).map((m) => m.lastError) },
      };
    });
  }

  auditLog(limit = 200) {
    return this.db.prepare('SELECT at, actor, action, workspace_id AS workspaceId, detail FROM cp_audit ORDER BY id DESC LIMIT ?').all(limit);
  }
}

/**
 * The licensing service reports the end of a paid period in Unix SECONDS (as Stripe does); the plan page wants milliseconds.
 * Anything below 1e11 is seconds (that would be before March 1973 in milliseconds), so rows saved before this was converted read right too.
 */
export function periodEndMs(value: unknown): number | null {
  const n = Number(value);
  if (!value || !Number.isFinite(n) || n <= 0) return null;
  return n < 1e11 ? n * 1000 : n;
}
