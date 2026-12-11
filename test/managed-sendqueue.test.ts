// The send queue: envelopes open only with the send key, are deleted after sending, cancelling, failing and expiring, hold no plaintext,
// and the key never appears in what operator code can read.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createSendKey, EXPIRES_AFTER_MS, MAX_TRIES, openEnvelope, readSendPrivateKey, seal, SendQueue, SendWorker } from '../src/server/managed/sendqueue.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'sf-send-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keyFile = join(root, 'keys', 'send.key');
  const pubB64 = createSendKey(keyFile);
  return { root, keyFile, pub: Buffer.from(pubB64, 'base64'), priv: readSendPrivateKey(keyFile), queue: (ws: number) => new SendQueue(join(root, 'sendqueue', String(ws))) };
}
const SECRET = 'launch-day-post-with-token-SECRETTOKEN123';
const files = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String);

test('an envelope opens only with the send key, only for its own workspace and time, and holds no plaintext', (t) => {
  const s = setup(t);
  const env = seal(s.pub, { ws: 1, dueAt: 1000 }, { text: SECRET });
  assert.deepEqual(openEnvelope(s.priv, env), { text: SECRET });
  assert.ok(!JSON.stringify(env).includes('SECRETTOKEN'));
  const other = createSendKey(join(s.root, 'other.key'));
  assert.ok(other);
  assert.throws(() => openEnvelope(readSendPrivateKey(join(s.root, 'other.key')), env));
  assert.throws(() => openEnvelope(s.priv, { ...env, ws: 2 }), 'moved to another workspace');
  assert.throws(() => openEnvelope(s.priv, { ...env, dueAt: 5 }), 'moved to another time');
  assert.throws(() => openEnvelope(s.priv, { ...env, ct: Buffer.from('tampered tampered').toString('base64') }));
  // The queue the workspace writes to and everything operator code can read hold no plaintext and no key.
  const q = s.queue(1);
  q.add(env);
  assert.ok(!readFileSync(join(q.dir, `${env.id}.env`), 'utf8').includes('SECRETTOKEN'));
  const priv = readFileSync(s.keyFile, 'utf8').trim();
  assert.ok(!JSON.stringify(q.meta()).includes(priv));
  assert.deepEqual(Object.keys(q.meta()[0]!).sort(), ['dueAt', 'id', 'lastError', 'tries', 'ws']);
  assert.equal(readFileSync(`${s.keyFile}.pub`, 'utf8').includes(priv), false);
  if (process.platform !== 'win32') assert.equal(statSync(s.keyFile).mode & 0o077, 0, 'the private key is not readable by others');
});

test('the send worker sends at the time, deletes the envelope, and leaves a receipt with a code only', async (t) => {
  const s = setup(t);
  let now = 10_000;
  const seen: unknown[] = [];
  const worker = new SendWorker(s.root, s.priv, async (ws, payload) => { seen.push([ws, payload]); return null; }, () => now);
  const q = s.queue(3);
  q.add(seal(s.pub, { ws: 3, dueAt: 20_000 }, { text: SECRET }));
  assert.equal(await worker.tick(), 0, 'not yet due');
  assert.equal(seen.length, 0);
  now = 20_001;
  assert.equal(await worker.tick(), 1);
  assert.deepEqual(seen, [[3, { text: SECRET }]]);
  assert.equal(q.meta().length, 0, 'the envelope is gone after sending');
  assert.equal(files(q.dir).filter((f) => f.endsWith('.env')).length, 0);
  const receipts = q.takeReceipts();
  assert.deepEqual(receipts.map((r) => [r.ok, r.code]), [[true, 'sent']]);
  assert.ok(!JSON.stringify(receipts).includes('SECRET'));
  assert.deepEqual(q.takeReceipts(), [], 'cleared once read');
});

test('a failing post is retried a few times, then deleted with a code; a late one expires; a cancelled one never sends', async (t) => {
  const s = setup(t);
  let now = 1000;
  let calls = 0;
  const worker = new SendWorker(s.root, s.priv, async () => { calls++; return 'network'; }, () => now);
  const q = s.queue(1);
  q.add(seal(s.pub, { ws: 1, dueAt: 1000 }, { text: SECRET }));
  for (let i = 0; i < MAX_TRIES; i++) await worker.tick();
  assert.equal(calls, MAX_TRIES);
  assert.equal(q.meta().length, 0);
  assert.deepEqual(q.takeReceipts().map((r) => [r.ok, r.code]), [[false, 'network']]);
  // Late: deleted unsent.
  q.add(seal(s.pub, { ws: 1, dueAt: 1000 }, { text: SECRET }));
  now = 1000 + EXPIRES_AFTER_MS + 1;
  calls = 0;
  await worker.tick();
  assert.equal(calls, 0);
  assert.equal(q.meta().length, 0);
  assert.equal(q.takeReceipts()[0]!.code, 'expired');
  // Cancelled by the customer ("remove from send queue").
  const env = seal(s.pub, { ws: 1, dueAt: now + 10 }, { text: SECRET });
  q.add(env);
  q.remove(env.id);
  now += 100;
  await worker.tick();
  assert.equal(calls, 0);
});

test('a workspace\'s queue folder is its own: another workspace\'s envelope placed there is never sent', async (t) => {
  const s = setup(t);
  const worker = new SendWorker(s.root, s.priv, async () => { throw new Error('must not send'); }, () => 5000);
  s.queue(2).add(seal(s.pub, { ws: 1, dueAt: 100 }, { text: SECRET }));
  await worker.tick();
  assert.equal(s.queue(2).meta().length, 0, 'an envelope that names another workspace is dropped, not delivered');
});

test('shredding a workspace destroys its envelopes and nothing else', (t) => {
  const s = setup(t);
  s.queue(1).add(seal(s.pub, { ws: 1, dueAt: 100 }, { text: SECRET }));
  s.queue(2).add(seal(s.pub, { ws: 2, dueAt: 100 }, { text: SECRET }));
  s.queue(1).destroy();
  assert.equal(existsSync(join(s.root, 'sendqueue', '1')), false);
  assert.equal(s.queue(2).meta().length, 1);
});
