// Every control-plane route is declared here, with a KIND that decides how its request is tied to a tenant BEFORE the handler runs:
//
//   public    no tenant (sign-in form, the pages that start a sign-in). Listed by name in the guard test, so adding one is a visible act.
//   customer  a signed-in customer: the handler is given the tenant resolved from the session or token, and nothing else names a workspace.
//   token     an access token alone, never a browser: release campaigns for the token's own workspace while it is locked.
//   admin     a signed-in operator: metadata only, never a workspace's content.
//   step      an operator who opened the emailed link and still has to use (or add) a passkey. It opens nothing else.
//   internal  a workspace process calling the service, proven with that workspace's own secret (never a person, never a browser).
//   proxy     the one catch-all that resolves a tenant (by session, token, or hostname) and forwards to that workspace's own process.
//
// The Hono instance is private to this file; no other file can add a route, and test/managed-routes.test.ts fails if one tries.
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie } from 'hono/cookie';
import { UserError } from '../../normalize.ts';
import { msg } from '../../../shared/i18n/core.ts';
import { checkProof, PROOF_HEADER, WORKSPACE_HEADER } from '../proof.ts';
import type { OperatorSession } from './passkeys.ts';
import { TOKEN_PREFIX, type ControlPlane, type Tenant } from './service.ts';

export type Kind = 'public' | 'customer' | 'token' | 'admin' | 'step' | 'internal' | 'proxy';
export interface RouteInfo { method: string; path: string; kind: Kind }
export type Language = string;

export interface Cookies { customer: string; admin: string; secure: boolean }

export class Router {
  readonly app = new Hono();
  readonly table: RouteInfo[] = [];
  readonly #cp: ControlPlane;
  readonly #cookies: Cookies;
  readonly #host: string;

  constructor(cp: ControlPlane, cookies: Cookies) {
    this.#cp = cp;
    this.#cookies = cookies;
    this.#host = new URL(cp.config.origin).host;
  }

  #own(c: Context): void {
    // The service's own pages exist only on the service's own address; a customer's public hostname never serves them.
    if ((c.req.header('host') ?? '').toLowerCase() !== this.#host) throw new UserError(msg('Unknown host.'), 421);
  }
  #sameSite(c: Context): void {
    if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('origin') !== this.#cp.config.origin) {
      throw new UserError(msg('This request came from another address.'), 403);
    }
  }

  /** The tenant of this request, from the customer cookie or an `sfc_` bearer token. Never from the path, query or body. */
  tenantOf(c: Context): Tenant | null {
    const bearer = c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (bearer) return bearer.startsWith(TOKEN_PREFIX) ? this.#cp.tenantOfToken(bearer) : null;
    return this.#cp.tenantOfSession(getCookie(c, this.#cookies.customer));
  }

  /** The permissions the request's access token is held to, or null for a person (or a device with everything they can do). */
  scopesOf(c: Context): string | null {
    const bearer = this.#bearer(c);
    return bearer ? this.#cp.scopesOfToken(bearer) : null;
  }
  #bearer(c: Context): string | null {
    return c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
  }
  /** Only a person signed in with a browser, never a token of any kind. */
  person(c: Context): void {
    if (c.req.header('authorization')) throw new UserError(msg('Sign in with your browser to do that.'), 403);
  }

  public(method: 'get' | 'post', path: string, handler: (c: Context) => Response | Promise<Response>): void {
    this.table.push({ method: method.toUpperCase(), path, kind: 'public' });
    // Nobody has signed in here, and what these take is small.
    const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: msg('That message is too long.') }, 413) });
    this.app[method](path, small, async (c) => { this.#own(c); this.#sameSite(c); return handler(c); });
  }

  /** A call from the payment provider: public, POST only, and it carries no browser origin, so only the service's own host is checked.
   * The handler must not trust the caller (the licensing service verifies the provider's signature). Named in the guard test. */
  webhook(path: string, handler: (c: Context) => Response | Promise<Response>): void {
    this.table.push({ method: 'POST', path, kind: 'public' });
    this.app.post(path, async (c) => { this.#own(c); return handler(c); });
  }

  customer(method: 'get' | 'post' | 'delete', path: string, handler: (c: Context, tenant: Tenant) => Response | Promise<Response>): void {
    this.table.push({ method: method.toUpperCase(), path, kind: 'customer' });
    this.app[method](path, async (c) => {
      this.#own(c);
      this.#sameSite(c);
      const tenant = this.tenantOf(c);
      if (!tenant) throw new UserError(msg('Sign in first.'), 401);
      // A token with set permissions works inside the workspace. The account itself is not among them.
      if (this.scopesOf(c) !== null) throw new UserError(msg('This token cannot change the account.'), 403);
      if (tenant.workspace.status === 'deleted') throw new UserError(msg('That workspace was deleted.'), 410);
      return handler(c, tenant);
    });
  }

  /**
   * For an access token alone, on the service's own address: a browser's sign-in is never read. The handler is given the tenant the token
   * belongs to and what the token may do (null: whatever its owner can).
   */
  token(path: string, handler: (c: Context, tenant: Tenant, scopes: string | null) => Response | Promise<Response>): void {
    this.table.push({ method: 'GET', path, kind: 'token' });
    this.app.all(path, async (c) => {
      this.#own(c);
      const tenant = /^Bearer /.test(c.req.header('authorization') ?? '') ? this.tenantOf(c) : null;
      if (!tenant) throw new UserError(msg('Sign in first.'), 401);
      if (tenant.workspace.status !== 'active') throw new UserError(msg('This workspace is paused. Nothing has been deleted. Contact the operator.'), 503);
      return handler(c, tenant, this.scopesOf(c));
    });
  }

  admin(method: 'get' | 'post', path: string, handler: (c: Context, operator: string) => Response | Promise<Response>): void {
    this.table.push({ method: method.toUpperCase(), path, kind: 'admin' });
    this.app[method](path, async (c) => {
      this.#own(c);
      this.#sameSite(c);
      const operator = this.#cp.adminOfSession(getCookie(c, this.#cookies.admin));
      // Not signed in as an operator: the same answer as for a page that does not exist.
      if (!operator) return c.json({ error: msg('Sign in first.') }, 401);
      return handler(c, operator);
    });
  }

  step(path: string, handler: (c: Context, session: OperatorSession) => Response | Promise<Response>): void {
    this.table.push({ method: 'POST', path, kind: 'step' });
    this.app.post(path, async (c) => {
      this.#own(c);
      this.#sameSite(c);
      const session = this.#cp.operatorSession(getCookie(c, this.#cookies.admin));
      if (!session) return c.json({ error: msg('Sign in first.') }, 401);
      return handler(c, session);
    });
  }

  /** A call from a workspace process. The workspace named in the header must prove it holds its own secret; the handler is given only that id. */
  internal(path: string, handler: (c: Context, workspaceId: number) => Response | Promise<Response>): void {
    this.table.push({ method: 'POST', path, kind: 'internal' });
    this.app.post(path, async (c) => {
      // Workspace processes call over loopback. Where the connection's origin is known, anything else is refused outright.
      const peer = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
      const id = Number(c.req.header(WORKSPACE_HEADER));
      // The send worker is a process of its own (another container), so it is known by its own key, and it names the workspace whose post it is sending.
      const workerKey = this.#cp.config.workerKey;
      if (workerKey && /^w\./.test(c.req.header(PROOF_HEADER) ?? '')) {
        if (!Number.isSafeInteger(id) || !this.#cp.workspaceForMedia(id) || checkProof(workerKey, id, c.req.header(PROOF_HEADER), 'POST', new URL(c.req.url).pathname) !== 'w') return c.json({ error: msg('Forbidden') }, 403);
        return handler(c, id);
      }
      if (peer !== undefined && !/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(peer)) return c.json({ error: msg('Forbidden') }, 403);
      const secret = Number.isSafeInteger(id) ? this.#cp.pool.secretOf(id) : null;
      if (!secret || checkProof(secret, id, c.req.header(PROOF_HEADER), 'POST', new URL(c.req.url).pathname) !== 'c') return c.json({ error: msg('Forbidden') }, 403);
      return handler(c, id);
    });
  }

  proxy(handler: (c: Context) => Response | Promise<Response>): void {
    this.table.push({ method: 'ALL', path: '*', kind: 'proxy' });
    this.app.all('*', handler);
  }

  endCustomer(c: Context): void {
    const token = getCookie(c, this.#cookies.customer);
    if (token) this.#cp.endSession(token);
    deleteCookie(c, this.#cookies.customer, { path: '/', secure: this.#cookies.secure });
  }
}
