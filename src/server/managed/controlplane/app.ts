// The control plane's HTTP surface: sign-in and the customer's account, the operator view, and the proxy that hands every other request
// to exactly one workspace's process. See router.ts for how each route is tied to a tenant before its handler runs.
import { Readable } from 'node:stream';
import { setCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { UserError } from '../../normalize.ts';
import { fromAcceptHeader, msg, translate } from '../../../shared/i18n/core.ts';
import { catalog } from '../../i18n.ts';
import { QuotaExceeded } from '../usage.ts';
import { PAGE_JS, PAGE_JS_VERSION } from './assets.ts';
import { account, adminPage, campaigns, enter, escapeHtml, landing, paused, reviewPage, signin } from './pages.ts';
import { PoolFull } from './pool.ts';
import { SCOPES_HEADER } from '../gate.ts';
import { NETWORK_LABEL, SHARED_NETWORKS, type SharedNetwork } from './shared-apps.ts';
import { assessPlan, plansFor, RESERVE_RATE, sellProblems, X_LINK_UNITS, X_PRICE_CENTS } from '../usage.ts';
import { Router } from './router.ts';
import { FILE_POLICY, SHARED_MEDIA_PATH } from '../../texting/public-media.ts';
import { Site, SITE_CSP, type SiteFile } from './site.ts';
import { audit } from './db.ts';
import { ADMIN_SESSION_MS, type ControlPlane, type LineNetwork, rateLimiter, type Tenant } from './service.ts';

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length']);
/** Uploads count against the plan's storage before they are forwarded. */
const UPLOADS = new Set(['/api/media', '/api/social/media', '/api/migration/upload']);
/** A move file sent in pieces: its whole size is charged to the plan once, when it starts (the page says it in this header; the app checks it matches), and each piece is capped. */
const CHUNK_START = '/api/migration/upload/start';
const CHUNK_PIECE = /^\/api\/migration\/upload\/[A-Za-z0-9_-]+$/;
const CSP = "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function createControlPlane(cp: ControlPlane) {
  const secure = cp.config.origin.startsWith('https:');
  const cookies = { customer: secure ? '__Host-sfcp' : 'sfcp', admin: secure ? '__Host-sfadmin' : 'sfadmin', secure };
  const r = new Router(cp, cookies);
  const app = r.app;
  const site = new Site(cp.config.siteDir);
  const siteResponse = (c: Context, file: SiteFile, path: string, status: ContentfulStatusCode = 200) => c.body((c.req.method === 'HEAD' ? null : new Uint8Array(file.body)) as never, status, {
    'Content-Type': file.type, 'Content-Security-Policy': SITE_CSP, 'Referrer-Policy': 'no-referrer',
    'Cache-Control': file.html ? 'no-cache' : path.startsWith('/s/') ? 'public, max-age=86400' : 'public, max-age=3600',
  });
  const legal = () => site.has('/terms/') && site.has('/privacy/');
  const language = (c: Context) => fromAcceptHeader(c.req.header('accept-language') ?? '');
  const ip = (c: Context) => c.req.header('cf-connecting-ip') ?? 'direct';
  const perWorkspace = rateLimiter(900, 60_000);
  // Visitors have counts of their own, so public traffic never uses up the owner's, and one address cannot use up every visitor's.
  const perPublicPages = rateLimiter(900, 60_000);
  const perVisitor = rateLimiter(300, 60_000);
  const json = async <T>(c: Context): Promise<T> => {
    const value = await c.req.json().catch(() => null);
    if (!value || typeof value !== 'object') throw new UserError(msg('The request was empty.'));
    return value as T;
  };
  const html = (c: Context, page: string, status: ContentfulStatusCode = 200) => c.html(page, status, { 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });

  app.onError((error, c) => {
    const lang = language(c);
    if (error instanceof UserError) return c.json({ error: translate(catalog('ui', lang), error.message) }, error.status as ContentfulStatusCode);
    if (error instanceof SyntaxError) return c.json({ error: translate(catalog('ui', lang), msg('The request was not valid JSON.')) }, 400);
    console.error(error.stack);
    return c.json({ error: translate(catalog('ui', lang), msg('The service hit a problem and changed nothing. Try again in a minute. If it keeps happening, contact the operator.')) }, 500);
  });
  app.use('*', async (c, next) => {
    await next();
    const p = new URL(c.req.url).pathname;
    if (p === '/api/vault/lock.js' || p === '/api/vault/setup' || p.startsWith('/api/migration/')) console.log(`CONTROL PLANE: ${c.req.method} ${p.replace(/\/upload\/[A-Za-z0-9_-]+/, '/upload/<id>')} -> ${c.res.status}`);
    if (c.res.status >= 500) console.error(`CONTROL PLANE: ${c.res.status} for ${c.req.method} ${new URL(c.req.url).pathname}`);
  });
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    if (secure) c.header('Strict-Transport-Security', 'max-age=31536000');
  });

  // ---- public ----
  // The payment provider's webhook, passed on byte for byte to the licensing service, which checks the signature. The body is never parsed,
  // re-encoded or logged here, no cookie or credential goes with it, and there is no rate limit (a retry must always get through).
  r.webhook('/v1/webhooks/stripe', async (c) => {
    if (!cp.config.licenceUrl) return c.json({ error: 'Not set up.' }, 503);
    const MAX = 256 * 1024;
    if (Number(c.req.header('content-length') ?? 0) > MAX) return c.json({ error: 'Too large.' }, 413);
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (c.req.raw.body) {
      for await (const chunk of c.req.raw.body as unknown as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > MAX) return c.json({ error: 'Too large.' }, 413);
        chunks.push(chunk);
      }
    }
    const body = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    const type = c.req.header('content-type');
    const signature = c.req.header('stripe-signature');
    if (type) headers['content-type'] = type;
    if (signature) headers['stripe-signature'] = signature;
    let answer: Response;
    try {
      answer = await fetch(`${cp.config.licenceUrl}/v1/webhooks/stripe`, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000), redirect: 'manual' });
    } catch {
      return c.json({ error: 'The licensing service did not answer.' }, 502);
    }
    const out = new Headers();
    const answerType = answer.headers.get('content-type');
    if (answerType) out.set('content-type', answerType);
    return new Response(await answer.arrayBuffer(), { status: answer.status, headers: out });
  });
  // The pages ask for /cp/page.js?v=<content hash>, so a new build is a new address and may be cached for good.
  // Without the matching hash (an old page, a stray link) the browser must check again each time.
  r.public('get', '/cp/page.js', (c) => c.body(PAGE_JS, 200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': c.req.query('v') === PAGE_JS_VERSION ? 'public, max-age=31536000, immutable' : 'no-cache',
  }));
  r.public('get', '/cp/enter', (c) => html(c, enter(language(c), 'customer')));
  // Who a link is for and how long it has left, without using it up: the page shows this before the button is pressed.
  r.public('post', '/cp/api/peek', async (c) => c.json(cp.peek(String((await json<{ token?: unknown }>(c)).token ?? ''), 'customer')));
  r.public('post', '/cp/admin/api/peek', async (c) => c.json(cp.peek(String((await json<{ token?: unknown }>(c)).token ?? ''), 'admin')));
  r.public('get', '/cp/healthz', (c) => c.json({ ok: true }));
  r.public('post', '/cp/api/login', async (c) => {
    const body = await json<{ email?: unknown; acceptTerms?: unknown; signin?: unknown }>(c);
    cp.requestLink({ email: body.email, acceptTerms: body.acceptTerms, signin: (body as { signin?: unknown }).signin === 'yes' || (body as { signin?: unknown }).signin === true, language: language(c), purpose: 'customer', ip: ip(c) });
    return c.json({ ok: true });
  });
  r.public('post', '/cp/api/redeem', async (c) => {
    const { session, maxAge, pending } = cp.redeem(String((await json<{ token?: unknown }>(c)).token ?? ''), 'customer');
    // A request waiting for approval gets no session and nothing else: the page says so.
    if (pending) return c.json({ ok: true, pending: true });
    setCookie(c, cookies.customer, session, { httpOnly: true, sameSite: 'Strict', secure, path: '/', maxAge });
    return c.json({ ok: true });
  });
  // The operators' private decision link: the page itself only shows who is asking; a press on a button is a POST with the one-use token.
  r.public('get', '/cp/admin/review', (c) => html(c, reviewPage(language(c))));
  r.public('post', '/cp/admin/api/review/peek', async (c) => c.json(cp.reviewPeek(String((await json<{ token?: unknown }>(c)).token ?? ''))));
  r.public('post', '/cp/admin/api/review/decide', async (c) => {
    const body = await json<{ token?: unknown; decision?: unknown }>(c);
    return c.json({ ok: true, ...(await cp.reviewDecide(String(body.token ?? ''), body.decision, ip(c))) });
  });
  r.public('get', '/cp/admin', (c) => {
    const s = cp.operatorSession(c.req.header('cookie')?.match(new RegExp(`${cookies.admin}=([^;]+)`))?.[1]);
    return html(c, adminPage(language(c), !s ? 'out' : s.done ? 'in' : cp.passkeys.has(s.email) ? 'use' : 'add'));
  });
  r.public('get', '/cp/admin/enter', (c) => html(c, enter(language(c), 'admin')));
  r.public('post', '/cp/admin/api/login', async (c) => {
    const body = await json<{ email?: unknown; acceptTerms?: unknown }>(c);
    cp.requestLink({ email: body.email, acceptTerms: body.acceptTerms, signin: (body as { signin?: unknown }).signin === 'yes' || (body as { signin?: unknown }).signin === true, language: language(c), purpose: 'admin', ip: ip(c) });
    return c.json({ ok: true });
  });
  r.public('post', '/cp/admin/api/redeem', async (c) => {
    const { session } = cp.redeem(String((await json<{ token?: unknown }>(c)).token ?? ''), 'admin');
    setCookie(c, cookies.admin, session, { httpOnly: true, sameSite: 'Strict', secure, path: '/', maxAge: ADMIN_SESSION_MS / 1000 });
    return c.json({ ok: true });
  });

  // The accounts release campaigns go out on. The page holds nothing of anyone's: it asks for the rest once it is open, so it can be reached by a link.
  r.public('get', '/cp/campaigns', (c) => html(c, campaigns(language(c))));

  // ---- the operator's passkey: after the link, before anything else ----
  r.step('/cp/admin/api/passkey/login/options', async (c, s) => c.json(await cp.passkeys.loginOptions(s)));
  r.step('/cp/admin/api/passkey/login/verify', async (c, s) => {
    await cp.passkeys.login(s, (await json<{ response: AuthenticationResponseJSON }>(c)).response);
    cp.passkeyDone(s, false);
    return c.json({ ok: true });
  });
  r.step('/cp/admin/api/passkey/register/options', async (c, s) => c.json(await cp.passkeys.registerOptions(s, (await json<{ code?: unknown }>(c)).code)));
  r.step('/cp/admin/api/passkey/register/verify', async (c, s) => {
    await cp.passkeys.register(s, (await json<{ response: RegistrationResponseJSON }>(c)).response);
    cp.passkeyDone(s, true);
    return c.json({ ok: true });
  });

  // ---- customer ----
  r.customer('get', '/cp/account', (c, t) => {
    const plan = cp.meter.planOf(t.workspace.id);
    return html(c, account(language(c), { email: t.account.email, workspace: t.workspace.name, status: t.workspace.status, plan: plan?.key ?? null,
      tokens: cp.listTokens(t), keeps: cp.serviceKeyOf(t.workspace.id) !== null, mayKeep: cp.mayKeepOpen(t) }));
  });
  r.customer('get', '/cp/api/me', (c, t) => c.json({
    email: t.account.email, workspace: { name: t.workspace.name, status: t.workspace.status }, plan: cp.meter.planOf(t.workspace.id)?.key ?? null,
    storageBytes: cp.meter.used(t.workspace.id, 'storageBytes'), texting: t.workspace.texting,
  }));
  // Plan and billing. Checkout and the portal are hosted pages of the licensing service's payment provider; the new state comes back through licensing.
  r.customer('get', '/cp/api/plan', (c, t) => c.json(cp.planView(t)));
  r.customer('post', '/cp/api/plan/checkout', async (c, t) => c.json({ url: await cp.startCheckout(t, await json(c)) }));
  r.customer('post', '/cp/api/plan/portal', async (c, t) => c.json({ url: await cp.openPortal(t) }));
  r.customer('post', '/cp/api/tokens', async (c, t) => {
    const body = await json<{ name?: unknown; can?: unknown; passphrase?: unknown; days?: unknown }>(c);
    return c.json({ token: await cp.createToken(t, body.name, body.can, body.passphrase, body.days) }, 201);
  });
  r.customer('post', '/cp/api/tokens/change', async (c, t) => {
    r.person(c);
    const body = await json<{ id?: unknown; can?: unknown; passphrase?: unknown; days?: unknown }>(c);
    await cp.changeToken(t, Number(body.id), body.can, body.passphrase, body.days);
    return c.json({ ok: true });
  });
  // The workspace keeps working while its owner is away: posts, release campaigns, sends. Turning it on takes the passphrase.
  r.customer('post', '/cp/api/keep-open', async (c, t) => {
    r.person(c);
    await cp.keepOpen(t, (await json<{ passphrase?: unknown }>(c)).passphrase);
    return c.json({ ok: true });
  });
  r.customer('post', '/cp/api/keep-open/stop', async (c, t) => {
    r.person(c);
    await cp.stopKeepingOpen(t);
    return c.json({ ok: true });
  });
  // Accounts for release campaigns, connected at the network itself while the workspace stays locked (sendline.ts). A person only, never a token.
  r.customer('get', '/cp/api/line', async (c, t) => {
    r.person(c);
    const { accounts, problem } = await cp.lineAccounts(t);
    return c.json({ accounts, problem: problem && translate(catalog('ui', language(c)), problem) });
  });
  r.customer('post', '/cp/api/line/connect', async (c, t) => {
    r.person(c);
    if (!perWorkspace(`ws${t.workspace.id}`)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    return c.json({ url: await cp.startLineLogin(t, (await json<{ network?: unknown }>(c)).network === 'instagram' ? 'instagram' : 'meta') });
  });
  r.customer('post', '/cp/api/line/forget', async (c, t) => {
    r.person(c);
    await cp.forgetLineAccounts(t);
    return c.json({ ok: true });
  });
  r.customer('get', '/cp/api/tokens', (c, t) => c.json(cp.listTokens(t)));
  r.customer('post', '/cp/api/tokens/revoke', async (c, t) => {
    cp.revokeToken(t, Number((await json<{ id?: unknown }>(c)).id));
    return c.json({ ok: true });
  });
  r.customer('post', '/cp/api/logout', (c) => {
    r.endCustomer(c);
    return c.json({ ok: true });
  });
  r.customer('post', '/cp/api/workspace/delete', async (c, t) => {
    // Typing the address is the confirmation. Only the tenant's own workspace can be named: it comes from the session, not the request.
    if (String((await json<{ confirm?: unknown }>(c)).confirm ?? '').trim().toLowerCase() !== t.account.email) {
      throw new UserError(msg('Type your email address exactly to confirm.'));
    }
    await cp.destroy(t.workspace.id, t.account.email);
    r.endCustomer(c);
    return c.json({ ok: true });
  });

  // Release campaigns from the owner's own tools, whether or not the workspace is open: sealed for the send worker, which answers (sendline.ts).
  // The same addresses as in a workspace, after /cp/line. An upload is encrypted as it arrives and counts against the plan's storage.
  r.token('/cp/line/*', async (c, t, scopes) => {
    if (!perWorkspace(`ws${t.workspace.id}`)) throw new UserError(msg('Too many tries. Wait a minute.'), 429);
    if (!cp.meter.planOf(t.workspace.id)) throw new UserError(msg('Your workspace is waiting for a plan. Nothing has been lost. The operator will set one up.'), 402);
    const url = new URL(c.req.url);
    const path = url.pathname.slice('/cp/line'.length);
    const upload = c.req.method === 'POST' && path === '/api/social/media';
    if (upload) {
      const size = Number(c.req.header('content-length'));
      if (!Number.isSafeInteger(size) || size <= 0 || !c.req.raw.body) throw new UserError(msg('The request was empty.'), 411);
      try {
        cp.meter.consume(t.workspace.id, 'storageBytes', size);
      } catch (error) {
        if (error instanceof QuotaExceeded) throw new UserError(msg('This plan has used up its storage.'), 413);
        throw error;
      }
    }
    const size = Number(c.req.header('content-length') ?? 0);
    if (!upload && !(size <= 1024 * 1024)) throw new UserError(msg('That file is too large. Videos can be up to 500 MB.'), 413);
    const sent = !upload && c.req.method !== 'GET' && size > 0 ? await json(c) : null;
    const answer = await cp.askLine(t, scopes, { method: c.req.method, path, name: url.searchParams.get('name') ?? '', json: sent },
      upload ? Readable.fromWeb(c.req.raw.body as Parameters<typeof Readable.fromWeb>[0]) : null);
    const said = (answer.body as { error?: string } | null)?.error;
    return c.json(said ? { error: translate(catalog('ui', language(c)), said) } : answer.body as object, answer.status as ContentfulStatusCode);
  });

  // ---- admin: metadata and lifecycle, never content ----
  r.admin('get', '/cp/admin/api/overview', (c) => c.json(cp.overview()));
  r.admin('get', '/cp/admin/api/audit', (c) => c.json(cp.auditLog()));
  const target = async (c: Context): Promise<number> => {
    const id = Number(c.req.param('id'));
    // Typing the id again guards against a mis-click on a destructive action.
    if (!Number.isSafeInteger(id) || String((await json<{ confirm?: unknown }>(c)).confirm) !== String(id)) throw new UserError(msg('Confirm the workspace.'));
    return id;
  };
  // The service's own developer apps: one off switch per network, and a block for one workspace and one network. Every use is audited.
  const network = (value: unknown): SharedNetwork => {
    if (!(SHARED_NETWORKS as readonly string[]).includes(String(value))) throw new UserError(msg('Unknown network.'), 400);
    return String(value) as SharedNetwork;
  };
  // The margin level and, per plan, channel and period, the room left. Plans, prices and counts only: nothing of a customer's.
  r.admin('get', '/cp/admin/api/plans', (c) => c.json({
    level: cp.meter.minMargin, reserve: RESERVE_RATE,
    x: { note: `$${(X_PRICE_CENTS.post / 100).toFixed(3)} a post, $${(X_PRICE_CENTS.postWithLink / 100).toFixed(2)} with a link (third-party sources, not X's own page: confirm)` },
    plans: plansFor(cp.config.ownKeys).filter((p) => p.priceCents !== null).map((p) => ({
      key: p.key, xQuota: p.quota['pooledPosts:x'] ?? 0, problems: sellProblems(p, cp.meter.minMargin),
      assessments: assessPlan(p, cp.meter.minMargin).map((a, i) => ({ ...a, maxXUnits: Number.isFinite(a.maxXUnits) ? a.maxXUnits : null, headroom40Cents: assessPlan(p, 0.4)[i]!.headroomCents })),
    })),
    shared: { totals: cp.shared?.totals() ?? [], alerts: cp.shared?.alerts() ?? [] },
  }));
  r.admin('get', '/cp/admin/api/shared', (c) => c.json(cp.shared?.switches() ?? []));
  r.admin('post', '/cp/admin/api/shared/:network/switch', async (c, who) => {
    const n = network(c.req.param('network'));
    const body = await json<{ off?: unknown; reason?: unknown }>(c);
    cp.shared!.setSwitch(n, body.off === true, String(body.reason ?? ''));
    audit(cp.db, who, body.off === true ? 'shared.off' : 'shared.on', null, `${NETWORK_LABEL[n]}: ${String(body.reason ?? '').slice(0, 100)}`);
    return c.json({ ok: true });
  });
  r.admin('post', '/cp/admin/api/workspaces/:id/shared/:network/:action', async (c, who) => {
    const id = Number(c.req.param('id'));
    const n = network(c.req.param('network'));
    const action = String(c.req.param('action'));
    if (!Number.isSafeInteger(id) || !['block', 'unblock'].includes(action)) throw new UserError(msg('Unknown action.'), 400);
    const body = await json<{ reason?: unknown }>(c);
    if (action === 'block') cp.shared!.block(id, n, String(body.reason ?? '')); else cp.shared!.unblock(id, n);
    audit(cp.db, who, `shared.${action}`, id, `${NETWORK_LABEL[n]}: ${String(body.reason ?? '').slice(0, 100)}`);
    return c.json({ ok: true });
  });
  // A workspace process asks to post through a shared app (one unit of that network's allowance), or to have a token request relayed.
  r.internal('/cp/internal/shared/consume', async (c, id) => {
    const body = await json<{ network?: unknown; units?: unknown }>(c);
    const n = network(body.network);
    if (!cp.shared) throw new UserError(msg('The service does not have a {network} app set up yet.', { network: NETWORK_LABEL[n] }), 503);
    const units = n === 'x' && body.units === X_LINK_UNITS ? X_LINK_UNITS : 1;
    cp.shared.consume(id, n, units);
    return c.json({ ok: true });
  });
  r.internal('/cp/internal/shared/relay', async (c, id) => {
    if (!cp.shared) throw new UserError(msg('That request was refused.'), 403);
    const body = await json<{ method?: unknown; url?: unknown; headers?: unknown; body?: unknown }>(c);
    const headers = (typeof body.headers === 'object' && body.headers ? body.headers : {}) as Record<string, unknown>;
    const answer = await cp.shared.relay(id, {
      method: String(body.method ?? 'GET'), url: String(body.url ?? ''), body: String(body.body ?? ''),
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])),
    });
    return c.json(answer);
  });
  r.admin('get', '/cp/admin/api/requests', (c) => c.json(cp.requests()));
  const account_ = async (c: Context): Promise<number> => { const n = Number(c.req.param('id')); if (!Number.isInteger(n) || n < 1) throw new UserError(msg('No such account.'), 404); return n; };
  r.admin('post', '/cp/admin/api/accounts/:id/approve', async (c, who) => { await cp.approve(await account_(c), who); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/accounts/:id/reject', async (c, who) => { cp.reject(await account_(c), String((await json<{ reason?: unknown }>(c)).reason ?? ''), who); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/accounts/:id/revoke', async (c, who) => { await cp.revoke(await account_(c), String((await json<{ reason?: unknown }>(c)).reason ?? ''), who); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/workspaces/:id/suspend', async (c, who) => { const id = await target(c); await cp.suspend(id, who, 'operator'); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/workspaces/:id/resume', async (c, who) => { const id = await target(c); cp.resume(id, who); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/workspaces/:id/delete', async (c, who) => { const id = await target(c); await cp.destroy(id, who); return c.json({ ok: true }); });
  r.admin('post', '/cp/admin/api/workspaces/:id/uncomp', async (c, who) => {
    const body = await json<{ reason?: unknown }>(c);
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id)) throw new UserError(msg('Confirm the workspace.'));
    return c.json({ ok: true, changed: cp.uncomp(id, String(body.reason ?? ''), who) });
  });
  r.admin('post', '/cp/admin/api/workspaces/:id/comp', async (c, who) => {
    const body = await json<{ plan?: unknown; reason?: unknown }>(c);
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id)) throw new UserError(msg('Confirm the workspace.'));
    cp.comp(id, String(body.plan ?? ''), String(body.reason ?? ''), who);
    return c.json({ ok: true });
  });
  r.admin('post', '/cp/admin/api/workspaces/:id/texting', async (c, who) => {
    const body = await json<{ enabled?: unknown; reason?: unknown }>(c);
    await cp.setTexting(Number(c.req.param('id')), body.enabled === true, String(body.reason ?? ''), who);
    return c.json({ ok: true });
  });
  r.admin('post', '/cp/admin/api/workspaces/:id/host', async (c, who) => {
    const id = Number(c.req.param('id'));
    await cp.addHost(id, String((await json<{ hostname?: unknown }>(c)).hostname ?? ''), who);
    return c.json({ ok: true });
  });

  const url0 = (c: Context) => new URL(c.req.url);
  // ---- proxy: everything else ----
  r.proxy(async (c) => {
    const host = (c.req.header('host') ?? '').toLowerCase();
    const own = host === new URL(cp.config.origin).host;
    let tenant: Tenant | null = null;
    let workspace: Tenant['workspace'] | null = null;
    // s: a person. t: an access token with set permissions, which the workspace's own checks hold it to. a: a visitor.
    let mode: 's' | 't' | 'a' = 's';
    let scopes: string | null = null;
    let forwardPath: string | null = null;
    const media = own && (c.req.method === 'GET' || c.req.method === 'HEAD') ? SHARED_MEDIA_PATH.exec(new URL(c.req.url).pathname) : null;
    if (media) {
      // A network fetching a picture a workspace published: no sign-in, no cookie. The address names the workspace; only this one public path
      // passes, anonymously (a session is never read), and the workspace answers from its own public pictures or says 404.
      workspace = cp.workspaceForMedia(Number(media[1]));
      if (!workspace) return c.text('No such picture.', 404);
      // A picture the send worker published for a post that is going out while the workspace is locked. Public by nature, and gone when the post is out.
      const queued = cp.queuedPicture(workspace.id, media[2]!);
      if (queued) return new Response(new Uint8Array(queued.data), { headers: { 'content-type': queued.type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': FILE_POLICY } });
      mode = 'a';
      forwardPath = `/m/${media[2]}`;
    } else if (own) {
      tenant = r.tenantOf(c);
      workspace = tenant?.workspace ?? null;
      scopes = tenant ? r.scopesOf(c) : null;
      if (scopes !== null) mode = 't';
      const path = new URL(c.req.url).pathname;
      if (c.req.method === 'GET' || c.req.method === 'HEAD') {
        // The sign-up and sign-in pages are the service's own on its own address. Someone already signed in just goes to their workspace.
        if (path === '/join' || path === '/signin') {
          if (workspace) return c.redirect('/', 302);
          return html(c, path === '/join' ? landing(language(c), cp.config.signup !== 'closed', legal()) : signin(language(c)));
        }
        // The marketing site: the front door for visitors, never a way past the workspace (a signed-in customer's own address stays theirs).
        if (site.available && (path !== '/' || !workspace)) {
          const hit = site.lookup(path);
          if (hit && 'redirect' in hit) return c.redirect(hit.redirect, 301);
          if (hit) return siteResponse(c, hit.file, path);
        }
      }
      // A network sends the person back here from another site, and the sign-in cookie is not sent on that first step. A page that sends
      // them on once from here (same site) carries it, so the workspace sees who it is. Only once: a person truly signed out sees the sign-in page.
      if (!workspace && c.req.method === 'GET' && /^\/api\/social\/[a-z]+\/callback$/.test(path) && !url0(c).searchParams.has('sfr')) {
        const next = url0(c);
        next.searchParams.set('sfr', '1');
        return html(c, `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${escapeHtml(next.pathname + next.search)}"><title>Shoutfetti</title><p>…</p>`);
      }
      // Back from a sign-in that began on the campaigns page: it belongs to the token line, and the workspace is not involved.
      const back = c.req.method === 'GET' && !c.req.header('authorization') ? /^\/api\/social\/(meta|instagram)\/callback$/.exec(path) : null;
      const state = url0(c).searchParams.get('state') ?? '';
      if (back && tenant && cp.isLineLogin(tenant, back[1]!, state)) {
        await cp.finishLineLogin(tenant, back[1] as LineNetwork, url0(c).searchParams.get('code') ?? '', state);
        return c.redirect('/cp/campaigns', 302);
      }
      if (!workspace) {
        const wantsPage = c.req.method === 'GET' && (c.req.header('accept') ?? '').includes('text/html');
        if (wantsPage && site.available && site.notFound) return siteResponse(c, site.notFound, '/404', 404);
        if (wantsPage) return html(c, landing(language(c), cp.config.signup !== 'closed', legal()));
        return c.json({ error: translate(catalog('ui', language(c)), msg('Sign in first.')) }, 401);
      }
    } else {
      // A customer's own hostname: public pages only. A session cookie is never read here, and the workspace gets no session from us.
      workspace = cp.workspaceOfHost(host.replace(/:\d+$/, ''));
      if (!workspace) return c.text(msg('Unknown host.'), 421);
      mode = 'a';
      const picture = c.req.method === 'GET' || c.req.method === 'HEAD' ? /^\/m\/([A-Za-z0-9_-]{8,40}\.(?:jpg|png|gif))$/.exec(new URL(c.req.url).pathname) : null;
      const queued = picture ? cp.queuedPicture(workspace.id, picture[1]!) : null;
      if (queued) return new Response(new Uint8Array(queued.data), { headers: { 'content-type': queued.type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': FILE_POLICY } });
    }
    if (workspace.status === 'suspended') {
      return mode !== 'a' && c.req.header('accept')?.includes('text/html')
        ? html(c, paused(language(c), 'suspended'), 503) : c.json({ error: translate(catalog('ui', language(c)), msg('This workspace is paused. Nothing has been deleted. Contact the operator.')) }, 503);
    }
    if (mode !== 'a' && !cp.meter.planOf(workspace.id)) {
      return c.req.header('accept')?.includes('text/html')
        ? html(c, paused(language(c), 'plan'), 402) : c.json({ error: translate(catalog('ui', language(c)), msg('Your workspace is waiting for a plan. Nothing has been lost. The operator will set one up.')) }, 402);
    }
    const allowed = mode !== 'a' ? perWorkspace(`ws${workspace.id}`) : perVisitor(`${ip(c)} ${workspace.id}`) && perPublicPages(`ws${workspace.id}`);
    if (!allowed) return c.json({ error: translate(catalog('ui', language(c)), msg('Too many tries. Wait a minute.')) }, 429);
    const url = new URL(c.req.url);
    // c.req.path is decoded the way the workspace's router will decode it: a limit is decided on what will be served.
    if (mode !== 'a' && c.req.method === 'POST' && c.req.path === CHUNK_START) {
      const size = Number(c.req.header('x-upload-size'));
      if (!Number.isSafeInteger(size) || size <= 0) throw new UserError(msg('That file size is not valid.'), 411);
      try {
        cp.meter.consume(workspace.id, 'storageBytes', size);
      } catch (error) {
        if (error instanceof QuotaExceeded) throw new UserError(msg('This plan has used up its storage.'), 413);
        throw error;
      }
    }
    if (mode !== 'a' && c.req.method === 'PUT' && CHUNK_PIECE.test(c.req.path) && !(Number(c.req.header('content-length')) <= 33 * 1024 * 1024)) {
      throw new UserError(msg('That piece is too large.'), 413);
    }
    if (mode !== 'a' && c.req.method === 'POST' && UPLOADS.has(c.req.path)) {
      const size = Number(c.req.header('content-length'));
      if (!Number.isSafeInteger(size) || size < 0) throw new UserError(msg('The request was empty.'), 411);
      try {
        cp.meter.consume(workspace.id, 'storageBytes', size);
      } catch (error) {
        if (error instanceof QuotaExceeded) throw new UserError(msg('This plan has used up its storage.'), 413);
        throw error;
      }
    }
    const headers = new Headers();
    for (const [name, value] of c.req.raw.headers) {
      const n = name.toLowerCase();
      if (HOP.has(n) || n.startsWith('x-sf-') || n === 'cookie' || n === 'authorization') continue;
      headers.set(name, value);
    }
    // The app inside only knows its public address (and, for public pages, the workspace's own host).
    headers.set('x-sf-host', mode !== 'a' || forwardPath ? new URL(cp.config.origin).host : host);
    if (scopes !== null) headers.set(SCOPES_HEADER, scopes);
    // A request with a token was not made by a web page, so it names no page it came from. The workspace checks that for people only.
    if (mode === 's' && c.req.header('authorization') && !headers.has('origin')) headers.set('origin', new URL(cp.config.origin).origin);
    if (c.req.header('content-length')) headers.set('content-length', c.req.header('content-length')!);
    let running;
    try {
      running = await cp.pool.ensure(workspace.id, workspace.name, { visitor: mode === 'a' });
    } catch (error) {
      if (error instanceof PoolFull) return c.json({ error: translate(catalog('ui', language(c)), msg('The service is busy. Try again in a moment.')) }, 503, { 'Retry-After': '10' });
      console.error(`CONTROL PLANE: workspace ${workspace.id} did not start: ${(error as Error).stack ?? (error as Error).message}`);
      return c.json({ error: translate(catalog('ui', language(c)), msg('Your workspace could not start. Wait a minute and try again. If it keeps happening, contact the operator.')) }, 502);
    }
    if (mode !== 'a') cp.db.prepare('UPDATE cp_workspaces SET last_seen = ? WHERE id = ? AND coalesce(last_seen, 0) < ?').run(cp.clock(), workspace.id, cp.clock() - 60_000);
    let answer: Response;
    try {
      const hasBody = c.req.method !== 'GET' && c.req.method !== 'HEAD';
      answer = await cp.pool.call(running, mode, c.req.method, (forwardPath ?? url.pathname) + (forwardPath ? '' : url.search), { headers, body: hasBody ? c.req.raw.body : null, signal: c.req.raw.signal });
    } catch (error) {
      console.error(`CONTROL PLANE: workspace ${workspace.id}: ${(error as Error).stack ?? (error as Error).message}`);
      return c.json({ error: translate(catalog('ui', language(c)), msg('The service could not reach your workspace. Try again in a moment.')) }, 502);
    }
    const out = new Headers(answer.headers);
    for (const name of ['set-cookie', 'x-sf-workspace', 'transfer-encoding', 'connection', 'keep-alive']) out.delete(name);
    // A published file shares this address with everyone's sign-in, so it is boxed in here too, whatever the workspace said.
    if (forwardPath) {
      out.set('content-security-policy', FILE_POLICY);
      out.set('x-content-type-options', 'nosniff');
    }
    return new Response(answer.body, { status: answer.status, headers: out });
  });

  void audit; void escapeHtml;
  return { app, table: r.table, fetch: (request: Request) => app.fetch(request) };
}
