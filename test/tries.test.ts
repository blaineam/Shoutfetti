// Wrong tries before anyone has signed in: each caller waits for their own, and a first-run code that was guessed at is replaced.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Runtime } from '../src/server/runtime.ts';
import { callerOf, HERE, Tries } from '../src/server/vault/tries.ts';
import { Vault } from '../src/server/vault/vault.ts';

const PASS = 'correct horse battery staple';
const HOST = 'http://localhost:8787';
const KDF = { alg: 'argon2id' as const, m: 8192, t: 1, p: 1 };

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-tries-'));
  let time = Date.parse('2027-03-17T17:00:00Z');
  const clock = () => time;
  const lines: string[] = [];
  const rt = new Runtime({ env: { SHOUTFETTI_DATA: dir }, vault: new Vault(dir, { kdf: KDF, clock }), timers: false, clock, log: (line) => void lines.push(line) });
  t.after(() => { rt.close(); rmSync(dir, { recursive: true, force: true }); });
  const post = async (path: string, body: unknown, from: { through?: string; peer?: string } = {}) => (await rt.fetch(
    new Request(HOST + path, { method: 'POST', body: JSON.stringify(body), headers: { origin: HOST, 'content-type': 'application/json', ...(from.through ? { 'cf-connecting-ip': from.through } : {}) } }),
    { incoming: { socket: { remoteAddress: from.peer ?? '127.0.0.1' } } },
  )).status;
  return { rt, lines, post, advance: (ms: number) => { time += ms; } };
}

test('a visitor\'s wrong tries slow down the visitor, not the owner', async (t) => {
  const w = world(t);
  await w.rt.start();
  assert.equal(await w.post('/api/vault/setup', { passphrase: PASS, code: w.rt.freshCode }), 200);
  await w.rt.lock();
  const visitor = { through: '198.51.100.7' };
  for (let i = 0; i < 6; i++) {
    assert.equal(await w.post('/api/vault/unlock', { passphrase: 'a wrong passphrase' }, visitor), 403);
    w.advance(60_000);
  }
  assert.equal(await w.post('/api/vault/unlock', { passphrase: 'a wrong passphrase' }, visitor), 403);
  assert.equal(await w.post('/api/vault/unlock', { passphrase: PASS }, visitor), 429, 'the visitor waits, even with the right one');
  assert.equal(await w.post('/api/vault/unlock', { passphrase: PASS }, { through: '203.0.113.5' }), 200, 'the owner, from elsewhere');
  await w.rt.lock();
  assert.equal(await w.post('/api/vault/unlock', { passphrase: PASS }), 200, 'the owner, at the computer');
});

test('wrong tries still slow down whoever makes them, and one address after another meets a shared limit', () => {
  let time = 1_000_000;
  const tries = new Tries(() => time);
  const waits = (caller: string) => { try { tries.check(caller); return 0; } catch (error) { return Number(/Wait (\d+)/.exec((error as Error).message)![1]); } };
  const seen: number[] = [];
  for (let i = 0; i < 10; i++) { tries.failed('a'); seen.push(waits('a')); time += 61_000; }
  assert.deepEqual(seen, [0, 0, 1, 2, 4, 8, 16, 32, 60, 60]);
  tries.passed('a');
  tries.failed('a');
  assert.equal(waits('a'), 0, 'the right answer starts the count again');
  for (let i = 0; i < 19; i++) tries.failed(`visitor ${i}`);
  assert.equal(waits('someone new'), 2);
  assert.equal(waits(HERE), 0, 'never someone at the computer');
  time += 2000;
  assert.equal(waits('someone new'), 0, 'and only for a moment');
  // Someone at the computer has a count of their own.
  for (let i = 0; i < 3; i++) tries.failed(HERE);
  assert.equal(waits(HERE), 1);
});

test('the first-run code is replaced after ten wrong tries, and the new one is in the log', async (t) => {
  const w = world(t);
  await w.rt.start();
  const first = w.rt.freshCode!;
  let refused = 0;
  for (let i = 0; i < 9; i++) {
    assert.equal(await w.post('/api/vault/setup', { passphrase: PASS, code: '1' }, { through: `198.51.100.${i % 4}` }), 403);
    if (await w.post('/api/vault/setup', { passphrase: PASS, code: '1' }, { through: '198.51.100.99' }) === 429) refused++;
    w.advance(i < 4 ? 0 : 61_000);
    if (w.rt.freshCode !== first) break;
  }
  assert.ok(refused > 0, 'tries at the code slow down too');
  const next = w.rt.freshCode!;
  assert.notEqual(next, first);
  assert.ok(w.lines.some((line) => line.includes(`Passphrase page code: ${next}`)));
  assert.equal(await w.post('/api/vault/setup', { passphrase: PASS, code: first }), 403);
  assert.equal(await w.post('/api/vault/setup', { passphrase: PASS, code: next }), 200);
});

test('who is asking: the address the tunnel names, a whole IPv6 line as one, and this computer', () => {
  const by = (headers: Record<string, string>, peer?: string) => callerOf((name) => headers[name], peer);
  assert.equal(by({ 'cf-connecting-ip': '198.51.100.7' }, '127.0.0.1'), '198.51.100.7');
  assert.equal(by({ 'x-forwarded-for': '1.2.3.4, 198.51.100.7' }, '127.0.0.1'), '198.51.100.7');
  assert.equal(by({}, '192.168.1.9'), '192.168.1.9');
  for (const peer of [undefined, '127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(by({}, peer), HERE);
  assert.notEqual(by({ 'cf-connecting-ip': '127.0.0.1' }, '198.51.100.7'), HERE, 'a header cannot say it is this computer');
  const line = by({}, '2001:db8:1:2::1');
  assert.equal(by({}, '2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd'), line);
  assert.notEqual(by({}, '2001:db8:1:3::1'), line);
  assert.equal(by({}, '2001:db8::1'), by({}, '2001:db8:0:0:5::'));
});
