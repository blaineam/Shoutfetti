// The payment provider's webhook is passed to the licensing service untouched: the service checks the signature, this side only forwards.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { harness } from './managed-cp-harness.ts';

async function upstream(t: import('node:test').TestContext, status = 200, reply = '{"received":true}') {
  const seen: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined>; body: Buffer }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(status, { 'content-type': 'application/json' }).end(reply);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('the webhook arrives at the licensing service byte for byte, with the signature header, and nothing else of the caller', async (t) => {
  const up = await upstream(t, 200, '{"received":true}');
  const h = await harness(t, { SHOUTFETTI_CP_LICENCE_URL: up.url });
  // Bytes that JSON parsing and re-encoding would change: key order, spacing, escapes, a non-ASCII character and a trailing newline.
  const raw = Buffer.from('{"type":"checkout.session.completed",  "id":"evt_1","note":"caf\u00e9 \\u00e9","z":1,"a":2}\n', 'utf8');
  const res = await h.web.fetch(new Request('http://cp.localhost:8800/v1/webhooks/stripe', {
    method: 'POST', body: raw,
    headers: { host: 'cp.localhost:8800', 'content-type': 'application/json', 'stripe-signature': 't=1,v1=abc', cookie: 'sfcp=secret', authorization: 'Bearer nope', 'x-forwarded-for': '1.2.3.4' },
  }));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"received":true}');
  assert.equal(up.seen.length, 1);
  const got = up.seen[0]!;
  assert.equal(got.url, '/v1/webhooks/stripe');
  assert.deepEqual([...got.body], [...raw], 'the body is identical');
  assert.equal(got.headers['stripe-signature'], 't=1,v1=abc');
  assert.equal(got.headers['content-type'], 'application/json');
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers.authorization, undefined);
  assert.equal(got.headers['x-forwarded-for'], undefined);
});

test('the answer of the licensing service comes back as it is, and many retries are never limited', async (t) => {
  const up = await upstream(t, 400, '{"error":"bad signature"}');
  const h = await harness(t, { SHOUTFETTI_CP_LICENCE_URL: up.url });
  for (let i = 0; i < 120; i++) {
    const res = await h.web.fetch(new Request('http://cp.localhost:8800/v1/webhooks/stripe', { method: 'POST', body: '{}', headers: { host: 'cp.localhost:8800', 'content-type': 'application/json', 'stripe-signature': 'x' } }));
    assert.equal(res.status, 400);
    assert.equal(await res.text(), '{"error":"bad signature"}');
  }
  assert.equal(up.seen.length, 120);
});

test('only POST on that exact path, only on the service address, and a big body is refused before anything is forwarded', async (t) => {
  const up = await upstream(t);
  const h = await harness(t, { SHOUTFETTI_CP_LICENCE_URL: up.url });
  for (const [method, path] of [['GET', '/v1/webhooks/stripe'], ['PUT', '/v1/webhooks/stripe'], ['POST', '/v1/webhooks/stripe/'], ['POST', '/v1/webhooks/other'], ['POST', '/v1/accounts']] as const) {
    const res = await h.web.fetch(new Request(`http://cp.localhost:8800${path}`, { method, body: method === 'GET' ? undefined : '{}', headers: { host: 'cp.localhost:8800', accept: 'application/json' } }));
    assert.ok(res.status >= 400 && res.status < 500, `${method} ${path} -> ${res.status}`);
  }
  // Another hostname never serves it.
  const other = await h.web.fetch(new Request('http://a.example.net/v1/webhooks/stripe', { method: 'POST', body: '{}', headers: { host: 'a.example.net' } }));
  assert.equal(other.status, 421);
  const big = await h.web.fetch(new Request('http://cp.localhost:8800/v1/webhooks/stripe', { method: 'POST', body: Buffer.alloc(300 * 1024, 65), headers: { host: 'cp.localhost:8800' } }));
  assert.equal(big.status, 413);
  assert.equal(up.seen.length, 0, 'nothing reached the licensing service');
});

test('with no licensing address the webhook answers 503, and a dead licensing service answers 502', async (t) => {
  const h = await harness(t);
  const res = await h.web.fetch(new Request('http://cp.localhost:8800/v1/webhooks/stripe', { method: 'POST', body: '{}', headers: { host: 'cp.localhost:8800' } }));
  assert.equal(res.status, 503);
  const dead = await harness(t, { SHOUTFETTI_CP_LICENCE_URL: 'http://127.0.0.1:1' });
  const res2 = await dead.web.fetch(new Request('http://cp.localhost:8800/v1/webhooks/stripe', { method: 'POST', body: '{}', headers: { host: 'cp.localhost:8800' } }));
  assert.equal(res2.status, 502);
});
