// The hosted edition's limits hold however a request is written.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPublicAddress, isPublicName, mailTarget, requirePublicMailServers } from '../src/server/email/public-host.ts';
import { rateLimiter } from '../src/server/managed/controlplane/service.ts';
import { hasLink } from '../src/server/managed/usage.ts';
import { harness, PASSPHRASE } from './managed-cp-harness.ts';

test('a visitor cannot reach sign-in or the vault by percent-encoding the path', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  await h.cp.addHost(1, 'a.example.net', 'op');
  const visit = (path: string, method = 'GET') => h.req(path, { method, host: 'a.example.net', body: method === 'GET' ? undefined : { passphrase: PASSPHRASE } });
  for (const path of ['/api/%76ault/status', '/api/%61uth/status', '/api/%6Digration/summary', '/%61pi/security']) assert.equal((await visit(path)).status, 403, path);
  assert.equal((await visit('/api/%76ault/unlock', 'POST')).status, 403);
  assert.ok([423, 503].includes((await h.req('/api/contacts', { jar })).status), 'still locked');
});

test('an encoded upload path counts against the plan like the plain one', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  const res = await h.req('/api/social/%6dedia', { method: 'POST', jar, headers: { 'content-length': String(3 * 1024 ** 3), 'content-type': 'application/octet-stream' } });
  assert.equal(res.status, 413);
});

test('an access token with set permissions is held to the same paths and the same plan', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('a@example.com');
  const made = (await (await h.req('/cp/api/tokens', { method: 'POST', jar, body: { name: 'Tool', can: 'read edit', passphrase: PASSPHRASE } })).json()) as { token: string };
  const headers = { authorization: `Bearer ${made.token}` };
  for (const path of ['/api/vault/status', '/api/%76ault/status', '/api/%6Digration/summary']) assert.equal((await h.req(path, { headers })).status, 403, path);
  const upload = { ...headers, 'content-length': String(3 * 1024 ** 3), 'content-type': 'application/octet-stream' };
  for (const path of ['/api/social/media', '/api/social/%6dedia']) assert.equal((await h.req(path, { method: 'POST', headers: upload })).status, 413, path);
});

test('visitors never put out a process the owner has used, and never use up the owner\'s requests', async (t) => {
  const h = await harness(t);
  const a = await h.signUp('a@example.com');
  await h.signUp('b@example.com');
  await h.pool.stop(2);
  // A process a visitor started is locked, and says so.
  assert.equal((await h.req('/m/2.abcdefgh12345678.jpg')).status, 503);
  assert.equal(h.pool.peek(2)!.owned ?? false, false);
  assert.equal(h.pool.peek(1)!.owned, true);
  let refused = 0;
  for (let i = 0; i < 310; i++) if ((await h.req('/m/1.abcdefgh12345678.jpg')).status === 429) refused++;
  assert.ok(refused > 0, 'one address is slowed down');
  assert.equal((await h.req('/api/contacts', { jar: a })).status, 200);
});

test('open routes take only small bodies', async (t) => {
  const h = await harness(t);
  const res = await h.req('/cp/api/login', { method: 'POST', body: { email: 'a@example.com', acceptTerms: true, pad: 'x'.repeat(70 * 1024) } });
  assert.ok([400, 413].includes(res.status), String(res.status));
});

test('a refused try does not lengthen the wait', () => {
  let time = 1000;
  const limit = rateLimiter(2, 100, () => time);
  assert.deepEqual([limit('a'), limit('a')], [true, true]);
  for (let i = 0; i < 20; i++) { time += 10; assert.equal(limit('a'), time >= 1100); if (time >= 1100) break; }
});

test('a licence renewal lifts only the pause licensing put on', async (t) => {
  const h = await harness(t);
  await h.signUp('a@example.com', { setup: false });
  h.db.prepare('UPDATE cp_accounts SET lic_paused = 1').run();
  const paused = () => Number(h.db.prepare('SELECT lic_paused FROM cp_accounts WHERE id = 1').get()!.lic_paused);
  await h.cp.suspend(1, 'licensing', 'licence expired');
  assert.equal(paused(), 1);
  await h.cp.suspend(1, 'op@example.com', 'abuse');
  assert.equal(paused(), 0);
});

test('a bare domain is a link to X; an email address or a file name is not', () => {
  for (const text of ['see https://example.com', 'see example.com', 'Shop.Example.co.uk/sale today', 'EXAMPLE.COM', '(example.shop)', 'go to example.com.']) assert.ok(hasLink(text), text);
  for (const text of ['mail ana@example.com', 'done.Next we open', 'e.g. this', 'version 2.5', 'the file photo.jpg', 'no links here.']) assert.ok(!hasLink(text), text);
});

test('a hosted workspace connects only to mail servers on the public internet', async (t) => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  for (const name of ['localhost', 'mail.local', 'nas', '2130706433', '0x7f000001', 'printer.lan']) assert.equal(isPublicName(name), false, name);
  assert.equal(isPublicName('smtp.example.com'), true);
  assert.deepEqual(await mailTarget('127.0.0.1'), { host: '127.0.0.1' }, 'self-hosted is unchanged');
  requirePublicMailServers();
  t.after(() => requirePublicMailServers(false));
  await assert.rejects(mailTarget('127.0.0.1'), /public internet/);
  await assert.rejects(mailTarget('smtp.example.com', async () => [{ address: '8.8.8.8' }, { address: '10.0.0.1' }]), /public internet/);
  assert.deepEqual(await mailTarget('smtp.example.com', async () => [{ address: '8.8.8.8' }]), { host: '8.8.8.8', servername: 'smtp.example.com' });
});

test('an operator\'s own workspace may use a mail server on the service\'s network, a customer\'s may not', async (t) => {
  const h = await harness(t);
  const save = async (email: string, host: string) => {
    const jar = await h.signUp(email);
    return h.req('/api/email/server/smtp', { method: 'PUT', jar, body: { host, port: 587, security: 'starttls', username: 'me', password: 'secret' } });
  };
  const customer = await save('ann@example.com', '192.168.1.5');
  assert.equal(customer.status, 400, await customer.text());
  const operator = await save('op@example.com', '192.168.1.5');
  assert.equal(operator.status, 200, await operator.text());
});
