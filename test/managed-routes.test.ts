// A guard for the control plane's front door: every route is declared with a kind, every kind resolves its tenant before the handler,
// and nothing can add a route (or read a workspace id from a request) around that.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createControlPlane } from '../src/server/managed/controlplane/app.ts';
import { harness } from './managed-cp-harness.ts';

const DIR = join(import.meta.dirname, '../src/server/managed/controlplane');
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');

/** The ONLY routes that need no tenant. Adding to this list is a deliberate, reviewed act. */
const PUBLIC = [
  'GET /cp/page.js', 'GET /cp/enter', 'GET /cp/campaigns', 'GET /cp/healthz', 'POST /cp/api/login', 'POST /cp/api/redeem', 'POST /cp/api/peek', 'POST /cp/admin/api/peek',
  'GET /cp/admin', 'GET /cp/admin/enter', 'GET /cp/admin/review', 'POST /cp/admin/api/review/peek', 'POST /cp/admin/api/review/decide', 'POST /cp/admin/api/login', 'POST /cp/admin/api/redeem',
  'POST /v1/webhooks/stripe',
];

test('every route has a kind, and the public ones are exactly the reviewed list', async (t) => {
  const h = await harness(t);
  const { table } = createControlPlane(h.cp);
  assert.ok(table.length > 15);
  assert.deepEqual(table.filter((r) => r.kind === 'public').map((r) => `${r.method} ${r.path}`).sort(), [...PUBLIC].sort());
  assert.deepEqual(table.filter((r) => r.kind === 'internal').map((r) => `${r.method} ${r.path}`).sort(), ['POST /cp/internal/shared/consume', 'POST /cp/internal/shared/relay'], 'the workspace-only routes are exactly the reviewed list');
  assert.deepEqual(table.filter((r) => r.kind === 'step').map((r) => r.path).sort(), ['login/options', 'login/verify', 'register/options', 'register/verify'].map((p) => `/cp/admin/api/passkey/${p}`), 'the only routes an operator reaches before their passkey');
  assert.equal(table.filter((r) => r.kind === 'proxy').length, 1, 'one proxy, and it is the last route');
  assert.equal(table.at(-1)!.kind, 'proxy');
});

test('no route is added anywhere but the router, and the router is the only place that makes the web app', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.ts'));
  for (const file of files) {
    const text = source(file);
    if (file !== 'router.ts') assert.ok(!/new Hono\b/.test(text), `${file} makes its own web app`);
    if (file !== 'router.ts') {
      const direct = [...text.matchAll(/\bapp\.(get|post|put|patch|delete|all|route|mount)\(/g)].map((m) => m[0]);
      assert.deepEqual(direct, [], `${file} registers a route around the router`);
    }
  }
  assert.match(source('app.ts'), /const app = r\.app;/);
});

test('customer and proxy code never take a workspace from the request; only the operator may name one', () => {
  const app = source('app.ts');
  const operatorStart = app.indexOf('// ---- admin');
  const proxyStart = app.indexOf('// ---- proxy');
  assert.ok(operatorStart > 0 && proxyStart > operatorStart);
  const customer = app.slice(app.indexOf('// ---- customer'), operatorStart);
  const proxy = app.slice(proxyStart);
  for (const [name, text] of [['customer', customer], ['proxy', proxy]] as const) {
    assert.ok(!/req\.param\(|req\.query\(|workspaceId|workspace_id|x-workspace/i.test(text.replace(/cp\.meter\.[a-zA-Z]+\(workspace\.id/g, '')), `${name} routes read a workspace from the request`);
  }
  // The operator's routes never start, call or look inside a workspace process.
  const operator = app.slice(operatorStart, proxyStart);
  assert.ok(!/pool\.(ensure|call|peek)/.test(operator), 'operator routes must not open a workspace');
  assert.ok(!/proxy|fetch\(/.test(operator));
});

test('every customer and operator route refuses a request that is not signed in', async (t) => {
  const h = await harness(t);
  const { table } = createControlPlane(h.cp);
  for (const route of table.filter((r) => r.kind === 'customer' || r.kind === 'admin' || r.kind === 'step')) {
    const path = route.path.replace(':id', '1');
    const res = await h.req(path, { method: route.method, body: route.method === 'GET' ? undefined : {} });
    assert.equal(res.status, 401, `${route.method} ${route.path}`);
  }
});

test('the service\'s own routes do not exist on any other host', async (t) => {
  const h = await harness(t);
  const { table } = createControlPlane(h.cp);
  for (const route of table.filter((r) => r.kind !== 'proxy' && r.kind !== 'internal')) {
    const res = await h.req(route.path.replace(':id', '1'), { method: route.method, host: 'evil.example.net', body: route.method === 'GET' ? undefined : {} });
    assert.equal(res.status, 421, `${route.method} ${route.path}`);
  }
});

test('a workspace process is started with nothing of the operator\'s: no master key in its environment or arguments', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.req('/api/contacts', { jar });
  const pid = h.pool.peek(1)!.child.pid!;
  const seen = execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  assert.ok(seen.includes('workspace-main.ts'));
  assert.ok(!seen.includes(h.master.toString('base64')) && !seen.includes(h.master.toString('hex')));
  assert.ok(!/MASTER_KEY|SMTP|OPERATORS/.test(seen), seen);
  assert.match(seen, /SHOUTFETTI_DATA=/);
});
