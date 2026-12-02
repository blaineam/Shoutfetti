// The Worker's sender (edge/sender.ts), run for real against a fake D1 and the pretend Twilio.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { runSender, type SenderSetup } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
// 12:00 in Chicago, inside the 10 to 19 sending hours.
const NOON = Date.parse('2027-03-17T17:00:00Z');
const AUTH = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const sleep = async () => {};
/** Node's fetch, but refusing what Cloudflare's runtime refuses, so a test cannot pass where the real Worker would fail. */
const workersFetch: typeof fetch = async (input, init) => {
  if (init?.redirect === 'error') throw new TypeError("Invalid redirect value, must be one of 'follow' or 'manual' (the Workers runtime has no 'error')");
  return fetch(input, init);
};

const SETUP: SenderSetup = {
  accountSid: FAKE.accountSid, authToken: FAKE.authToken, sender: FAKE.number, origin: EDGE,
  rules: { timeZones: ['America/Chicago'], startHour: 10, endHour: 19, dailyCap: 100, secondsBetween: 1 },
};

async function world(t: TestContext, setup: Partial<SenderSetup> | null = {}) {
  // A test may make several worlds; they share one clock, set back to noon each time.
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const twilio = await startFakeTwilio();
  t.after(() => twilio.close());
  const cloud = fakeCloudflare(EDGE, KEY, { TWILIO_API: twilio.origin });
  const owner = (path: string, method: string, body?: unknown) =>
    cloud.call(path, { method, headers: AUTH, body: body === undefined ? undefined : JSON.stringify(body) });
  if (setup) assert.equal((await owner('/_edge/sender/setup', 'PUT', { ...SETUP, ...setup })).status, 200);
  const tick = () => runSender(cloud.env, { sleep, fetch: workersFetch });
  /** Hands over a batch the way the computer does: staged, then committed. */
  const hand = async (ref: number, people: Array<{ ref: number; to: string; body?: string }>, options: Record<string, unknown> = {}) => {
    const response = await owner('/_edge/sender/batch', 'POST', {
      ref, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: Date.now() - 1000, ...options,
      sends: people.map((p) => ({ ref: p.ref, to: p.to, body: p.body ?? `Hello ${p.ref}`, media: [] })),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await owner(`/_edge/sender/batch/${ref}/commit`, 'POST')).status, 200);
  };
  const results = async () => (await (await owner('/_edge/sender/results', 'GET')).json()) as {
    batches: Array<{ ref: number; state: string; note: string; nextAt: number }>;
    sends: Array<{ id: number; ref: number; status: string; sid: string | null; reason: string; errorCode: number | null }>;
  };
  return { twilio, cloud, owner, tick, hand, results };
}

const stopWebhook = (twilio: Awaited<ReturnType<typeof startFakeTwilio>>, from: string, params: Record<string, string> = {}) =>
  twilio.webhook(`${EDGE}/hooks/twilio/inbound`, { From: from, To: FAKE.number, Body: 'STOP', MessageSid: 'SM1', ...params });

test('without setup the Worker holds no Twilio secret and sends nothing', async (t) => {
  const w = await world(t, null);
  const response = await w.owner('/_edge/sender/batch', 'POST', { ref: 1, nextAt: 0, waveSize: 0, waveGapMinutes: 0, knownThrough: 0, sends: [{ ref: 1, to: '+12025550101', body: 'Hi', media: [] }] });
  assert.equal(response.status, 200);
  await w.owner('/_edge/sender/batch/1/commit', 'POST');
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.twilio.sends.length, 0);
  assert.equal(w.cloud.rows("SELECT * FROM meta WHERE key = 'sender'").length, 0);
});

test('setup is checked, and nothing but the owner may use any of it', async (t) => {
  const w = await world(t, null);
  for (const bad of [{ ...SETUP, accountSid: 'nope' }, { ...SETUP, sender: '12025550100' }, { ...SETUP, origin: 'http://x.example' },
    { ...SETUP, rules: { ...SETUP.rules, timeZones: ['Not/AZone'] } }, { ...SETUP, rules: { ...SETUP.rules, startHour: 19, endHour: 10 } }]) {
    assert.equal((await w.owner('/_edge/sender/setup', 'PUT', bad)).status, 400);
  }
  for (const path of ['/_edge/sender/status', '/_edge/sender/results']) {
    assert.equal((await w.cloud.call(path)).status, 401);
    assert.equal((await w.cloud.call(path, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  }
});

test('the Twilio sign-in, numbers and messages are sealed in the database', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101', body: 'A very private message' }]);
  const dump = JSON.stringify([w.cloud.rows('SELECT * FROM meta'), w.cloud.rows('SELECT * FROM sends'), w.cloud.rows('SELECT * FROM stops')]);
  for (const secret of [FAKE.authToken, '+12025550101', '2025550101', 'A very private message', FAKE.accountSid]) {
    assert.ok(!dump.includes(secret), `${secret} must not be readable in the database`);
  }
  // A different EDGE_KEY cannot open any of it: nothing is sent, and nothing breaks.
  const wrong = { ...w.cloud.env, EDGE_KEY: 'x'.repeat(40) };
  assert.deepEqual(await runSender(wrong, { sleep }), { attempted: 0 });
  assert.equal(w.twilio.sends.length, 0);
});

test('a committed batch is sent in order, then its numbers and words are wiped', async (t) => {
  const w = await world(t);
  await w.hand(7, [{ ref: 11, to: '+12025550101' }, { ref: 12, to: '+12025550102' }, { ref: 13, to: '+12025550103' }]);
  assert.deepEqual(await w.tick(), { attempted: 3 });
  assert.deepEqual(w.twilio.sends.map((s) => s.to), ['+12025550101', '+12025550102', '+12025550103']);
  assert.equal(w.twilio.sends[0]!.statusCallback, `${EDGE}/hooks/twilio/status`);
  assert.equal(w.twilio.state.authorizationsSeen[0], `Basic ${btoa(`${FAKE.accountSid}:${FAKE.authToken}`)}`);
  const { batches, sends } = await w.results();
  assert.deepEqual(sends.map((s) => [s.ref, s.status, Boolean(s.sid)]), [[11, 'sent', true], [12, 'sent', true], [13, 'sent', true]]);
  assert.equal(batches[0]!.state, 'done');
  assert.ok(w.cloud.rows('SELECT payload FROM sends').every((r) => r.payload === ''), 'the number and message are gone once sent');
  // The same batch cannot be handed over twice, so a retry cannot double-send.
  const again = await w.owner('/_edge/sender/batch', 'POST', { ref: 7, nextAt: 0, waveSize: 0, waveGapMinutes: 0, knownThrough: 0, sends: [{ ref: 11, to: '+12025550101', body: 'x', media: [] }] });
  assert.equal(again.status, 409);
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.twilio.sends.length, 3);
});

test('an uncommitted batch is never sent, and acknowledged results stop being returned', async (t) => {
  const w = await world(t);
  await w.owner('/_edge/sender/batch', 'POST', { ref: 3, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: 0, sends: [{ ref: 1, to: '+12025550101', body: 'Hi', media: [] }] });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  await w.owner('/_edge/sender/batch/3/commit', 'POST');
  assert.deepEqual(await w.tick(), { attempted: 1 });
  const first = await w.results();
  assert.equal(first.sends.length, 1);
  await w.owner('/_edge/sender/ack', 'POST', { sends: first.sends.map((s) => s.id), batches: first.batches.map((b) => b.ref) });
  assert.deepEqual(await w.results(), { batches: [], sends: [] });
});

test('nothing goes out before sending hours, and it waits for them', async (t) => {
  const w = await world(t);
  t.mock.timers.setTime(Date.parse('2027-03-17T11:00:00Z')); // 06:00 in Chicago
  await w.hand(1, [{ ref: 1, to: '+12025550101' }]);
  assert.deepEqual(await w.tick(), { attempted: 0 });
  const { batches } = await w.results();
  assert.equal(batches[0]!.note, 'Waiting for sending hours.');
  assert.equal(new Date(batches[0]!.nextAt).toISOString(), '2027-03-17T15:00:00.000Z');
  t.mock.timers.setTime(Date.parse('2027-03-17T15:00:00Z'));
  assert.deepEqual(await w.tick(), { attempted: 1 });
});

test('the daily limit and the waves are kept', async (t) => {
  const w = await world(t, { rules: { ...SETUP.rules, dailyCap: 2 } });
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }, { ref: 3, to: '+12025550103' }]);
  assert.deepEqual(await w.tick(), { attempted: 2 });
  assert.equal((await w.results()).batches[0]!.note, 'Waiting: today’s sending limit is reached.');

  const waves = await world(t);
  await waves.hand(2, [{ ref: 1, to: '+12025550111' }, { ref: 2, to: '+12025550112' }, { ref: 3, to: '+12025550113' }], { waveSize: 2, waveGapMinutes: 30 });
  assert.deepEqual(await waves.tick(), { attempted: 2 });
  assert.equal((await waves.results()).batches[0]!.note, 'Waiting for the next wave.');
  t.mock.timers.setTime(NOON + 31 * 60_000);
  assert.deepEqual(await waves.tick(), { attempted: 1 });
});

test('a signed STOP blocks the number at once; an unsigned one is ignored', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  // Forged: wrong token, so it must change nothing.
  const forged = w.twilio.webhook(`${EDGE}/hooks/twilio/inbound`, { From: '+12025550101', Body: 'STOP', To: FAKE.number }, 'someone-elses-token');
  assert.equal((await w.cloud.call('/hooks/twilio/inbound', { ...forged })).status, 200);
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 0);
  // Signed, as Twilio sends it.
  const real = stopWebhook(w.twilio, '+12025550101');
  assert.equal((await w.cloud.call('/hooks/twilio/inbound', { ...real })).status, 200);
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 1);
  assert.ok(!JSON.stringify(w.cloud.rows('SELECT * FROM stops')).includes('2025550101'), 'the stop list keeps no number');
  assert.deepEqual(await w.tick(), { attempted: 1 });
  assert.deepEqual(w.twilio.sends.map((s) => s.to), ['+12025550102']);
  const { sends } = await w.results();
  assert.deepEqual(sends.map((s) => [s.ref, s.status, s.reason]), [[1, 'skipped', 'Opted out'], [2, 'sent', '']]);
  // Both reports are still queued for the computer, which checks the signature again itself.
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 2);
});

test('a STOP in words, and Twilio’s own opt-out flag, both count; an ordinary reply does not', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }, { ref: 3, to: '+12025550103' }]);
  for (const [from, params] of [['+12025550101', { Body: 'stop please' }], ['+12025550102', { Body: 'bye', OptOutType: 'STOP' }], ['+12025550103', { Body: 'thanks!' }]] as const) {
    await w.cloud.call('/hooks/twilio/inbound', { ...stopWebhook(w.twilio, from, params) });
  }
  assert.deepEqual(await w.tick(), { attempted: 1 });
  assert.deepEqual(w.twilio.sends.map((s) => s.to), ['+12025550103']);
});

test('a handover clears only STOPs the computer had already read', async (t) => {
  const w = await world(t);
  await w.cloud.call('/hooks/twilio/inbound', { ...stopWebhook(w.twilio, '+12025550101') }); // no batch yet, but nothing is set up for it? it is
  // The computer read everything up to a moment BEFORE this STOP: the STOP stands.
  await w.hand(1, [{ ref: 1, to: '+12025550101' }], { knownThrough: Date.now() - 5000 });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal((await w.results()).sends[0]!.status, 'skipped');
  // It read past the STOP and still approved the person (they rejoined): cleared.
  await w.hand(2, [{ ref: 1, to: '+12025550101' }], { knownThrough: Date.now() + 1000 });
  assert.deepEqual(await w.tick(), { attempted: 1 });
});

test('cancel stops the rest and wipes it; pause and resume work', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  await w.owner('/_edge/sender/batch/1/state', 'POST', { state: 'paused' });
  assert.deepEqual(await w.tick(), { attempted: 0 });
  await w.owner('/_edge/sender/batch/1/state', 'POST', { state: 'sending', nextAt: Date.now() });
  assert.deepEqual(await w.tick(), { attempted: 2 });

  const cancelled = await world(t);
  await cancelled.hand(2, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  await cancelled.owner('/_edge/sender/batch/2/state', 'POST', { state: 'cancelled' });
  assert.deepEqual(await cancelled.tick(), { attempted: 0 });
  assert.deepEqual((await cancelled.results()).sends.map((s) => s.status), ['cancelled', 'cancelled']);
  assert.ok(cancelled.cloud.rows('SELECT payload FROM sends').every((r) => r.payload === ''));
});

test('the computer can take a person off a queued batch', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  await w.owner('/_edge/sender/skip', 'POST', { batch: 1, refs: [2], reason: 'Their phone number changed' });
  assert.deepEqual(await w.tick(), { attempted: 1 });
  assert.deepEqual((await w.results()).sends.map((s) => [s.ref, s.status, s.reason]), [[1, 'sent', ''], [2, 'skipped', 'Their phone number changed']]);
});

test('what Twilio refuses is failed, a busy answer is retried, a wrong sign-in pauses the batch', async (t) => {
  const rejected = await world(t);
  rejected.twilio.faults.push({ kind: 'reject', status: 400, code: 21211 });
  await rejected.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  assert.deepEqual(await rejected.tick(), { attempted: 2 });
  assert.deepEqual((await rejected.results()).sends.map((s) => [s.status, s.errorCode]), [['failed', 21211], ['sent', null]]);

  const busy = await world(t);
  busy.twilio.faults.push({ kind: 'reject', status: 429 });
  await busy.hand(1, [{ ref: 1, to: '+12025550101' }]);
  assert.deepEqual(await busy.tick(), { attempted: 1 });
  assert.equal(busy.cloud.rows('SELECT status, not_before FROM sends')[0]!.status, 'queued');
  assert.equal(busy.cloud.rows('SELECT not_before FROM sends')[0]!.not_before, NOON + 60_000);

  const auth = await world(t);
  auth.twilio.faults.push({ kind: 'reject', status: 401 });
  await auth.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  assert.deepEqual(await auth.tick(), { attempted: 1 });
  const state = (await auth.results()).batches[0]!;
  assert.equal(state.state, 'paused');
  assert.match(state.note, /Check the account sign-in/);
});

test('a send with no clear answer is never repeated, and pauses the batch', async (t) => {
  const w = await world(t);
  w.twilio.faults.push({ kind: 'accept-then-fail' });
  await w.hand(1, [{ ref: 1, to: '+12025550101' }, { ref: 2, to: '+12025550102' }]);
  assert.deepEqual(await w.tick(), { attempted: 1 });
  const { batches, sends } = await w.results();
  assert.equal(sends.find((s) => s.ref === 1)!.status, 'unknown');
  assert.match(sends.find((s) => s.ref === 1)!.reason, /may or may not have been sent/);
  assert.equal(batches[0]!.state, 'paused');
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal(w.twilio.sends.length, 1, 'the person is not texted a second time');
});

test('five failures in ten pause the batch', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 5; i++) w.twilio.faults.push({ kind: 'reject', status: 400, code: 30000 + i });
  await w.hand(1, Array.from({ length: 8 }, (_, i) => ({ ref: i + 1, to: `+1202555010${i}` })));
  await w.tick();
  const { batches } = await w.results();
  assert.equal(batches[0]!.state, 'paused');
  assert.match(batches[0]!.note, /many recent messages failed/);
});

test('delivery reports are kept for the computer, and out-of-order ones cannot undo a final state', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }]);
  await w.tick();
  const sid = w.cloud.rows('SELECT sid FROM sends')[0]!.sid as string;
  const report = (status: string, extra: Record<string, string> = {}) =>
    w.cloud.call('/hooks/twilio/status', { ...w.twilio.webhook(`${EDGE}/hooks/twilio/status`, { MessageSid: sid, MessageStatus: status, ...extra }) });
  await report('delivered');
  assert.equal((await w.results()).sends[0]!.status, 'delivered');
  await report('sent');
  assert.equal(w.cloud.rows('SELECT status FROM sends')[0]!.status, 'delivered');
  assert.equal(w.cloud.rows('SELECT * FROM queue').length, 2, 'both reports are also queued for the computer');
});

test('Twilio saying a number opted out at the carrier puts it on the stop list', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }]);
  await w.tick();
  const sid = w.cloud.rows('SELECT sid FROM sends')[0]!.sid as string;
  await w.cloud.call('/hooks/twilio/status', { ...w.twilio.webhook(`${EDGE}/hooks/twilio/status`, { MessageSid: sid, MessageStatus: 'undelivered', ErrorCode: '21610' }) });
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 1);
  assert.equal((await w.results()).sends[0]!.errorCode, 21610);
});

test('switching it off removes the sign-in and pauses what is waiting', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: '+12025550101' }]);
  assert.equal((await w.owner('/_edge/sender', 'DELETE')).status, 200);
  assert.equal(w.cloud.rows("SELECT * FROM meta WHERE key = 'sender'").length, 0);
  assert.deepEqual(await w.tick(), { attempted: 0 });
  assert.equal((await w.results()).batches[0]!.state, 'paused');
});

test('one run stays inside the free plan’s limit on database calls', async (t) => {
  const w = await world(t, { rules: { ...SETUP.rules, secondsBetween: 0 } });
  await w.hand(1, Array.from({ length: 60 }, (_, i) => ({ ref: i + 1, to: `+1202555${String(1000 + i)}` })));
  const { attempted } = await w.tick();
  assert.ok(attempted > 5 && attempted < 20, `sent ${attempted} in one run`);
  assert.ok(w.cloud.rows("SELECT * FROM sends WHERE status = 'queued'").length > 0, 'the rest waits for the next minute');
});
