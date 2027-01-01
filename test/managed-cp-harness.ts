// A real control plane for tests: a temp root, a random master key, a captured mailbox, and REAL workspace processes.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { NoServerKeys } from '../src/server/managed/keys.ts';
import { createControlPlane } from '../src/server/managed/controlplane/app.ts';
import { loadCpConfig } from '../src/server/managed/controlplane/config.ts';
import { openCpDb } from '../src/server/managed/controlplane/db.ts';
import type { Mailer } from '../src/server/managed/controlplane/mail.ts';
import { WorkerPool } from '../src/server/managed/controlplane/pool.ts';
import { ControlPlane } from '../src/server/managed/controlplane/service.ts';
import { WorkspaceStore } from '../src/server/managed/store.ts';
import { plansFor, UsageMeter } from '../src/server/managed/usage.ts';
import { SoftPasskey } from './soft-passkey.ts';
import { SharedApps } from '../src/server/managed/controlplane/shared-apps.ts';

export const ORIGIN = 'http://cp.localhost:8800';
export const HOST = 'cp.localhost:8800';

export class Mailbox implements Mailer {
  sent: Array<{ to: string; subject: string; text: string }> = [];
  async send(m: { to: string; subject: string; text: string }) { this.sent.push(m); }
  /** The token from the last link sent to an address. */
  tokenFor(to: string): string | null {
    const mail = [...this.sent].reverse().find((m) => m.to === to);
    return mail ? /#([\w-]+)/.exec(mail.text)?.[1] ?? null : null;
  }
}

export const PASSPHRASE = 'correct horse battery staple one';

export async function harness(t: TestContext, extra: Record<string, string> = {}, licensing: import('../src/server/managed/controlplane/licensing.ts').Licensing | null = null, extraAllow: RegExp[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'sf-cp-'));
  const master = randomBytes(32);
  const env = {
    SHOUTFETTI_MODE: 'managed', SHOUTFETTI_CP_ORIGIN: ORIGIN, SHOUTFETTI_MANAGED_ROOT: root, SHOUTFETTI_MANAGED_MASTER_KEY: master.toString('base64'),
    SHOUTFETTI_CP_SIGNUP: 'open', SHOUTFETTI_CP_DEFAULT_PLAN: 'starter', SHOUTFETTI_CP_OPERATORS: 'op@example.com', ...extra,
  };
  const config = loadCpConfig(env);
  const keys = new NoServerKeys();
  const store = new WorkspaceStore(config.root, keys);
  const db = openCpDb(config.root, config.master);
  const meter = new UsageMeter(db, plansFor(config.ownKeys), undefined, config.minMargin);
  let clock = Date.now();
  const mail = new Mailbox();
  const shared = new SharedApps({ db, meter, dir: config.sharedAppsDir === '/run/secrets' ? null : config.sharedAppsDir, caps: config.caps, clock: () => clock, extraAllow });
  const pool: WorkerPool = new WorkerPool(config, {
    publicOrigin: (id) => cp.publicOriginOf(id),
    sharedApps: (id) => shared.publicIdsFor(cp.meter.planOf(id)),
    texting: (id) => cp.textingOf(id),
    serviceKey: (id) => cp.serviceKeyOf(id),
    ownNetwork: (id) => cp.isOperators(id),
    tokenLine: (id) => cp.hasTokenLine(id),
    due: (id, dueAt) => void db.prepare('UPDATE cp_workspaces SET next_due = ? WHERE id = ?').run(dueAt, id),
  }, { clock: () => clock });
  const cp: ControlPlane = new ControlPlane({ db, meter, config, store, pool, shared, licensing, mailer: mail });
  const web = createControlPlane(cp);
  t.after(async () => {
    await pool.stopAll();
    store.closeAll();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const jar = (): Jar => ({ cookie: '' });
  /** A browser: remembers the cookie it was given. */
  type Jar = { cookie: string };
  async function req(path: string, o: { method?: string; jar?: Jar; host?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const method = o.method ?? 'GET';
    const headers: Record<string, string> = { host: o.host ?? HOST, accept: 'application/json', ...(o.headers ?? {}) };
    if (method !== 'GET' && !headers.origin) headers.origin = ORIGIN;
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (o.jar?.cookie) headers.cookie = o.jar.cookie;
    const res = await web.fetch(new Request(`http://${o.host ?? HOST}${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }));
    const set = res.headers.get('set-cookie');
    if (set && o.jar) o.jar.cookie = set.split(';')[0]!;
    return res;
  }
  async function wait(predicate: () => boolean, ms = 3000) {
    for (let waited = 0; !predicate() && waited < ms; waited += 20) await new Promise((r) => setTimeout(r, 20));
  }
  /** Signs a new customer up through the real flow and returns their browser. */
  async function signUp(email: string, o: { setup?: boolean } = {}): Promise<Jar> {
    const r = await req('/cp/api/login', { method: 'POST', body: { email, acceptTerms: true } });
    if (r.status !== 200) throw new Error(`login ${r.status}`);
    await wait(() => mail.tokenFor(email) !== null);
    const j = jar();
    const done = await req('/cp/api/redeem', { method: 'POST', jar: j, body: { token: mail.tokenFor(email) } });
    if (done.status !== 200) throw new Error(`redeem ${done.status}`);
    // A new workspace is empty and waiting for its customer to choose a passphrase. Most tests want one that is open.
    if (o.setup !== false) await protect(j);
    return j;
  }
  /** The customer chooses a passphrase for a new workspace (the same call the app's first-run page makes). */
  async function protect(j: Jar, passphrase = PASSPHRASE) {
    const r = await req('/api/vault/setup', { method: 'POST', jar: j, body: { passphrase, code: '', skip: false } });
    if (r.status !== 200) throw new Error(`setup ${r.status} ${await r.text()}`);
    return (await r.json()) as { recoveryKey: string };
  }
  /** The customer types their passphrase into a locked workspace. */
  async function unlock(j: Jar, passphrase = PASSPHRASE) {
    return req('/api/vault/unlock', { method: 'POST', jar: j, body: { passphrase } });
  }
  /** An operator who opened their link adds a passkey, which opens the operator's view. */
  async function passkey(j: Jar): Promise<SoftPasskey> {
    const key = new SoftPasskey(ORIGIN);
    const asked = await req('/cp/admin/api/passkey/register/options', { method: 'POST', jar: j, body: { code: cp.passkeys.newCode() } });
    const done = await req('/cp/admin/api/passkey/register/verify', { method: 'POST', jar: j, body: { response: key.create((await asked.json()) as { challenge: string }) } });
    if (done.status !== 200) throw new Error(`passkey ${done.status} ${await done.text()}`);
    return key;
  }
  return { passkey, shared, cp, web, req, signUp, protect, unlock, mail, jar, root, master, keys, store, pool, db, meter, config, wait, advance: (ms: number) => { clock += ms; } };
}
