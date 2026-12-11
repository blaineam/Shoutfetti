// Every control-plane route is declared here, with a KIND that decides how its request is tied to a tenant BEFORE the handler runs:
//
//   public    no tenant (sign-in form, the pages that start a sign-in). Listed by name in the guard test, so adding one is a visible act.
//   customer  a signed-in customer: the handler is given the tenant resolved from the session or token, and nothing else names a workspace.
//   admin     a signed-in operator: metadata only, never a workspace's content.
//   proxy     the one catch-all that resolves a tenant (by session, token, or hostname) and forwards to that workspace's own process.
//
// The Hono instance is private to this file; no other file can add a route, and test/managed-routes.test.ts fails if one tries.
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import { UserError } from '../../normalize.ts';
import { msg } from '../../../shared/i18n/core.ts';
import { TOKEN_PREFIX, type ControlPlane, type Tenant } from './service.ts';

export type Kind = 'public' | 'customer' | 'admin' | 'proxy';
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

  public(method: 'get' | 'post', path: string, handler: (c: Context) => Response | Promise<Response>): void {
    this.table.push({ method: method.toUpperCase(), path, kind: 'public' });
    this.app[method](path, async (c) => { this.#own(c); this.#sameSite(c); return handler(c); });
  }

  customer(method: 'get' | 'post' | 'delete', path: string, handler: (c: Context, tenant: Tenant) => Response | Promise<Response>): void {
    this.table.push({ method: method.toUpperCase(), path, kind: 'customer' });
    this.app[method](path, async (c) => {
      this.#own(c);
      this.#sameSite(c);
      const tenant = this.tenantOf(c);
      if (!tenant) throw new UserError(msg('Sign in first.'), 401);
      if (tenant.workspace.status === 'deleted') throw new UserError(msg('That workspace was deleted.'), 410);
      return handler(c, tenant);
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
