// The Worker's phone relay (edge/phone.ts), run for real against a fake D1: the iPhone's shortcut talks to the Worker, so texts the
// computer approved still go out while the computer is off.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { LOOSE_BASE } from '../edge/phone.ts';
import { runSender } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const PHONE_KEY = `sfp_${'p'.repeat(32)}`;
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';
// 12:00 in Chicago, inside the 10 to 19 sending hours.
const NOON = Date.parse('2027-03-17T17:00:00Z');
const OWNER = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const sleep = async () => {};

const SETUP = {
  keyHash: createHash('sha256').update(PHONE_KEY).digest('hex'), origin: EDGE,
  rules: { timeZones: ['America/Chicago'], startHour: 10, endHour: 19, dailyCap: 100, secondsBetween: 1 },
  stopReply: 'Test Co: You are unsubscribed.', helpReply: 'Test Co: For help, call 555.',
};

async function world(t: TestContext, setup: Record<string, unknown> | null = {}) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const cloud = fakeCloudflare(EDGE, KEY);
  const owner = (path: string, method: string, body?: unknown) => cloud.call(path, { method, headers: OWNER, body: body === undefined ? undefined : JSON.stringify(body) });
  if (setup) assert.equal((await owner('/_edge/phone/setup', 'PUT', { ...SETUP, ...setup })).status, 200);
  const phone = async (path: string, body: unknown = {}, key = PHONE_KEY, method = 'POST') =>
    cloud.call(`/hooks/phone/${path}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) });
  type Handed = { texts: Array<{ id: number; to: string; body: string }>; pictures: Array<{ id: number; to: string; body: string; picture: string }>; waitSeconds: number };
  const next = async (max = 30, v = 2) => (await (await phone('next', { max, v })).json()) as Handed;
  const hand = async (ref: number, people: Array<{ ref: number; to: string; body?: string; media?: string[] }>, options: Record<string, unknown> = {}) => {
    const response = await owner('/_edge/sender/batch', 'POST', {
      channel: 'phone', ref, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: Date.now() - 1000, ...options,
      sends: people.map((p) => ({ ref: p.ref, to: p.to, body: p.body ?? `Hello ${p.ref}`, media: p.media ?? [] })),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await owner(`/_edge/sender/batch/${ref}/commit`, 'POST')).status, 200);
  };
  const results = async () => (await (await owner('/_edge/sender/results', 'GET')).json()) as {
    batches: Array<{ ref: number; state: string; note: string }>;
    sends: Array<{ id: number; batch: number; ref: number; status: string; sid: string | null; reason: string }>;
  };
  const queue = () => cloud.rows('SELECT path, body FROM queue').map((r) => ({ path: r.path as string, ...JSON.parse(Buffer.from(String(r.body), 'base64').toString()) as { from: string; body: string; replied: string } }));
  return { cloud, owner, phone, next, hand, results, queue, advance: (ms: number) => t.mock.timers.tick(ms) };
}

test('the phone relay does not exist until the computer sets it up, and says nothing about itself to anyone else', async (t) => {
  const w = await world(t, null);
  for (const path of ['next', 'done', 'incoming']) assert.equal((await w.phone(path)).status, 401);
  assert.equal((await w.phone('picture/abcdefgh.jpg', {}, PHONE_KEY, 'GET')).status, 401);
  await w.owner('/_edge/phone/setup', 'PUT', SETUP);
  for (const key of ['', 'sfp_short', `sfp_${'q'.repeat(32)}`, PHONE_KEY.slice(0, -1) + 'x']) {
    const response = await w.phone('next', {}, key);
    assert.equal(response.status, 401);
    assert.equal(await response.text(), 'Not accepted', 'the same answer however it is wrong');
  }
  assert.equal((await w.phone('next')).status, 200);
});

test('setup is checked, only the owner may use it, and the phone’s key is never kept', async (t) => {
  const w = await world(t, null);
  for (const bad of [{ ...SETUP, keyHash: 'nope' }, { ...SETUP, origin: 'http://x.example' }, { ...SETUP, rules: { ...SETUP.rules, startHour: 19, endHour: 10 } }, { ...SETUP, stopReply: 'x'.repeat(400) }]) {
    assert.equal((await w.owner('/_edge/phone/setup', 'PUT', bad)).status, 400);
  }
  assert.equal((await w.cloud.call('/_edge/phone/status')).status, 401);
  await w.owner('/_edge/phone/setup', 'PUT', SETUP);
  await w.hand(1, [{ ref: 1, to: ANA, body: 'A very private message' }]);
  await w.next();
  const dump = JSON.stringify([w.cloud.rows('SELECT * FROM meta'), w.cloud.rows('SELECT * FROM sends'), w.cloud.rows('SELECT * FROM queue')]);
  for (const secret of [PHONE_KEY, SETUP.keyHash, ANA, '2025550101', 'A very private message']) assert.ok(!dump.includes(secret), `${secret} must not be readable in the database`);
});

test('a committed batch is given to the phone once, in order, and what it reports is kept for the computer', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 11, to: ANA }, { ref: 12, to: BO }, { ref: 13, to: CY }]);
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to), [ANA, BO, CY]);
  assert.ok(given.waitSeconds >= 5);
  assert.equal((await w.next()).texts.length, 0, 'never given twice');
  await w.phone('done', { id: given.texts[0]!.id, ok: true });
  await w.phone('done', { results: [{ id: given.texts[1]!.id, ok: false, error: 'Not delivered' }, { id: given.texts[2]!.id, ok: true }] });
  const found = await w.results();
  assert.deepEqual(found.sends.map((s) => [s.ref, s.status]).sort(), [[11, 'sent'], [12, 'failed'], [13, 'sent']]);
  assert.ok(found.sends.filter((s) => s.status === 'sent').every((s) => s.sid?.startsWith('phone-')));
  assert.equal(found.batches.find((b) => b.ref === 1)?.state, 'done');
  // The words and numbers are wiped the moment each text is settled.
  assert.ok(w.cloud.rows('SELECT payload FROM sends').every((r) => r.payload === ''));
  // A report for something it was never given, or twice, changes nothing.
  await w.phone('done', { id: 9999, ok: true });
  await w.phone('done', { id: given.texts[0]!.id, ok: false, error: 'again' });
  assert.equal((await w.results()).sends.find((s) => s.ref === 11)?.status, 'sent');
});

test('campaign texts wait for sending hours and the daily limit, replies do not, and waves are honored', async (t) => {
  const w = await world(t, { rules: { ...SETUP.rules, dailyCap: 2 } });
  await w.hand(1, [{ ref: 1, to: ANA }, { ref: 2, to: BO }, { ref: 3, to: CY }]);
  const two = await w.next();
  assert.equal(two.texts.length, 2, 'the daily limit');
  assert.equal((await w.next()).texts.length, 0);
  await w.phone('done', { results: two.texts.map((x) => ({ id: x.id, ok: true })) });
  w.advance(25 * 3600 * 1000);
  assert.equal((await w.next()).texts.length, 1, 'the next day');

  const night = await world(t);
  await night.hand(1, [{ ref: 1, to: ANA }]);
  await night.hand(LOOSE_BASE + 7, [{ ref: 7, to: BO, body: 'Reply' }], { nextAt: 0 });
  night.advance(9 * 3600 * 1000); // 21:00 in Chicago, after the 19:00 end
  const at = await night.next();
  assert.deepEqual(at.texts.map((x) => x.to), [BO], 'only the reply goes at night');
  night.advance(14 * 3600 * 1000); // 11:00 the next morning
  assert.deepEqual((await night.next()).texts.map((x) => x.to), [ANA]);

  const waves = await world(t);
  await waves.hand(1, [{ ref: 1, to: ANA }, { ref: 2, to: BO }, { ref: 3, to: CY }], { waveSize: 2, waveGapMinutes: 30 });
  const wave = await waves.next();
  assert.equal(wave.texts.length, 2, 'a wave of two');
  assert.equal((await waves.next()).texts.length, 0, 'then the wait');
  await waves.phone('done', { results: wave.texts.map((x) => ({ id: x.id, ok: true })) });
  waves.advance(31 * 60 * 1000);
  assert.equal((await waves.next()).texts.length, 1);
});

test('a STOP is honored at once: the stop list, what is queued, one confirmation, and the computer is told', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: ANA }, { ref: 2, to: BO }]);
  const reply = await (await w.phone('incoming', { from: '(202) 555-0101', body: 'stop' })).json() as { ok: boolean };
  assert.equal(reply.ok, true);
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => [x.to, x.body]).sort(), [[ANA, 'Test Co: You are unsubscribed.'], [BO, 'Hello 2']].sort(), 'Ana gets only her confirmation');
  assert.equal(w.cloud.rows('SELECT status FROM sends WHERE ref = 1')[0]!.status, 'skipped');
  assert.deepEqual(w.queue().map((q) => [q.path, q.from, q.body, q.replied]), [['/hooks/phone/incoming', ANA, 'stop', 'stop']]);
  // Again: still stopped, no second confirmation, and the computer still hears it.
  await w.phone('incoming', { from: ANA, body: 'STOP' });
  assert.equal((await w.next()).texts.length, 0);
  assert.equal(w.queue().length, 2);
  // Not a STOP: kept for the computer, nothing answered, nothing stopped.
  await w.phone('incoming', { from: CY, body: 'Yes, see you at five' });
  assert.equal(w.queue().at(-1)!.replied, '');
  assert.equal(w.cloud.rows('SELECT * FROM stops').length, 1);
  // No usable number: nothing kept.
  const before = w.queue().length;
  await w.phone('incoming', { from: 'friend@icloud.com', body: 'STOP' });
  assert.equal(w.queue().length, before);
});

test('HELP is answered once a day, and the stop list also protects texts handed over later', async (t) => {
  const w = await world(t);
  await w.phone('incoming', { from: BO, body: 'HELP' });
  await w.phone('incoming', { from: BO, body: 'help' });
  const first = await w.next();
  assert.deepEqual(first.texts.map((x) => x.body), ['Test Co: For help, call 555.']);
  await w.phone('done', { id: first.texts[0]!.id, ok: true });
  w.advance(25 * 3600 * 1000);
  await w.phone('incoming', { from: BO, body: 'HELP' });
  assert.equal((await w.next()).texts.length, 1);
  // Handed over after a STOP, with a stale "known through": still skipped, because the STOP is newer.
  await w.phone('incoming', { from: ANA, body: 'STOP' });
  await w.next();
  await w.hand(2, [{ ref: 1, to: ANA }], { knownThrough: Date.now() - 3600_000 });
  assert.equal((await w.next()).texts.filter((x) => x.to === ANA).length, 0);
});

test('a picture is fetched with the key and attached; an older shortcut is given its public address in the words', async (t) => {
  const w = await world(t);
  const name = 'abcdefghijkl.jpg';
  await w.owner(`/_edge/media/${name}`, 'PUT').then(() => {});
  await w.cloud.call(`/_edge/media/${name}`, { method: 'PUT', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'image/jpeg' }, body: new Uint8Array([1, 2, 3, 4]) });
  await w.hand(1, [{ ref: 1, to: ANA, body: 'Look!', media: [`${EDGE}/m/${name}`] }, { ref: 2, to: BO, body: 'Look!', media: [`${EDGE}/m/${name}`] }]);
  const mine = await w.next(1, 2);
  assert.equal(mine.pictures.length, 1);
  assert.equal(mine.pictures[0]!.picture, `${EDGE}/hooks/phone/picture/${name}`);
  assert.ok(!/https?:\/\//.test(mine.pictures[0]!.body));
  const old = await w.next(1, 1);
  assert.equal(old.pictures.length, 0, 'nothing an older shortcut would ignore and leave stuck');
  assert.equal(old.texts[0]!.body, `Look!\n${EDGE}/m/${name}`);
  const file = await w.phone(`picture/${name}`, {}, PHONE_KEY, 'GET');
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/jpeg');
  assert.equal((await w.phone(`picture/${name}`, {}, 'sfp_wrongwrongwrongwrongwrong', 'GET')).status, 401);
  assert.equal((await w.phone('picture/..%2Fsecret', {}, PHONE_KEY, 'GET')).status, 404);
  assert.equal((await w.phone('picture/zzzzzzzzzz.jpg', {}, PHONE_KEY, 'GET')).status, 404);
});

test('texts the phone took and never reported are marked unknown and pause the batch, never sent again; many failures pause too', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: ANA }, { ref: 2, to: BO }, { ref: 3, to: CY }]);
  const taken = await w.next(1);
  assert.equal(taken.texts.length, 1);
  w.advance(31 * 60 * 1000);
  await runSender(w.cloud.env, { sleep });
  const found = await w.results();
  assert.equal(found.sends.find((s) => s.ref === 1)?.status, 'unknown');
  assert.equal(found.batches.find((b) => b.ref === 1)?.state, 'paused');
  assert.equal((await w.next()).texts.length, 0, 'a paused batch gives nothing');

  const bad = await world(t);
  await bad.hand(1, Array.from({ length: 6 }, (_, i) => ({ ref: i + 1, to: `+1202555020${i}` })));
  const six = await bad.next(6);
  await bad.phone('done', { results: six.texts.map((x) => ({ id: x.id, ok: false, error: 'Could not send' })) });
  assert.equal((await bad.results()).batches.find((b) => b.ref === 1)?.state, 'paused');
});

test('the Worker never sends a phone batch through Twilio, and a reply left for a day is dropped', async (t) => {
  const w = await world(t);
  await w.hand(1, [{ ref: 1, to: ANA }]);
  assert.deepEqual(await runSender(w.cloud.env, { sleep }), { attempted: 0 });
  await w.hand(LOOSE_BASE + 5, [{ ref: 5, to: BO, body: 'Welcome' }], { nextAt: 0 });
  w.advance(25 * 3600 * 1000);
  await runSender(w.cloud.env, { sleep });
  assert.equal((await w.results()).sends.find((s) => s.ref === 5)?.status, 'skipped');
  assert.equal((await w.next()).texts.filter((x) => x.to === BO).length, 0);
});

test('the computer can ask when the phone last came, and can switch the relay off', async (t) => {
  const w = await world(t);
  const before = await (await w.owner('/_edge/phone/status', 'GET')).json() as { ready: boolean; seen: number };
  assert.deepEqual([before.ready, before.seen], [true, 0]);
  await w.next();
  assert.equal(((await (await w.owner('/_edge/phone/status', 'GET')).json()) as { seen: number }).seen, Date.now());
  await w.hand(1, [{ ref: 1, to: ANA }]);
  assert.equal((await w.owner('/_edge/phone', 'DELETE')).status, 200);
  assert.equal((await w.phone('next')).status, 401, 'switched off, so the phone is turned away');
  assert.equal((await w.results()).batches.find((b) => b.ref === 1)?.state, 'paused');
});

// ---- The Worker wakes the phone ------------------------------------------------------------------

import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { nodeConnect } from '../scripts/node-socket.ts';

async function wakeWorld(t: TestContext, wake: { address: string; from: string } | null = { address: 'owner@example.com', from: 'owner@sunny.example' }) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const cloud = fakeCloudflare(EDGE, KEY, { ALLOW_PLAIN_SMTP: '1' });
  const owner = (path: string, method: string, body?: unknown) => cloud.call(path, { method, headers: OWNER, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await owner('/_edge/phone/setup', 'PUT', { ...SETUP, ...(wake ? { wake } : {}) })).status, 200);
  assert.equal((await owner('/_edge/mailer/setup', 'PUT', {
    server: { host: '127.0.0.1', port: smtp.port, security: 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password },
    ehlo: 'sunny.example', rules: { dailyCap: 100, secondsBetween: 0 },
  })).status, 200);
  const phone = (path: string, body: unknown = {}) => cloud.call(`/hooks/phone/${path}`, { method: 'POST', headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const hand = async (ref: number, people: Array<{ ref: number; to: string; body?: string }>) => {
    assert.equal((await owner('/_edge/sender/batch', 'POST', { channel: 'phone', ref, nextAt: Date.now(), waveSize: 0, waveGapMinutes: 0, knownThrough: Date.now() - 1000, sends: people.map((p) => ({ ref: p.ref, to: p.to, body: p.body ?? 'Hi', media: [] })) })).status, 200);
    assert.equal((await owner(`/_edge/sender/batch/${ref}/commit`, 'POST')).status, 200);
  };
  const tick = () => runSender(cloud.env, { sleep, connect: nodeConnect });
  return { smtp, cloud, owner, phone, hand, tick, advance: (ms: number) => t.mock.timers.tick(ms) };
}

test('the Worker emails the wake-up itself when texts are due and the phone has not come, and only the count is said', async (t) => {
  const w = await wakeWorld(t);
  await w.tick();
  assert.equal(w.smtp.received.length, 0, 'nothing is waiting');
  await w.hand(1, [{ ref: 1, to: ANA, body: 'A very private message' }]);
  w.advance(1000);
  await w.tick();
  assert.equal(w.smtp.received.length, 0, 'a shortcut that is running gets a moment first');
  w.advance(60_000);
  await w.tick();
  assert.equal(w.smtp.received.length, 1);
  const mail = w.smtp.received[0]!;
  assert.equal(mail.header('subject'), 'Shoutfetti wake');
  assert.deepEqual(mail.to, ['owner@example.com']);
  assert.ok(mail.raw.includes('owner@sunny.example'));
  assert.ok(!mail.raw.includes('A very private message') && !mail.raw.includes(ANA), 'never who or what');
  w.advance(60_000);
  await w.tick();
  assert.equal(w.smtp.received.length, 1, 'not again within ten minutes');
  const status = await (await w.owner('/_edge/phone/status', 'GET')).json() as { wakeReady: boolean; wakeAt: number };
  assert.equal(status.wakeReady, true);
  assert.equal(status.wakeAt, Date.now() - 60_000);
});

test('no wake-up once the phone has come, outside sending hours, without an address or a mail server, or more than six an hour', async (t) => {
  const came = await wakeWorld(t);
  await came.hand(1, [{ ref: 1, to: ANA }]);
  came.advance(30_000);
  await came.phone('next');
  came.advance(120_000);
  await came.tick();
  assert.equal(came.smtp.received.length, 0, 'the phone came for it');

  const night = await wakeWorld(t);
  await night.hand(1, [{ ref: 1, to: ANA }]);
  night.advance(9 * 3600 * 1000); // 21:00 in Chicago
  await night.tick();
  assert.equal(night.smtp.received.length, 0, 'campaign texts wait for morning without waking anyone');

  const none = await wakeWorld(t, null);
  await none.hand(1, [{ ref: 1, to: ANA }]);
  none.advance(120_000);
  await none.tick();
  assert.equal(none.smtp.received.length, 0, 'no address to send to');
  assert.equal(((await (await none.owner('/_edge/phone/status', 'GET')).json()) as { wakeReady: boolean }).wakeReady, false);

  const many = await wakeWorld(t);
  await many.hand(1, [{ ref: 1, to: ANA }]);
  const at: number[] = [];
  for (let i = 0; i < 12; i++) {
    many.advance(i % 2 ? 3 * 60 * 1000 : 11 * 60 * 1000);
    const before = many.smtp.received.length;
    await many.tick();
    if (many.smtp.received.length > before) at.push(Date.now());
  }
  assert.ok(at.length >= 3, 'it keeps trying while the phone does not come');
  assert.ok(at.every((time, i) => i === 0 || time - at[i - 1]! >= 10 * 60 * 1000), 'never closer than ten minutes');
  assert.ok(at.every((time) => at.filter((x) => x <= time && time - x < 3600_000).length <= 6), 'never more than six in an hour');
});

test('a reply that waits for the phone also wakes it, even at night', async (t) => {
  const w = await wakeWorld(t);
  w.advance(9 * 3600 * 1000);
  await w.phone('incoming', { from: BO, body: 'HELP' });
  w.advance(60_000);
  await w.tick();
  assert.equal(w.smtp.received.length, 1);
});
