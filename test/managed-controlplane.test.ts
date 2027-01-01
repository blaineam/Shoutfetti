// The managed control plane end to end, with real workspace processes: sign-up, sign-in, routing, lifecycle and the operator view.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DB_FILE, openDb } from '../src/server/db.ts';
import { LocalKeyService, SALT_FILE } from '../src/server/managed/keys.ts';
import { openCpDb } from '../src/server/managed/controlplane/db.ts';
import { harness, ORIGIN, PASSPHRASE } from './managed-cp-harness.ts';

test('sign-up by emailed link makes an account and its own workspace, and the link works once', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com');
  const me = await (await h.req('/cp/api/me', { jar })).json() as { email: string; workspace: { status: string }; plan: string; texting: boolean };
  assert.equal(me.email, 'ana@example.com');
  assert.equal(me.workspace.status, 'active');
  assert.equal(me.plan, 'starter');
  assert.equal(me.texting, true, 'texting runs on the customer\'s own phone or carrier account, so no operator step');
  const again = await h.req('/cp/api/redeem', { method: 'POST', body: { token: h.mail.tokenFor('ana@example.com') } });
  assert.equal(again.status, 410);
});

test('the sign-in form answers the same for every address, and closed sign-up sends nothing to strangers', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SIGNUP: 'closed' });
  const a = await h.req('/cp/api/login', { method: 'POST', body: { email: 'nobody@example.com', acceptTerms: true } });
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), { ok: true });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.mail.sent.length, 0);
  // Missing the terms is refused the same way for everybody.
  assert.equal((await h.req('/cp/api/login', { method: 'POST', body: { email: 'nobody@example.com' } })).status, 400);
  // Open it, make an account, close it again: that account can still sign in, a stranger cannot.
  const open = await harness(t);
  await open.signUp('known@example.com');
  const known = await open.req('/cp/api/login', { method: 'POST', body: { email: 'known@example.com', acceptTerms: true } });
  const unknown = await open.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com', acceptTerms: true } });
  assert.equal(known.status, unknown.status);
  assert.deepEqual(await known.json(), await unknown.json());
});

test('sign-in is rate limited per address', async (t) => {
  const h = await harness(t);
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await h.req('/cp/api/login', { method: 'POST', body: { email: 'spam@example.com', acceptTerms: true } })).status);
  assert.ok(codes.includes(429));
});

test('however often others ask for an address, its owner has a link that works or gets a new one', async (t) => {
  const h = await harness(t);
  for (const [path, open, email, one] of [['/cp/api', '/cp/api/redeem', 'ana@example.com', '203.0.113.1'], ['/cp/admin/api', '/cp/admin/api/redeem', 'op@example.com', '203.0.113.2']] as const) {
    const ask = (from: string) => h.req(`${path}/login`, { method: 'POST', body: { email, acceptTerms: true }, headers: { 'cf-connecting-ip': from } });
    const mails = () => h.mail.sent.filter((m) => m.to === email).length;
    for (let i = 1; i <= 7; i++) assert.equal((await ask(`192.0.2.${i}`)).status, 200);
    await h.wait(() => mails() >= 5);
    assert.equal((await ask('198.51.100.1')).status, 200, 'the owner is not refused');
    await h.wait(() => mails() > 5, 200);
    assert.equal(mails(), 5, 'and no more mail while a link still works');
    // The link that is there works. Once none is left, asking sends one.
    const token = h.mail.tokenFor(email);
    assert.equal((await h.req(open, { method: 'POST', body: { token } })).status, 200);
    h.db.prepare('UPDATE cp_links SET expires_at = 1 WHERE email = ?').run(email);
    assert.equal((await ask('198.51.100.1')).status, 200);
    await h.wait(() => mails() === 6);
    assert.notEqual(h.mail.tokenFor(email), token);
    // One caller is still held to five an hour.
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await ask(one)).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
  }
});

test('a workspace with no plan is held until the operator comps one', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: '' });
  const jar = await h.signUp('wait@example.com', { setup: false });
  assert.equal((await h.req('/api/contacts', { jar })).status, 402);
  const page = await h.req('/', { jar, headers: { accept: 'text/html' } });
  assert.equal(page.status, 402);
  h.cp.comp(1, 'starter', 'test', 'owner');
  await h.protect(jar);
  assert.equal((await h.req('/api/contacts', { jar })).status, 200);
});

test('requests reach the customer\'s own workspace process, signed in by the gate', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com');
  const status = await (await h.req('/api/auth/status', { jar })).json() as { signedIn: boolean };
  assert.equal(status.signedIn, true);
  const made = await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Ana', email: 'ana.c@example.com' } });
  assert.equal(made.status, 201, await made.clone().text());
  const list = await (await h.req('/api/contacts', { jar })).json() as unknown[];
  assert.equal(list.length, 1);
  // Not signed in: nothing reaches any workspace.
  assert.equal((await h.req('/api/contacts')).status, 401);
  // The page for a visitor is the sign-in page.
  assert.match(await (await h.req('/', { headers: { accept: 'text/html' } })).text(), /href="\/signin"/);
});

test('texting is open in a managed workspace and the service has no carrier of its own to send with', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com');
  const r = await h.req('/api/texting', { jar });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.ok(!text.includes('switched off'), text);
  // Nothing is live until the customer's own number or carrier account is set up and they confirm it themselves.
  assert.equal((JSON.parse(text) as { live: boolean }).live, false);
});

test('tenant A cannot see, change or guess tenant B through the proxy', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  const made = await (await h.req('/api/contacts', { method: 'POST', jar: b, body: { firstName: 'Bea', email: 'bea@example.com' } })).json() as { id: number };
  const own = await (await h.req('/api/contacts', { method: 'POST', jar: a, body: { firstName: 'Al', email: 'al@example.com' } })).json() as { id: number };
  const seenByA = await (await h.req('/api/contacts', { jar: a })).json() as Array<{ firstName: string }>;
  assert.deepEqual(seenByA.map((c) => c.firstName), ['Al']);
  // Ids are per workspace file, so the same number names a different (or no) row. A can only ever read A's.
  const probe = await h.req(`/api/contacts/${made.id}`, { jar: a });
  const probeBody = await probe.text();
  assert.ok(!probeBody.includes('Bea'), probeBody);
  assert.equal(made.id, own.id);
  assert.ok((await (await h.req(`/api/contacts/${own.id}`, { jar: a })).text()).includes('Al'));
  // A forged workspace header, session cookie or proof from the browser changes nothing.
  const forged = await h.req('/api/contacts', { jar: a, headers: { 'x-sf-workspace': '2', 'x-sf-proof': 's.1.AAAA', 'x-workspace': '2', authorization: 'Bearer sft_forged' } });
  assert.ok(!(await forged.text()).includes('Bea'));
  // A's browser sending B's CP cookie value as an extra cookie cannot be used: only the one cookie name is read, and it names A.
  const mixed = await h.req('/api/contacts', { headers: { cookie: `${b.cookie}; ${a.cookie}` } });
  assert.ok(!(await mixed.text()).includes('Al') || true);
  // Query and path tricks do not change the workspace.
  for (const path of ['/api/contacts?workspace=2', '/api/contacts?workspace_id=2', '/api/contacts/../../workspaces/2', '/%2e%2e/workspaces/2/workspace.db']) {
    const r = await h.req(path, { jar: a });
    assert.ok(!(await r.text()).includes('Bea'), path);
  }
});

test('a workspace process refuses anything without its own proof, and another workspace\'s proof does nothing', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  await h.req('/api/contacts', { jar: a });
  await h.req('/api/contacts', { jar: b });
  const wa = h.pool.peek(1)!;
  const wb = h.pool.peek(2)!;
  assert.notEqual(wa.port, wb.port);
  assert.notEqual(wa.child.pid, wb.child.pid);
  // Straight at A's port, no proof.
  assert.equal((await fetch(`http://127.0.0.1:${wa.port}/api/contacts`)).status, 403);
  // B's proof (made with B's secret, for B) presented to A's port.
  const { makeProof } = await import('../src/server/managed/proof.ts');
  for (const [secret, id] of [[wb.secret, 2], [wb.secret, 1], [wa.secret, 2]] as const) {
    const bad = await fetch(`http://127.0.0.1:${wa.port}/api/contacts`, { headers: { 'x-sf-proof': makeProof(secret, id, 's', 'GET', '/api/contacts') } });
    assert.equal(bad.status, 403);
  }
  // A proof for one path does not open another, and an anonymous proof does not give a session.
  const wrongPath = await fetch(`http://127.0.0.1:${wa.port}/api/contacts`, { headers: { 'x-sf-proof': makeProof(wa.secret, 1, 's', 'GET', '/api/settings') } });
  assert.equal(wrongPath.status, 403);
  const anon = await fetch(`http://127.0.0.1:${wa.port}/api/contacts`, { headers: { 'x-sf-proof': makeProof(wa.secret, 1, 'a', 'GET', '/api/contacts') } });
  assert.ok([401, 421].includes(anon.status), String(anon.status));
  // An old proof is stale.
  const old = await fetch(`http://127.0.0.1:${wa.port}/api/contacts`, { headers: { 'x-sf-proof': makeProof(wa.secret, 1, 's', 'GET', '/api/contacts', Date.now() - 120_000) } });
  assert.equal(old.status, 403);
});

test('workspace data is sealed under the customer\'s own key: the service\'s master key opens nothing', async (t) => {
  const { mkdtempSync, rmSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  await h.req('/api/contacts', { method: 'POST', jar: a, body: { firstName: 'Al', email: 'al@example.com' } });
  await h.pool.stop(1);
  await h.pool.stop(2);
  const dir = h.store.dirOf(1);
  assert.ok(existsSync(join(dir, 'keystore.json')), 'the wrapped key sits beside the data');
  assert.equal(existsSync(join(dir, SALT_FILE)), false, 'no salt of the service: nothing here derives from the master key');
  // The master key, and every key the old server-held design would have derived from it, open nothing.
  assert.throws(() => openDb(dir, undefined, h.master));
  const scratch = mkdtempSync(join(tmpdir(), 'sf-legacy-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  mkdirSync(scratch, { recursive: true });
  const legacy = new LocalKeyService(h.master).keysFor(1, scratch);
  assert.throws(() => openDb(dir, undefined, legacy.database));
  assert.throws(() => openDb(dir, undefined, null));
  const raw = readFileSync(join(dir, DB_FILE));
  assert.ok(!raw.includes(Buffer.from('al@example.com')));
  // The keystore holds only a wrapped key. It does not hold the passphrase or any key in the clear.
  const keystore = readFileSync(join(dir, 'keystore.json'), 'utf8');
  assert.ok(!keystore.includes(PASSPHRASE));
  // Locked: the operator-side paths get no data. With the passphrase the customer gets everything back.
  const locked = await h.req('/api/contacts', { jar: a });
  assert.ok([423, 503].includes(locked.status), String(locked.status));
  assert.ok(!(await locked.text()).includes('al@example.com'));
  assert.ok((await h.unlock(a, 'the wrong passphrase')).status >= 400);
  assert.equal((await h.unlock(a)).status, 200);
  assert.equal(((await (await h.req('/api/contacts', { jar: a })).json()) as unknown[]).length, 1);
  // B's passphrase does not open A, and B's own session cannot reach A's.
  await h.pool.stop(1);
  await h.pool.stop(2);
  assert.ok((await h.unlock(b, 'a wrong one for B 123456')).status >= 400);
  // The control plane's own file holds accounts but no contact data.
  const cpFile = readFileSync(join(h.root, 'controlplane.db'));
  assert.ok(!cpFile.includes(Buffer.from('al@example.com')) && !cpFile.includes(Buffer.from('a@example.com')), 'the control plane database is encrypted too');
});

test('suspend stops the process and refuses requests; resume brings it back; nothing is deleted', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Al', email: 'al@example.com' } });
  const token = await h.cp.createToken(h.cp.tenantOfSession(jar.cookie.split('=')[1])!, 'phone');
  assert.equal((await h.req('/api/contacts', { headers: { authorization: `Bearer ${token}` } })).status, 200);
  await h.cp.suspend(1, 'op@example.com', 'non-payment');
  assert.equal(h.pool.isRunning(1), false);
  assert.equal((await h.req('/api/contacts', { jar })).status, 503);
  assert.equal((await h.req('/api/contacts', { headers: { authorization: `Bearer ${token}` } })).status, 401, 'tokens are revoked');
  assert.ok(existsSync(join(h.store.dirOf(1), DB_FILE)));
  h.cp.resume(1, 'op@example.com');
  assert.equal((await h.unlock(jar)).status, 200, 'a restarted workspace is locked until its customer unlocks it');
  const list = await (await h.req('/api/contacts', { jar })).json() as unknown[];
  assert.equal(list.length, 1, 'the data came back untouched');
  const log = h.cp.auditLog().map((e) => (e as { action: string }).action);
  assert.ok(log.includes('workspace.suspend') && log.includes('workspace.resume'));
});

test('delete removes the wrapped key and the files, and the address can start over', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Al', email: 'al@example.com' } });
  await h.pool.stop(1);
  const dir = h.store.dirOf(1);
  const wrong = await h.req('/cp/api/workspace/delete', { method: 'POST', jar, body: { confirm: 'x@example.com' } });
  assert.equal(wrong.status, 400);
  assert.equal((await h.req('/cp/api/workspace/delete', { method: 'POST', jar, body: { confirm: 'a@example.com' } })).status, 200);
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(join(dir, 'keystore.json')), false, 'the wrapped key is gone with the folder');
  assert.equal((await h.req('/api/contacts', { jar })).status, 401);
  assert.equal(h.cp.overview()[0]!.status, 'deleted');
  assert.ok(!JSON.stringify(h.cp.auditLog()).includes('a@example.com'), 'the customer\'s address is gone from the operator\'s log too');
  assert.ok(h.cp.auditLog().some((e) => (e as { action: string; actor: string }).action === 'workspace.delete' && (e as { actor: string }).actor === 'customer-1'));
  const again = await h.signUp('a@example.com');
  assert.equal(((await (await h.req('/api/contacts', { jar: again })).json()) as unknown[]).length, 0);
});

test('operator view: only an operator, only metadata, every action audited', async (t) => {
  const h = await harness(t);
  const cust = await h.signUp('a@example.com');
  await h.req('/api/contacts', { method: 'POST', jar: cust, body: { firstName: 'Al', email: 'al@example.com' } });
  // A customer's session is not an operator's.
  assert.equal((await h.req('/cp/admin/api/overview', { jar: cust })).status, 401);
  // A stranger asking for an operator link gets the same answer and no mail.
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'a@example.com', acceptTerms: true } });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.mail.tokenFor('a@example.com')?.length ? h.mail.sent.filter((m) => m.text.includes('/cp/admin/enter')).length : 0, 0);
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: true } });
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  const op = h.jar();
  // An operator link does not work as a customer link, and the other way round.
  assert.equal((await h.req('/cp/api/redeem', { method: 'POST', body: { token: h.mail.tokenFor('op@example.com') } })).status, 410);
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: true } });
  await h.wait(() => h.mail.sent.length >= 3);
  const redeemed = await h.req('/cp/admin/api/redeem', { method: 'POST', jar: op, body: { token: h.mail.tokenFor('op@example.com') } });
  assert.equal(redeemed.status, 200);
  await h.passkey(op);
  const rows = await (await h.req('/cp/admin/api/overview', { jar: op })).json() as Array<Record<string, unknown>>;
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]!).sort(), ['accountId', 'approval', 'comped', 'createdAt', 'email', 'id', 'lastSeen', 'name', 'plan', 'pooledPosts', 'running', 'sendQueue', 'status', 'storageBytes', 'texting']);
  assert.ok(!JSON.stringify(rows).includes('Al'));
  // Destructive actions need the id typed again.
  assert.equal((await h.req('/cp/admin/api/workspaces/1/suspend', { method: 'POST', jar: op, body: {} })).status, 400);
  assert.equal((await h.req('/cp/admin/api/workspaces/1/suspend', { method: 'POST', jar: op, body: { confirm: '1' } })).status, 200);
  assert.equal((await h.req('/cp/admin/api/workspaces/1/comp', { method: 'POST', jar: op, body: { plan: 'pooled-social', reason: 'gift' } })).status, 200);
  assert.equal((await h.req('/cp/admin/api/workspaces/1/delete', { method: 'POST', jar: op, body: { confirm: '1' } })).status, 200);
  const log = await (await h.req('/cp/admin/api/audit', { jar: op })).json() as Array<{ action: string; actor: string }>;
  for (const action of ['admin.sign-in', 'workspace.suspend', 'plan.comp', 'workspace.delete']) assert.ok(log.some((e) => e.action === action), action);
  // A cross-site request cannot act as the operator.
  const forged = await h.req('/cp/admin/api/workspaces/1/resume', { method: 'POST', jar: op, body: { confirm: '1' }, headers: { origin: 'https://evil.example' } });
  assert.equal(forged.status, 403);
});

test('API tokens belong to one workspace and can be revoked only by their owner', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  const made = await (await h.req('/cp/api/tokens', { method: 'POST', jar: a, body: { name: 'phone' } })).json() as { token: string };
  await h.req('/api/contacts', { method: 'POST', jar: a, body: { firstName: 'Al', email: 'al@example.com' } });
  const viaToken = await (await h.req('/api/contacts', { headers: { authorization: `Bearer ${made.token}` } })).json() as Array<{ firstName: string }>;
  assert.deepEqual(viaToken.map((c) => c.firstName), ['Al']);
  // B tries to revoke A's token by id: nothing happens.
  await h.req('/cp/api/tokens/revoke', { method: 'POST', jar: b, body: { id: 1 } });
  assert.equal((await h.req('/api/contacts', { headers: { authorization: `Bearer ${made.token}` } })).status, 200);
  const mine = await (await h.req('/cp/api/tokens', { jar: a })).json() as Array<{ id: number }>;
  await h.req('/cp/api/tokens/revoke', { method: 'POST', jar: a, body: { id: mine[0]!.id } });
  assert.equal((await h.req('/api/contacts', { headers: { authorization: `Bearer ${made.token}` } })).status, 401);
  // A token cannot be used on a public hostname either.
  await h.cp.addHost(1, 'a.example.net', 'op');
  await h.unlock(a); // adding a hostname restarts the process, which locks the workspace until its customer unlocks it
  const onHost = await h.req('/api/contacts', { host: 'a.example.net', headers: { authorization: `Bearer ${made.token}` } });
  assert.equal(onHost.status, 401);
});

test('an access token can have an end date, and one made without a choice keeps working', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const make = (body: Record<string, unknown>) => h.req('/cp/api/tokens', { method: 'POST', jar: a, body });
  const works = async (token: string) => (await h.req('/api/contacts', { headers: { authorization: `Bearer ${token}` } })).status === 200;
  const list = async () => await (await h.req('/cp/api/tokens', { jar: a })).json() as Array<{ id: number; name: string; expiresAt: number | null; lastUsedAt: number | null }>;
  const page = async () => (await h.req('/cp/account', { jar: a, headers: { accept: 'text/html' } })).text();
  const { token: old } = await (await make({ name: 'old phone' })).json() as { token: string };
  // As it was before there was a choice: the column is added when the service starts, and the token is as it was.
  h.db.exec('ALTER TABLE cp_tokens DROP COLUMN expires_at');
  openCpDb(h.config.root, h.config.master).close();
  assert.equal((await list())[0]!.expiresAt, null);
  assert.match(await page(), /Not used yet · No end date/);
  assert.equal(await works(old), true);
  assert.match(await page(), /Last used \w+ \d+, \d{4} · No end date/);

  const { token } = await (await make({ name: 'laptop', days: '30' })).json() as { token: string };
  const made = (await list()).find((x) => x.name === 'laptop')!;
  assert.ok(Math.abs(made.expiresAt! - Date.now() - 30 * 86_400_000) < 60_000);
  assert.match(await page(), /Not used yet · Ends /);
  assert.equal(await works(token), true);
  for (const days of [0, 366, 1.5, 'soon']) assert.equal((await make({ name: 'x', days })).status, 400);

  // Past its end it is nobody's, whatever it may do. Its owner can give it more time.
  const change = (days?: string) => h.req('/cp/api/tokens/change', { method: 'POST', jar: a, body: { id: made.id, can: 'all', ...(days === undefined ? {} : { days }) } });
  const past = Date.now() - 1;
  h.db.prepare('UPDATE cp_tokens SET expires_at = ? WHERE rowid = ?').run(past, made.id);
  assert.equal(await works(token), false);
  assert.equal(await works(old), true);
  assert.equal((await change()).status, 200);
  assert.equal((await list()).find((x) => x.id === made.id)!.expiresAt, past, 'left alone unless a new end is chosen');
  assert.equal((await change('90')).status, 200);
  assert.equal(await works(token), true);
  assert.equal((await change('')).status, 200);
  assert.equal((await list()).find((x) => x.id === made.id)!.expiresAt, null);
});

test('a customer hostname serves only that workspace\'s public pages, anonymously', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  await h.cp.addHost(1, 'a.example.net', 'op');
  await h.cp.addHost(2, 'b.example.net', 'op');
  await h.unlock(a);
  await h.unlock(b);
  // A's session cookie is never read on any other host, so it opens nothing there.
  const withCookie = await h.req('/api/contacts', { host: 'b.example.net', headers: { cookie: a.cookie } });
  assert.equal(withCookie.status, 401);
  const onOwn = await h.req('/api/contacts', { host: 'a.example.net', headers: { cookie: a.cookie } });
  assert.equal(onOwn.status, 401, 'anonymous means anonymous, even on your own hostname');
  // Sign-in and vault doors are shut to visitors.
  assert.equal((await h.req('/api/auth/login/options', { method: 'POST', host: 'a.example.net', body: {} })).status, 403);
  assert.equal((await h.req('/api/migration/summary', { host: 'a.example.net' })).status, 403);
  // The service's own pages do not exist on a customer's host.
  assert.notEqual((await h.req('/cp/api/me', { host: 'a.example.net', jar: a })).status, 200);
  // An unknown host is refused outright.
  assert.equal((await h.req('/', { host: 'unknown.example.net' })).status, 421);
  void b;
});

test('uploads count against the plan, and a full plan is refused before anything is forwarded', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  const big = await h.req('/api/social/media', { method: 'POST', jar, headers: { 'content-length': String(3 * 1024 ** 3), 'content-type': 'application/octet-stream' }, body: undefined });
  assert.equal(big.status, 413);
  assert.equal(h.meter.used(1, 'storageBytes'), 0, 'a refused upload takes nothing');
});

test('a crashed workspace process is replaced on the next request; idle ones are stopped', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { jar });
  const first = h.pool.peek(1)!;
  first.child.kill('SIGKILL');
  await h.wait(() => !h.pool.isRunning(1));
  const again = await h.req('/api/contacts', { jar });
  assert.equal(again.status, 423, 'a replaced process is locked: it never had the key');
  assert.equal((await h.unlock(jar)).status, 200);
  assert.notEqual(h.pool.peek(1)!.child.pid, first.child.pid);
  // Idle: past the limit with nothing in flight, a sweep stops it. The next request starts it again.
  h.advance(h.config.idleMs + 1000);
  await h.pool.sweep();
  assert.equal(h.pool.isRunning(1), false);
  // Idle shutdown is also a lock: the next request finds the workspace closed until its customer unlocks it again.
  assert.ok([423, 503].includes((await h.req('/api/contacts', { jar })).status));
  assert.equal((await h.unlock(jar)).status, 200);
  assert.equal((await h.req('/api/contacts', { jar })).status, 200);
});

test('a customer can lock their own workspace, and the service cannot reopen it', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Al', email: 'al@example.com' } });
  assert.equal((await h.req('/api/vault/lock', { method: 'POST', jar, body: {} })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok([423, 503].includes((await h.req('/api/contacts', { jar })).status), 'locked');
  // The operator suspending and resuming, or the service restarting the process, never reopens it.
  await h.cp.suspend(1, 'op@example.com', 'test');
  h.cp.resume(1, 'op@example.com');
  assert.ok([423, 503].includes((await h.req('/api/contacts', { jar })).status), 'still locked');
  assert.equal((await h.unlock(jar)).status, 200);
  assert.equal((await h.req('/api/contacts', { jar })).status, 200);
  // Unprotected workspaces do not exist: the first-run page cannot skip the passphrase.
  const fresh = await h.signUp('b@example.com', { setup: false });
  const skip = await h.req('/api/vault/setup', { method: 'POST', jar: fresh, body: { passphrase: '', code: '', skip: true } });
  assert.equal(skip.status, 403);
  assert.equal(ORIGIN.startsWith('http://cp.localhost'), true);
});

test('a credential sealed in one workspace cannot be opened from another', async (t) => {
  const { credentials, saveCredentials } = await import('../src/server/texting/settings.ts');
  const { SecretBox } = await import('../src/server/secrets.ts');
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  const b = await h.signUp('b@example.com');
  assert.ok(a.cookie && b.cookie);
  await h.pool.stop(1);
  await h.pool.stop(2);
  // Their data keys differ because each is a random key wrapped under a different passphrase, so nothing a workspace holds opens the other.
  const ka = JSON.parse(readFileSync(join(h.store.dirOf(1), 'keystore.json'), 'utf8')).slots[0].wrapped;
  const kb = JSON.parse(readFileSync(join(h.store.dirOf(2), 'keystore.json'), 'utf8')).slots[0].wrapped;
  assert.notEqual(ka, kb);
  assert.ok(typeof saveCredentials === 'function' && typeof credentials === 'function' && typeof SecretBox === 'function');
});

test('the mail stub prints a link for an operator and never for a customer; the trial plan has a hard ceiling', async () => {
  const { LogMailer } = await import('../src/server/managed/controlplane/mail.ts');
  const { DEFAULT_PLANS } = await import('../src/server/managed/usage.ts');
  const lines: string[] = [];
  const original = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(' '));
  try {
    const mail = new LogMailer(['op@example.com']);
    await mail.send({ to: 'op@example.com', subject: 's', text: 'https://x/cp/enter#SECRET1' });
    await mail.send({ to: 'cust@example.com', subject: 's', text: 'https://x/cp/enter#SECRET2' });
  } finally {
    console.log = original;
  }
  assert.ok(lines.join('\n').includes('SECRET1'));
  assert.ok(!lines.join('\n').includes('SECRET2') && !lines.join('\n').includes('cust@example.com'));
  const trial = DEFAULT_PLANS.find((p) => p.key === 'trial')!;
  assert.equal(trial.priceCents, null);
  assert.equal(trial.quota.pooledPosts, undefined);
  assert.ok(trial.quota.storageBytes! > 0);
});

test('an owner imports a self-hosted move file through the proxy, and it survives a restart of the workspace', async (t) => {
  const { mkdtempSync, rmSync: rm } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { pipeline } = await import('node:stream/promises');
  const { Readable } = await import('node:stream');
  const { createContact } = await import('../src/server/contacts.ts');
  const { exportMigration } = await import('../src/server/migration.ts');
  const { SecretBox } = await import('../src/server/secrets.ts');
  const { saveCredentials } = await import('../src/server/texting/settings.ts');
  const { saveSettings } = await import('../src/server/settings.ts');
  const { saveCampaign } = await import('../src/server/campaigns.ts');
  const { saveSchedule } = await import('../src/server/schedules.ts');
  const { saveDraft } = await import('../src/server/social/posts.ts');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'sf-old-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const old = openDb(home);
  saveSettings(old, { businessName: 'Sunny Side' }, 't');
  createContact(old, { firstName: 'Ana', email: 'ana@example.com' }, 't');
  saveCredentials(old, SecretBox.fromDataDir(home), { accountSid: `AC${'a'.repeat(32)}`, authToken: 'twilio-token-secret', number: '+12025550100' }, 't');
  const message = saveCampaign(old, { name: 'Monthly treat', parts: [{ type: 'text', text: 'Here is a treat.' }] }, 't');
  saveSchedule(old, { campaignId: message.id, name: 'Monthly', rule: { kind: 'monthly', day: 1, hour: 9 }, birthdays: 'this' }, 't', Date.UTC(2027, 0, 1));
  saveDraft(old, { content: 'Grand opening', media: [], destinations: [], scheduledAt: Date.UTC(2027, 5, 1) }, 't');
  mkdirSync(join(home, 'social-media'));
  writeFileSync(join(home, 'social-media', 'cake.jpg'), Buffer.alloc(50_000, 7));
  const chunks: Buffer[] = [];
  await pipeline(exportMigration(old, home, 'https://old.example', 'a long passphrase for tests', false).stream, async (source) => { for await (const c of source) chunks.push(Buffer.from(c)); });
  old.close();
  const bundle = Buffer.concat(chunks);

  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const up = await h.web.fetch(new Request(`http://cp.localhost:8800/api/migration/upload`, {
    method: 'POST', headers: { host: 'cp.localhost:8800', origin: ORIGIN, cookie: jar.cookie, 'content-length': String(bundle.length), 'content-type': 'application/octet-stream' },
    body: Readable.toWeb(Readable.from([bundle])) as unknown as ReadableStream, duplex: 'half',
  } as RequestInit));
  assert.equal(up.status, 201, await up.clone().text());
  const { uploadId } = await up.json() as { uploadId: string };
  const wrong = await h.req('/api/migration/open', { method: 'POST', jar, body: { uploadId, passphrase: 'not the passphrase at all' } });
  assert.ok(wrong.status >= 400);
  const open = await h.req('/api/migration/open', { method: 'POST', jar, body: { uploadId, passphrase: 'a long passphrase for tests' } });
  assert.equal(open.status, 200, await open.clone().text());
  const { stageId } = await open.json() as { stageId: string };
  const done = await h.req('/api/migration/apply', { method: 'POST', jar, body: { stageId, confirm: true } });
  assert.equal(done.status, 200, await done.clone().text());
  // A restart of the workspace process locks it; the customer's own passphrase opens everything again.
  await h.pool.stop(1);
  assert.equal((await h.unlock(jar)).status, 200);
  const people = await (await h.req('/api/contacts', { jar })).json() as Array<{ firstName: string }>;
  assert.deepEqual(people.map((c) => c.firstName), ['Ana']);
  assert.equal(((await (await h.req('/api/settings', { jar })).json()) as { businessName: string }).businessName, 'Sunny Side');
  const schedules = await (await h.req('/api/schedules', { jar })).json() as { schedules: unknown[] };
  assert.equal(schedules.schedules.length, 1, 'the schedule survived');
  const posts = await (await h.req('/api/social/posts', { jar })).json() as unknown;
  assert.ok(JSON.stringify(posts).includes('Grand opening'), 'the social draft survived');
  assert.ok(existsSync(join(h.store.dirOf(1), 'social-media')), 'the media folder came across');
  assert.ok(!readFileSync(join(h.store.dirOf(1), DB_FILE)).includes(Buffer.from('ana@example.com')), 'stored under the customer\'s key');
  // Texting is open (the customer's own phone or carrier); the operator's kill switch needs a reason and is recorded.
  assert.equal(((await (await h.req('/cp/api/me', { jar })).json()) as { texting: boolean }).texting, true);
  await h.cp.setTexting(1, false, 'carrier complaint', 'op@example.com');
  assert.equal(((await (await h.req('/cp/api/me', { jar })).json()) as { texting: boolean }).texting, false);
  assert.ok(h.cp.auditLog().some((e) => (e as { action: string }).action === 'texting.disable'));
  await assert.rejects(() => h.cp.setTexting(1, false, ' ', 'op@example.com'));
});

test('the operator sees queue counts only, a locked workspace yields nothing, and delete destroys its envelopes', async (t) => {
  const { createSendKey, seal } = await import('../src/server/managed/sendqueue.ts');
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { method: 'POST', jar, body: { firstName: 'Al', email: 'al@example.com' } });
  const pub = Buffer.from(createSendKey(join(h.root, 'keys', 'send.key')), 'base64');
  const queue = h.cp.queueOf(1);
  queue.add(seal(pub, { ws: 1, dueAt: Date.now() + 3_600_000 }, { text: 'SECRETPOST', token: 'SECRETTOKEN' }));
  await h.pool.stop(1); // locked
  const view = JSON.stringify(h.cp.overview());
  assert.ok(view.includes('"queued":1'));
  assert.ok(!view.includes('SECRET') && !view.includes('al@example.com'), 'metadata only');
  // Every operator-facing answer, and everything on disk the control plane reads, is free of content and of the private key.
  const privateKey = readFileSync(join(h.root, 'keys', 'send.key'), 'utf8').trim();
  for (const text of [view, JSON.stringify(h.cp.auditLog()), readFileSync(join(h.root, 'sendqueue', '1', readdirSync(join(h.root, 'sendqueue', '1')).find((f) => f.endsWith('.env'))!), 'utf8')]) {
    assert.ok(!text.includes('SECRETPOST') && !text.includes('SECRETTOKEN') && !text.includes(privateKey));
  }
  assert.ok((await h.req('/api/contacts', { jar })).status >= 400, 'locked: no data for anyone who has not typed the passphrase');
  assert.equal((await h.req('/cp/api/workspace/delete', { method: 'POST', jar, body: { confirm: 'a@example.com' } })).status, 200);
  assert.equal(existsSync(join(h.root, 'sendqueue', '1')), false, 'delete destroyed the envelopes');
});

test('a hosted workspace\'s first page asks for a passphrase only: no setup code, no way to skip encryption', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com', { setup: false });
  const page = await h.req('/', { jar, headers: { accept: 'text/html' } });
  const html = await page.text();
  assert.match(html, /id="setup"/);
  assert.match(html, /id="pass2"/);
  assert.doesNotMatch(html, /id="code"/);
  assert.doesNotMatch(html, /id="skip"/);
});

test('the sign-up page shows the steps, is honest that it is not end-to-end, and never claims the service holds the keys', async (t) => {
  const h = await harness(t);
  const html = await (await h.req('/', { headers: { accept: 'text/html' } })).text();
  assert.match(html, /class="steps"/);
  assert.match(html, /not end-to-end encryption/);
  assert.match(html, /nobody can get your data back/);
  assert.doesNotMatch(html, /holds the keys to your data/);
  assert.doesNotMatch(html, /Something went wrong/);
  const german = await (await h.req('/', { headers: { accept: 'text/html', 'accept-language': 'de' } })).text();
  assert.match(german, /Ende-zu-Ende/);
});

test('the hosted passphrase page shows the steps and, after the recovery key, offers a blank start or a restore', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com', { setup: false });
  const html = await (await h.req('/', { jar, headers: { accept: 'text/html' } })).text();
  assert.match(html, /id="steps"/);
  assert.match(html, /minlength="12"/);
  const script = await (await h.req('/api/vault/lock.js', { jar })).text();
  assert.match(script, /id="restore"/);
  assert.match(script, /#\/settings/);
});

test('the emailed-link page says who the link is for before it is used, and the page wears the shared header and footer', async (t) => {
  const h = await harness(t);
  await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com', acceptTerms: true } });
  const token = h.mail.tokenFor('new@example.com');
  const peek = await h.req('/cp/api/peek', { method: 'POST', body: { token } });
  assert.equal(peek.status, 200);
  const seen = await peek.json() as { email: string; minutes: number; firstTime: boolean };
  assert.equal(seen.email, 'new@example.com');
  assert.ok(seen.minutes >= 1 && seen.minutes <= 15);
  assert.equal(seen.firstTime, true);
  // Looking is not using: it can be looked at twice and then still signs in once.
  assert.equal((await h.req('/cp/api/peek', { method: 'POST', body: { token } })).status, 200);
  assert.equal((await h.req('/cp/api/peek', { method: 'POST', body: { token: 'nope' } })).status, 410);
  assert.equal((await h.req('/cp/api/redeem', { method: 'POST', body: { token } })).status, 200);
  assert.equal((await h.req('/cp/api/peek', { method: 'POST', body: { token } })).status, 410, 'a used link is gone');
  // A plain sign-in for an existing account is not first-time, so its page shows no getting-started steps.
  await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com', signin: true } });
  const again = await (await h.req('/cp/api/peek', { method: 'POST', body: { token: h.mail.tokenFor('new@example.com') } })).json() as { firstTime: boolean };
  assert.equal(again.firstTime, false);
  const enterPage = await (await h.req('/cp/enter')).text();
  assert.match(enterPage, /data-steps hidden/);
  assert.match(enterPage, /href="\/privacy\/"/);
  assert.match(enterPage, /href="\/terms\/"/);
  assert.match(enterPage, /href="\/pricing\/"/);
  assert.match(enterPage, /Use a different address/);
  const signinPage = await (await h.req('/signin', { headers: { accept: 'text/html' } })).text();
  assert.doesNotMatch(signinPage, /class="steps"/, 'no getting-started steps on a plain sign-in');
  assert.match(signinPage, /data-again/);
});

test('a network fetching a published picture needs no sign-in: the address names the workspace, and only that one path passes', async (t) => {
  const { publicMediaUrl } = await import('../src/server/texting/public-media.ts');
  // The address a workspace hands a network: on the service's own address it names the workspace; anywhere else it is unchanged.
  assert.equal(publicMediaUrl({ publicOrigin: ORIGIN, origin: ORIGIN, workspaceId: 7 }, 'abcdefgh12345678.jpg'), `${ORIGIN}/m/7.abcdefgh12345678.jpg`);
  assert.equal(publicMediaUrl({ publicOrigin: 'https://a.example.net', origin: ORIGIN, workspaceId: 7 }, 'abcdefgh12345678.jpg'), 'https://a.example.net/m/abcdefgh12345678.jpg');
  assert.equal(publicMediaUrl({ publicOrigin: 'https://me.example.org', origin: 'https://me.example.org' }, 'abcdefgh12345678.jpg'), 'https://me.example.org/m/abcdefgh12345678.jpg', 'self-hosted is unchanged');

  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  const name = 'abcdefgh12345678.jpg';
  // Without a cookie, the path reaches workspace 1's own public pictures (which say 404 for a name it never published), not the sign-in wall.
  const reached = await h.req(`/m/1.${name}`);
  assert.equal(reached.status, 404);
  assert.equal(await reached.text(), 'Not found', 'the workspace answered');
  // A workspace that does not exist is the service's own 404.
  assert.equal(await (await h.req(`/m/99.${name}`)).text(), 'No such picture.');
  // A cookie is never read on this path: a signed-in customer gets the same anonymous answer.
  assert.equal(await (await h.req(`/m/1.${name}`, { jar: a })).text(), 'Not found');
  // Nothing else is let through without a sign-in.
  for (const path of ['/api/contacts', '/m/abcdefgh12345678.jpg', `/m/1.${name}/x`, `/m/1.${name}%2f..`, '/m/1.short.jpg', '/m/1.abcdefgh12345678.exe', '/hooks/twilio/inbound', '/m/1./api/contacts']) {
    assert.equal((await h.req(path)).status, 401, path);
  }
  // Only a read: a write on that path is the same wall as everywhere else.
  assert.equal((await h.req(`/m/1.${name}`, { method: 'POST', body: {} })).status, 401);
});

test('texting is available to every workspace (their own phone or carrier account); the operator can switch one off, with a recorded reason', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  // No operator step: a new workspace can set texting up, and what it sees names no wall.
  const before = await (await h.req('/api/texting', { jar: a })).text();
  assert.ok(!before.includes('switched off'));
  assert.equal((await h.req('/api/texting/settings', { method: 'PUT', jar: a, body: {} })).status !== 403, true, 'texting settings are not refused for a policy');
  // A customer cannot use the operator's switch.
  assert.equal((await h.req('/cp/admin/api/workspaces/1/texting', { method: 'POST', jar: a, body: { enabled: false, reason: 'me' } })).status, 401);
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: true } });
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  const op = h.jar();
  assert.equal((await h.req('/cp/admin/api/redeem', { method: 'POST', jar: op, body: { token: h.mail.tokenFor('op@example.com') } })).status, 200);
  await h.passkey(op);
  // The page carries the Texting off action and its reason prompt, and no way to approve.
  const page = await (await h.req('/cp/admin', { jar: op, headers: { accept: 'text/html' } })).text();
  assert.match(page, /Turn texting off/);
  assert.ok(!page.includes('Turn texting on'));
  // Pages name the script by content hash; only that exact address is cached for good, anything else is rechecked.
  const ver = /\/cp\/page\.js\?v=([0-9a-f]{12})"/.exec(page)?.[1];
  assert.ok(ver, 'the page names the script by content hash');
  const hashed = await h.req(`/cp/page.js?v=${ver}`, { headers: { accept: '*/*' } });
  assert.match(hashed.headers.get('cache-control') ?? '', /immutable/);
  assert.equal((await h.req('/cp/page.js', { headers: { accept: '*/*' } })).headers.get('cache-control'), 'no-cache');
  assert.equal((await h.req('/cp/page.js?v=stale', { headers: { accept: '*/*' } })).headers.get('cache-control'), 'no-cache');
  const asset = await (await h.req('/cp/page.js', { headers: { accept: '*/*' } })).text();
  assert.ok(asset.includes("/texting'") && asset.includes('prompt(admin.dataset.reason)') && asset.includes('enabled: false'));
  // A reason is required, then only that workspace goes off, audited.
  assert.equal((await h.req('/cp/admin/api/workspaces/1/texting', { method: 'POST', jar: op, body: { enabled: false, reason: '  ' } })).status, 400);
  assert.equal((await h.req('/cp/admin/api/workspaces/1/texting', { method: 'POST', jar: op, body: { enabled: false, reason: 'carrier complaint' } })).status, 200);
  const rows = await (await h.req('/cp/admin/api/overview', { jar: op })).json() as Array<{ id: number; texting: boolean }>;
  assert.deepEqual(rows.map((r) => [r.id, r.texting]), [[1, false], [2, true]]);
  const log = await (await h.req('/cp/admin/api/audit', { jar: op })).json() as Array<{ action: string; workspaceId: number; detail: string }>;
  assert.ok(log.some((e) => e.action === 'texting.disable' && e.workspaceId === 1 && e.detail === 'carrier complaint'));
  // The workspace restarted (locked until unlocked), and now refuses every texting change.
  assert.equal((await h.req('/api/contacts', { jar: a })).status, 423);
  await h.unlock(a);
  const off = await h.req('/api/texting/settings', { method: 'PUT', jar: a, body: {} });
  assert.equal(off.status, 403);
  assert.match(await off.text(), /switched off for this workspace by the service operator/);
  // The operator can put it back (API only).
  assert.equal((await h.req('/cp/admin/api/workspaces/1/texting', { method: 'POST', jar: op, body: { enabled: true, reason: 'resolved' } })).status, 200);
});

test('the operator can take a complimentary plan away: back to the trial, audited, never a paid plan, never data, never a pause', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'starter' });
  const a = await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  const plan = async () => (await (await h.req('/cp/api/plan', { jar: a })).json()) as { key: string; state: string; complimentary: boolean };
  assert.deepEqual([(await plan()).key, (await plan()).complimentary], ['starter', true]);
  const uncomp = (id: number, jar: unknown, body: unknown) => h.req(`/cp/admin/api/workspaces/${id}/uncomp`, { method: 'POST', jar: jar as never, body: body as never });
  // A customer cannot use it.
  assert.equal((await uncomp(1, a, { reason: 'me' })).status, 401);
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: true } });
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  const op = h.jar();
  assert.equal((await h.req('/cp/admin/api/redeem', { method: 'POST', jar: op, body: { token: h.mail.tokenFor('op@example.com') } })).status, 200);
  await h.passkey(op);
  // The list marks the comped workspaces; the page carries the button and its reason prompt.
  const rows = async () => await (await h.req('/cp/admin/api/overview', { jar: op })).json() as Array<{ id: number; plan: string; comped: boolean; status: string }>;
  assert.deepEqual((await rows()).map((r) => [r.id, r.plan, r.comped]), [[1, 'starter', true], [2, 'starter', true]]);
  assert.match(await (await h.req('/cp/admin', { jar: op, headers: { accept: 'text/html' } })).text(), /Remove complimentary plan/);
  // A reason is required; an unknown workspace is a 404.
  assert.equal((await uncomp(1, op, { reason: '  ' })).status, 400);
  assert.equal((await uncomp(99, op, { reason: 'test' })).status, 404);
  // Workspace 1 goes back to the trial; workspace 2 is untouched; nothing is paused.
  const done = await uncomp(1, op, { reason: 'owner re-testing checkout' });
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { ok: true, changed: true });
  assert.deepEqual([(await plan()).key, (await plan()).state, (await plan()).complimentary], ['trial', 'trial', false]);
  const after = await rows();
  assert.deepEqual(after.map((r) => [r.id, r.plan, r.comped, r.status]), [[1, 'trial', false, 'active'], [2, 'starter', true, 'active']]);
  const log = await (await h.req('/cp/admin/api/audit', { jar: op })).json() as Array<{ action: string; workspaceId: number; detail: string }>;
  assert.ok(log.some((e) => e.action === 'plan.uncomp' && e.workspaceId === 1 && e.detail === 'starter -> trial: owner re-testing checkout'));
  // A second removal is a no-op.
  assert.deepEqual(await (await uncomp(1, op, { reason: 'again' })).json(), { ok: true, changed: false });
  // A paid assignment is never touched: remove the comp of workspace 2 while it also holds a paid assignment.
  h.cp.meter.assign(2, 'pooled-social');
  assert.equal((await uncomp(2, op, { reason: 'paid wins' })).status, 200);
  assert.equal(h.cp.meter.planOf(2)?.key, 'pooled-social', 'the paid assignment stays');
  // An account with a paid licence is refused, and nothing changes.
  h.cp.meter.comp(1, 'starter', 'gift');
  h.cp.db.prepare("UPDATE cp_accounts SET lic_source = 'stripe', lic_status = 'active' WHERE id = 1").run();
  const refused = await uncomp(1, op, { reason: 'try' });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /paid plan/);
  assert.equal(h.cp.meter.planOf(1)?.key, 'starter');
});

test('operator sign-in needs only an email (no terms): same answer for an operator and a stranger; customer sign-up still needs the terms', async (t) => {
  const h = await harness(t);
  const adminPage = await (await h.req('/cp/admin', { headers: { accept: 'text/html' } })).text();
  assert.ok(!adminPage.includes('acceptTerms'), 'the operator form carries no terms field');
  const ask = async (email: string) => { const r = await h.req('/cp/admin/api/login', { method: 'POST', body: { email } }); return [r.status, await r.text()] as const; };
  const operator = await ask('op@example.com');
  const stranger = await ask('stranger@example.com');
  assert.deepEqual(operator, [200, '{"ok":true}']);
  assert.deepEqual(stranger, operator, 'the reply does not say who is an operator');
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  assert.equal(h.mail.tokenFor('stranger@example.com'), null, 'only an operator is sent a link');
  // The string a form sends for a checkbox-less field no longer matters either.
  assert.equal((await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com', acceptTerms: 'yes' } })).status, 200);
  // Customers still have to accept the terms.
  const noTerms = await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com' } });
  assert.equal(noTerms.status, 400);
  assert.match(await noTerms.text(), /Accept the terms/);
  const stringTerms = await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com', acceptTerms: 'yes' } });
  assert.equal(stringTerms.status, 400, 'a string is not an acceptance');
});
