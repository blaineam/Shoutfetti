// The licensing adapter: lapsed paying customers are paused (never deleted), trials are never touched, an unreachable service changes
// nothing, and deleting the last workspace erases the customer at the licensing service.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { type Entitlement, HttpLicensing, type Licensing } from '../src/server/managed/controlplane/licensing.ts';
import { harness } from './managed-cp-harness.ts';

function fake() {
  const state = { status: 'none' as Entitlement['status'], down: false, removed: [] as string[], refs: [] as string[] };
  const licensing: Licensing = {
    async ensureAccount(ref) { if (state.down) throw new Error('down'); state.refs.push(ref); return `lic-${ref}`; },
    async entitlement() { if (state.down) throw new Error('down'); return { status: state.status, active: state.status === 'active' || state.status === 'grace', plan: 'p', source: 'comp', periodEnd: null, period: null, tier: null, cancelling: false, manageUrl: null }; },
    async remove(id) { state.removed.push(id); },
    async checkout() { return 'https://x.example/'; }, async portal() { return 'https://x.example/'; },
  };
  return { state, licensing };
}

test('a trial is never paused; a customer who paid and lapsed is paused, then resumed; an outage changes nothing', async (t) => {
  const f = fake();
  const h = await harness(t, {}, f.licensing);
  const jar = await h.signUp('a@example.com');
  assert.deepEqual(await h.cp.syncLicences(), { checked: 1, paused: 0, resumed: 0 });
  assert.deepEqual(f.state.refs, ['cp:1'], 'the external ref names the control-plane account, nothing about the customer');
  f.state.status = 'expired'; // never paid: still a trial
  await h.cp.syncLicences();
  assert.equal(h.cp.overview()[0]!.status, 'active');
  f.state.status = 'active';
  await h.cp.syncLicences();
  f.state.status = 'refunded';
  assert.equal((await h.cp.syncLicences()).paused, 1);
  assert.equal(h.cp.overview()[0]!.status, 'suspended', 'paused, not deleted');
  assert.ok(h.cp.auditLog().some((e) => (e as { actor: string }).actor === 'licensing'));
  f.state.down = true;
  assert.deepEqual(await h.cp.syncLicences(), { checked: 0, paused: 0, resumed: 0 });
  assert.equal(h.cp.overview()[0]!.status, 'suspended', 'an outage neither resumes nor deletes');
  f.state.down = false;
  f.state.status = 'active';
  assert.equal((await h.cp.syncLicences()).resumed, 1);
  assert.equal(h.cp.overview()[0]!.status, 'active');
  assert.equal((await h.unlock(jar)).status, 200);
  // An operator's own suspension is not undone by licensing.
  await h.cp.suspend(1, 'op@example.com', 'abuse');
  await h.cp.syncLicences();
  assert.equal(h.cp.overview()[0]!.status, 'suspended');
});

test('deleting the last workspace erases the customer at the licensing service', async (t) => {
  const f = fake();
  const h = await harness(t, {}, f.licensing);
  const jar = await h.signUp('a@example.com');
  await h.cp.syncLicences();
  assert.equal((await h.req('/cp/api/workspace/delete', { method: 'POST', jar, body: { confirm: 'a@example.com' } })).status, 200);
  assert.deepEqual(f.state.removed, ['lic-cp:1']);
});

test('the HTTP adapter sends the service key as a bearer and asks only the documented paths', async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST') res.end(JSON.stringify({ account_id: 'acc_1' }));
    else if (req.method === 'GET') res.end(JSON.stringify({ active: true, status: 'grace', plan: 'monthly', source: 'stripe', current_period_end: 123 }));
    else res.end('{}');
  }).listen(0, '127.0.0.1');
  t.after(() => void server.close());
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const l = new HttpLicensing(`http://127.0.0.1:${port}`, 'svc-key\n');
  assert.equal(await l.ensureAccount('cp:7'), 'acc_1');
  assert.deepEqual(await l.entitlement('acc_1'), { status: 'grace', active: true, plan: 'monthly', source: 'stripe', periodEnd: 123, period: null, tier: 'monthly', cancelling: false, manageUrl: null });
  await l.remove('acc_1');
  assert.deepEqual(seen, ['POST /v1/accounts Bearer svc-key', 'GET /v1/accounts/acc_1/entitlement?product=shoutfetti-managed Bearer svc-key', 'DELETE /v1/accounts/acc_1 Bearer svc-key']);
  assert.throws(() => new HttpLicensing('http://licensing.example.com', 'k'));
});

test('the control plane refuses a plain-http origin its workspaces would refuse', async () => {
  const { loadCpConfig } = await import('../src/server/managed/controlplane/config.ts');
  const base = { SHOUTFETTI_MODE: 'managed', SHOUTFETTI_MANAGED_ROOT: '/tmp/x', SHOUTFETTI_MANAGED_MASTER_KEY: Buffer.alloc(32, 1).toString('base64') };
  assert.throws(() => loadCpConfig({ ...base, SHOUTFETTI_CP_ORIGIN: 'http://10.0.0.10:8800' }), /localhost/);
  assert.doesNotThrow(() => loadCpConfig({ ...base, SHOUTFETTI_CP_ORIGIN: 'http://localhost:8800' }));
});

test('the licensing address: https anywhere, plain http only on this machine, a docker service name or a private LAN address', () => {
  for (const ok of ['https://licensing.example.com', 'http://127.0.0.1:8787', 'http://localhost:8787', 'http://licensing:8787', 'http://10.0.0.10:8787', 'http://192.168.1.5:8787', 'http://172.20.0.3:8787']) new HttpLicensing(ok, 'key-1234');
  for (const bad of ['http://licensing.example.com', 'http://8.8.8.8:8787', 'http://172.32.0.1:8787', 'ftp://x']) assert.throws(() => new HttpLicensing(bad, 'key-1234'), /must use https/ );
});
