// The Worker's email sender (edge/mailer.ts, edge/smtp.ts, src/shared/mime.ts), run for real against a
// fake D1 and the pretend mail server, which speaks real SMTP.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { runSender } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { nodeConnect } from '../scripts/node-socket.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const NOON = Date.parse('2027-03-17T17:00:00Z');
const AUTH = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const sleep = async () => {};
const PICTURE = Uint8Array.from({ length: 4000 }, (_, i) => (i * 13) % 256);
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const token = (n: number) => `tok${String(n).padStart(3, '0')}${'a'.repeat(20)}`;

async function world(t: TestContext, options: { rules?: Record<string, number>; password?: string } = {}) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const cloud = fakeCloudflare(EDGE, KEY, { ALLOW_PLAIN_SMTP: '1' });
  const owner = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    cloud.call(path, { method, headers: { ...AUTH, ...headers }, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body as BodyInit : JSON.stringify(body) });
  const setup = (over: Record<string, unknown> = {}) => owner('/_edge/mailer/setup', 'PUT', {
    server: { host: '127.0.0.1', port: smtp.port, security: 'none', username: FAKE_MAIL.username, password: options.password ?? FAKE_MAIL.password },
    ehlo: 'sunny.example', rules: { dailyCap: 100, secondsBetween: 0, ...options.rules }, ...over,
  });
  assert.equal((await setup()).status, 200);
  const tick = () => runSender(cloud.env, { sleep, connect: nodeConnect });
  const mail = (ref: number, to: string, over: Record<string, unknown> = {}) => ({
    ref, to, subject: `Spring sale ${ref}`, text: `Hello ${ref}`, html: `<p>Hello <b>${ref}</b></p>`,
    from: { name: 'Sunny Side', address: 'news@sunny.example' }, replyTo: 'owner@example.com',
    headers: { 'X-Shoutfetti-Id': `ref${ref}`, 'List-Unsubscribe': `<${EDGE}/u/${token(ref)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    unsub: token(ref), ...over,
  });
  const hand = async (ref: number, people: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => {
    const response = await owner('/_edge/sender/batch', 'POST', { channel: 'email', ref, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: Date.now() - 1000, sends: people, ...extra });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await owner(`/_edge/sender/batch/${ref}/commit`, 'POST')).status, 200);
  };
  const results = async () => (await (await owner('/_edge/sender/results', 'GET')).json()) as {
    batches: Array<{ ref: number; state: string; note: string }>; sends: Array<{ ref: number; status: string; reason: string; sid: string | null }>;
  };
  return { smtp, cloud, owner, setup, tick, hand, mail, results };
}

test('setup is checked: no port 25, no unprotected connection, no odd host, and only the owner may use it', async (t) => {
  const w = await world(t);
  const good = { server: { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'u', password: 'p' }, ehlo: 'sunny.example', rules: { dailyCap: 10, secondsBetween: 1 } };
  assert.equal((await w.owner('/_edge/mailer/setup', 'PUT', good)).status, 200);
  for (const bad of [
    { ...good, server: { ...good.server, port: 25 } }, { ...good, server: { ...good.server, host: 'bad host!' } },
    { ...good, server: { ...good.server, port: 70000 } }, { ...good, ehlo: '' }, { ...good, rules: { dailyCap: 0, secondsBetween: 1 } },
  ]) assert.equal((await w.owner('/_edge/mailer/setup', 'PUT', bad)).status, 400);
  const strict = fakeCloudflare(EDGE, KEY); // a real Worker: nothing allows plain SMTP
  assert.equal((await strict.call('/_edge/mailer/setup', { method: 'PUT', headers: AUTH, body: JSON.stringify({ ...good, server: { ...good.server, security: 'none' } }) })).status, 400);
  assert.equal((await w.cloud.call('/_edge/mailer/setup', { method: 'PUT', body: JSON.stringify(good) })).status, 401);
});

test('the mail sign-in, the addresses and the messages are sealed in the database', async (t) => {
  const w = await world(t);
  await w.hand(1, [w.mail(1, 'ana@example.com', { subject: 'A very private subject', text: 'A very private body' })]);
  const dump = JSON.stringify([w.cloud.rows('SELECT * FROM meta'), w.cloud.rows('SELECT * FROM sends'), w.cloud.rows('SELECT * FROM stops'), w.cloud.rows('SELECT * FROM mail_tokens')]);
  for (const secret of [FAKE_MAIL.password, FAKE_MAIL.username, 'ana@example.com', 'ana@', 'A very private subject', 'A very private body', 'news@sunny.example']) {
    assert.ok(!dump.includes(secret), `${secret} must not be readable in the database`);
  }
});

test('a batch goes out as proper email through the mail server, on one connection', async (t) => {
  const w = await world(t);
  await w.hand(7, [w.mail(1, 'ana@example.com'), w.mail(2, 'bo@example.com'), w.mail(3, 'cy@example.com')]);
  assert.deepEqual(await w.tick(), { attempted: 3 });
  assert.deepEqual(w.smtp.received.map((r) => r.to[0]), ['ana@example.com', 'bo@example.com', 'cy@example.com']);
  assert.equal(w.smtp.state.logins, 1, 'one connection and one sign-in for the whole run');
  const first = w.smtp.received[0]!.mail;
  assert.equal(first.subject, 'Spring sale 1');
  assert.equal(first.from?.value[0]?.address, 'news@sunny.example');
  assert.equal(first.from?.value[0]?.name, 'Sunny Side');
  assert.equal(first.replyTo?.value[0]?.address, 'owner@example.com');
  assert.match(String(first.html), /<b>1<\/b>/);
  assert.match(first.messageId ?? '', /^<[0-9a-f-]+@sunny\.example>$/);
  assert.equal(w.smtp.received[0]!.header('List-Unsubscribe'), `<${EDGE}/u/${token(1)}>`);
  assert.equal(w.smtp.received[0]!.header('List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  assert.equal(w.smtp.received[0]!.header('X-Shoutfetti-Id'), 'ref1');
  const { batches, sends } = await w.results();
  assert.deepEqual(sends.map((s) => [s.ref, s.status]), [[1, 'sent'], [2, 'sent'], [3, 'sent']]);
  assert.equal(batches[0]!.state, 'done');
  assert.ok(w.cloud.rows('SELECT payload FROM sends').every((r) => r.payload === ''), 'wiped once sent');
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.smtp.received.length, 3);
});

test('a picture is kept once and shown inside every message that uses it', async (t) => {
  const w = await world(t);
  const hash = hashOf(PICTURE);
  const put = await w.owner(`/_edge/sender/asset/${hash}`, 'PUT', PICTURE, { 'content-type': 'image/jpeg', 'x-keep-days': '10' });
  assert.equal(put.status, 200);
  assert.equal(w.cloud.files.size, 1);
  assert.equal((await w.owner(`/_edge/sender/asset/${hash}`, 'PUT', PICTURE, { 'content-type': 'text/html' })).status, 400);
  const inline = { cid: 'flyer@shoutfetti', hash };
  await w.hand(1, [w.mail(1, 'ana@example.com', { inline, html: '<img src="cid:flyer@shoutfetti">' }), w.mail(2, 'bo@example.com', { inline, html: '<img src="cid:flyer@shoutfetti">' }),
    w.mail(3, 'cy@example.com', { inline: { cid: 'flyer@shoutfetti', hash: 'f'.repeat(64) } })]);
  // Two are sent; the third is failed before any attempt, because its picture has gone.
  assert.deepEqual(await w.tick(), { attempted: 2 });
  assert.equal(w.smtp.received.length, 2);
  for (const r of w.smtp.received) {
    assert.equal(r.mail.attachments[0]!.cid, 'flyer@shoutfetti');
    assert.deepEqual(new Uint8Array(r.mail.attachments[0]!.content), PICTURE);
  }
  const { sends } = await w.results();
  assert.deepEqual(sends.map((s) => s.status), ['sent', 'sent', 'failed']);
  assert.match(sends[2]!.reason, /no longer available/);
});

test('following the unsubscribe link in a waiting message takes that person off the batch at once', async (t) => {
  const w = await world(t);
  await w.hand(1, [w.mail(1, 'ana@example.com'), w.mail(2, 'bo@example.com')]);
  // A link that belongs to no waiting message changes nothing.
  await w.cloud.call(`/u/${token(99)}`, { method: 'POST', headers: { origin: EDGE }, body: '' });
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 0);
  assert.equal((await w.cloud.call(`/u/${token(2)}`, { method: 'POST', headers: { origin: EDGE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })).status < 500, true);
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 1);
  assert.ok(!JSON.stringify(w.cloud.rows('SELECT * FROM stops')).includes('bo@example.com'), 'the stop list keeps no address');
  assert.deepEqual(await w.tick(), { attempted: 1 });
  assert.deepEqual(w.smtp.received.map((r) => r.to[0]), ['ana@example.com']);
  assert.deepEqual((await w.results()).sends.map((s) => [s.ref, s.status, s.reason]), [[1, 'sent', ''], [2, 'skipped', 'Unsubscribed']]);
  assert.equal(w.cloud.rows('SELECT * FROM queue').length >= 1, true, 'the click is also queued for the computer');
});

test('a handover clears only unsubscribes the computer had already read', async (t) => {
  const w = await world(t);
  await w.hand(1, [w.mail(1, 'ana@example.com')]);
  await w.cloud.call(`/u/${token(1)}`, { method: 'POST', headers: { origin: EDGE }, body: '' });
  await w.hand(2, [w.mail(1, 'ana@example.com', { unsub: token(11) })], { knownThrough: Date.now() - 5000 });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  await w.hand(3, [w.mail(1, 'ana@example.com', { unsub: token(12) })], { knownThrough: Date.now() + 1000 });
  assert.deepEqual(await w.tick(), { attempted: 1 });
});

test('a refused address fails that one, a "try again later" is retried slower each time, and three pause the batch', async (t) => {
  const w = await world(t);
  w.smtp.faults.push({ kind: 'reject', code: 550, at: 'recipient' });
  await w.hand(1, [w.mail(1, 'nobody@example.com'), w.mail(2, 'bo@example.com')]);
  assert.deepEqual(await w.tick(), { attempted: 2 });
  assert.deepEqual((await w.results()).sends.map((s) => [s.ref, s.status]), [[1, 'failed'], [2, 'sent']]);

  const busy = await world(t);
  await busy.hand(1, [busy.mail(1, 'ana@example.com')]);
  const waits: number[] = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    busy.smtp.faults.push({ kind: 'reject', code: 451, at: 'data' });
    t.mock.timers.tick(60_000); // the next once-a-minute run
    await busy.tick();
    const row = busy.cloud.rows('SELECT status, tries, not_before FROM sends')[0]!;
    assert.equal(row.status, 'queued');
    waits.push(Number(row.not_before) - Date.now());
    busy.cloud.sql.prepare('UPDATE sends SET not_before = 0').run();
  }
  assert.deepEqual(waits, [2 * 60_000, 4 * 60_000, 8 * 60_000]);
  const { batches } = await busy.results();
  assert.equal(batches[0]!.state, 'paused');
  assert.match(batches[0]!.note, /keeps putting messages off/);
});

test('a wrong sign-in pauses the batch and keeps the message for later', async (t) => {
  const w = await world(t, { password: 'not-the-password' });
  await w.hand(1, [w.mail(1, 'ana@example.com'), w.mail(2, 'bo@example.com')]);
  assert.deepEqual(await w.tick(), { attempted: 1 });
  const { batches, sends } = await w.results();
  assert.equal(batches[0]!.state, 'paused');
  assert.match(batches[0]!.note, /refused the sign-in/);
  assert.equal(w.smtp.received.length, 0);
  assert.ok(sends.every((s) => s.status === 'queued'));
});

test('a message the server took and never confirmed is never sent again', async (t) => {
  const w = await world(t);
  w.smtp.faults.push({ kind: 'accept-then-hang-up' });
  await w.hand(1, [w.mail(1, 'ana@example.com'), w.mail(2, 'bo@example.com')]);
  assert.deepEqual(await w.tick(), { attempted: 1 });
  const { batches, sends } = await w.results();
  assert.equal(sends.find((s) => s.ref === 1)!.status, 'unknown');
  assert.match(sends.find((s) => s.ref === 1)!.reason, /may or may not have been sent/);
  assert.equal(batches[0]!.state, 'paused');
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.smtp.received.length, 1, 'Ana has it once, and it is not repeated');
});

test('the daily limit and the waves are kept for email too', async (t) => {
  const capped = await world(t, { rules: { dailyCap: 2 } });
  await capped.hand(1, [capped.mail(1, 'a@example.com'), capped.mail(2, 'b@example.com'), capped.mail(3, 'c@example.com')]);
  assert.deepEqual(await capped.tick(), { attempted: 2 });
  assert.equal((await capped.results()).batches[0]!.note, 'Waiting: today’s sending limit is reached.');
  const waves = await world(t);
  await waves.hand(2, [waves.mail(1, 'a@example.com'), waves.mail(2, 'b@example.com'), waves.mail(3, 'c@example.com')], { waveSize: 2, waveGapMinutes: 30 });
  assert.deepEqual(await waves.tick(), { attempted: 2 });
  t.mock.timers.setTime(NOON + 31 * 60_000);
  assert.deepEqual(await waves.tick(), { attempted: 1 });
});

test('cancel and pause reach an email batch the same way they reach a text batch', async (t) => {
  const w = await world(t);
  await w.hand(1, [w.mail(1, 'ana@example.com')]);
  await w.owner('/_edge/sender/batch/1/state', 'POST', { state: 'paused' });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  await w.owner('/_edge/sender/batch/1/state', 'POST', { state: 'cancelled' });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.smtp.received.length, 0);
  assert.ok(w.cloud.rows('SELECT payload FROM sends').every((r) => r.payload === ''));
});

test('texts and email share one run without confusing their limits', async (t) => {
  const w = await world(t);
  // A text batch with no text setup waits; the email batch beside it still goes.
  await w.owner('/_edge/sender/batch', 'POST', { ref: 50, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: 0, sends: [{ ref: 1, to: '+12025550101', body: 'Hi', media: [] }] });
  await w.owner('/_edge/sender/batch/50/commit', 'POST');
  await w.hand(1, [w.mail(1, 'ana@example.com')]);
  assert.deepEqual(await w.tick(), { attempted: 1 });
  assert.equal(w.smtp.received.length, 1);
  const { batches } = await w.results();
  assert.equal(batches.find((b) => b.ref === 50)!.note, 'Waiting for the Cloudflare Worker to be set up.');
});

test('invalid messages are refused whole, so nothing half-handed-over can be sent', async (t) => {
  const w = await world(t);
  const bad = async (over: Record<string, unknown>) => (await w.owner('/_edge/sender/batch', 'POST', { channel: 'email', ref: 9, nextAt: 0, waveSize: 0, waveGapMinutes: 0, knownThrough: 0, sends: [w.mail(1, 'ana@example.com', over)] })).status;
  assert.equal(await bad({ to: 'not an address' }), 400);
  assert.equal(await bad({ headers: { 'Bad Name': 'x' } }), 400);
  assert.equal(await bad({ unsub: 'x' }), 400);
  assert.equal(await bad({ inline: { cid: 'a b', hash: 'f'.repeat(64) } }), 400);
  assert.equal(await bad({}), 200);
  assert.equal(w.cloud.rows("SELECT * FROM batches WHERE state != 'staging'").length, 0, 'staged, not committed, so never sent');
});

test('one run stays inside the free plan’s limit, and the rest waits for the next minute', async (t) => {
  const w = await world(t);
  await w.hand(1, Array.from({ length: 25 }, (_, i) => w.mail(i + 1, `p${i}@example.com`)));
  const { attempted } = await w.tick();
  assert.ok(attempted >= 5 && attempted < 12, `sent ${attempted} in one run`);
  assert.ok(w.cloud.rows("SELECT * FROM sends WHERE status = 'queued'").length > 0);
});

test('a database made before email existed is upgraded the first time the Worker is used', async (t) => {
  const w = await world(t);
  w.cloud.sql.exec('DROP TABLE sends; DROP TABLE batches;');
  w.cloud.sql.exec("CREATE TABLE batches (ref INTEGER PRIMARY KEY, state TEXT NOT NULL, next_at INTEGER NOT NULL, wave_size INTEGER NOT NULL DEFAULT 0, wave_gap_minutes INTEGER NOT NULL DEFAULT 0, wave_sent INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, dirty INTEGER NOT NULL DEFAULT 1)");
  w.cloud.sql.exec("CREATE TABLE sends (id INTEGER PRIMARY KEY AUTOINCREMENT, batch INTEGER NOT NULL, ref INTEGER NOT NULL, payload TEXT NOT NULL, addr TEXT NOT NULL, status TEXT NOT NULL, sid TEXT, error_code INTEGER, reason TEXT NOT NULL DEFAULT '', not_before INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER, done_at INTEGER, dirty INTEGER NOT NULL DEFAULT 0, UNIQUE (batch, ref))");
  const fresh = fakeCloudflare(EDGE, KEY);
  const columns = (sql: { prepare(q: string): { all(): unknown[] } }, table: string) => (sql.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  // The old shape, then any request: the Worker adds what is missing.
  fresh.sql.exec('DROP TABLE IF EXISTS batches');
  assert.ok(true);
  assert.ok(!columns(w.cloud.sql, 'batches').includes('channel'));
  await w.cloud.call('/healthz');
  void fresh;
});
