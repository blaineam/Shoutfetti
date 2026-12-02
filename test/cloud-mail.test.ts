// Sending email from the Cloudflare Worker, end to end: this computer's app (CloudSender, EdgeSync,
// EmailSender), the Worker's own code (edge/), a stand-in for D1, and the pretend mail server.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { runSender } from '../edge/sender.ts';
import { fakeCloudflare } from '../scripts/fake-cloudflare.ts';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { nodeConnect } from '../scripts/node-socket.ts';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { CloudSender } from '../src/server/edge/cloud.ts';
import { EdgeSync } from '../src/server/edge/sync.ts';
import { resolveUnknownEmail } from '../src/server/email/campaign.ts';
import { EmailSender } from '../src/server/email/sender.ts';
import { saveEmailSettings, saveServer, write as writeMail } from '../src/server/email/settings.ts';
import { emailStatus, makeEmailContext, setEmailLive } from '../src/server/email/status.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { saveFlyer } from '../src/server/flyers.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { controlRun, startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { makeContext } from '../src/server/texting/status.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';

const EDGE = 'https://shoutfetti-test.example.workers.dev';
const KEY = 'k'.repeat(40);
const NOON = Date.parse('2027-03-17T17:00:00Z');
const ANA = 'ana@example.com';
const BO = 'bo@example.com';
const CY = 'cy@example.com';
const sleep = async () => {};
/** Node's fetch, but refusing what Cloudflare's runtime refuses. */
const workersFetch: typeof fetch = async (input, init) => {
  if (init?.redirect === 'error') throw new TypeError("Invalid redirect value (the Workers runtime has no 'error')");
  return fetch(input, init);
};

async function world(t: TestContext, options: { cloud?: boolean; host?: string; port?: number; security?: 'tls' | 'starttls' | 'none' } = {}) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const smtp = await startFakeSmtp();
  const folder = mkdtempSync(join(tmpdir(), 'cloudmail-'));
  writeFileSync(join(folder, 'edge.key'), KEY);
  const db = openDb(':memory:');
  t.after(async () => { await smtp.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_EDGE_URL: EDGE });
  const box = new SecretBox(randomBytes(32));
  const source = { async fetch() { return { messages: [], cursor: { validity: 'v', uid: 0 }, more: false }; } };
  const mailCtx = makeEmailContext(db, config, box, () => Date.now(), () => source, async () => 'ok');
  const textCtx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co' }, 't');
  saveEmailSettings(db, {
    fromName: 'Test Co', fromAddress: 'news@shop.example', replyTo: 'owner@example.com', postalAddress: 'PO Box 1, Springfield',
    secondsBetween: 1, cloudSending: options.cloud ?? true,
  }, 't');
  saveServer(db, box, 'smtp', { host: options.host ?? '127.0.0.1', port: options.port ?? smtp.port, security: options.security ?? 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password }, 't');
  // The connection test is the computer's own business, and is covered elsewhere.
  writeMail(db, 'verified', true);
  setEmailLive(db, config, true, true, 't', Date.now());
  const worker = fakeCloudflare(EDGE, KEY, { ALLOW_PLAIN_SMTP: '1' });
  const edge = new EdgeSync(textCtx, config, () => Date.now(), async (url, init) => worker.call(String(url).slice(EDGE.length), init as RequestInit));
  const cloud = new CloudSender(textCtx, edge, () => Date.now(), mailCtx);
  const local = new EmailSender(mailCtx);
  const app = createApp(db, config, box, textCtx, mailCtx);
  edge.attach((request) => app.fetch(request));

  const advance = (ms: number) => t.mock.timers.tick(ms);
  const person = (firstName: string, email: string) => {
    const c = createContact(db, { firstName, email }, 't');
    seedOptIn(db, c.id, 'email');
    return c;
  };
  const send = (extra: Record<string, unknown> = {}, options2 = {}) => {
    const c = saveCampaign(db, {
      channel: 'email', name: 'News', subject: [{ type: 'text', text: 'News for ' }, { type: 'field', field: 'first_name', fallback: 'you' }],
      parts: [{ type: 'text', text: 'Big news this week.' }], ...extra,
    }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, options2, 't', Date.now());
  };
  const cron = () => runSender(worker.env, { sleep, fetch: workersFetch, connect: nodeConnect });
  const connect = async (times = 8) => {
    for (let i = 0; i < times; i++) {
      advance(31_000);
      await edge.pull();
      await cloud.tick();
    }
  };
  const runs = () => db.prepare('SELECT * FROM runs ORDER BY id').all();
  const outbox = () => db.prepare("SELECT to_email, status, reason FROM email_outbox WHERE kind = 'campaign' ORDER BY id").all();
  return { smtp, db, config, mailCtx, worker, edge, cloud, local, app, advance, person, send, cron, connect, runs, outbox };
}

test('turning it on gives the Worker the mail server and rules, sealed, and shows ready', async (t) => {
  const w = await world(t);
  await w.connect(3);
  const status = emailStatus(w.db, w.config);
  assert.deepEqual([status.cloud.available, status.cloud.ready, status.cloud.problem], [true, true, '']);
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'mailer'").length, 1);
  assert.ok(!JSON.stringify(w.worker.rows('SELECT * FROM meta')).includes(FAKE_MAIL.password), 'the mail password is sealed');
});

test('Cloudflare cannot use port 25, and says so; a protected connection to a real server is fine', async (t) => {
  const port25 = await world(t, { port: 25 });
  await port25.connect(3);
  assert.equal(emailStatus(port25.db, port25.config).cloud.ready, false);
  assert.match(emailStatus(port25.db, port25.config).cloud.problem, /port 25/);
  // (An unencrypted connection to a server that is not this computer is already refused when it is saved.)
  const good = await world(t, { host: 'smtp.example.com', port: 587, security: 'starttls' });
  await good.connect(3);
  assert.equal(emailStatus(good.db, good.config).cloud.ready, true);
});

test('an approved email send is handed over, and this computer does not send it', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send();
  assert.equal(w.runs()[0]!.cloud, 'pending');
  for (let i = 0; i < 5; i++) { await w.local.tick(); w.advance(1100); }
  assert.equal(w.smtp.received.length, 0, 'the computer leaves a handed-over send alone');
  await w.connect(4);
  assert.equal(w.runs()[0]!.cloud, 'active');
  assert.equal(w.worker.rows('SELECT * FROM sends').length, 2);
  assert.ok(!JSON.stringify(w.worker.rows('SELECT payload FROM sends')).includes('Big news'), 'the message is sealed on the Worker');
});

test('the Worker emails while this computer is off, and History catches up when it is back', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO); w.person('Cy', CY);
  w.send();
  await w.connect(5);

  // From here this computer does nothing at all: only the Worker's own clock runs.
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 3 });
  assert.deepEqual(w.smtp.received.map((r) => r.to[0]), [ANA, BO, CY]);
  const first = w.smtp.received[0]!;
  assert.equal(first.mail.subject, 'News for Ana');
  assert.match(String(first.mail.html), /Big news this week\./);
  assert.match(first.header('List-Unsubscribe'), new RegExp(`<${EDGE}/u/[A-Za-z0-9_-]{40,}>`));
  assert.equal(first.header('List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  assert.equal(first.mail.replyTo?.value[0]?.address, 'owner@example.com');
  assert.ok(w.outbox().every((r) => r.status === 'queued'), 'the computer has not heard yet');

  await w.connect(5);
  assert.deepEqual(w.outbox().map((r) => r.status), ['sent', 'sent', 'sent']);
  assert.equal(w.runs()[0]!.state, 'done');
  assert.equal(w.worker.rows('SELECT * FROM sends WHERE dirty = 1').length, 0, 'acknowledged');
});

test('the link in a waiting message unsubscribes that person at once, even with the computer off', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send();
  await w.connect(5);
  // The second token belongs to the second person. A click on it reaches the Worker, not this computer.
  const tokens = w.worker.rows('SELECT token FROM mail_tokens ORDER BY rowid').map((r) => String(r.token));
  assert.equal(tokens.length, 2);
  const click = await w.worker.call(`/u/${tokens[1]}`, { method: 'POST', headers: { origin: EDGE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.ok(click.status < 500);
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 1 });
  assert.deepEqual(w.smtp.received.map((r) => r.to[0]), [ANA]);

  // The computer wakes, reads the click from the queue, and applies it to the contact.
  await w.connect(5);
  assert.equal(getContact(w.db, 2).emailStatus, 'opted_out');
  assert.deepEqual(w.outbox().map((r) => [r.to_email, r.status === 'sent' ? 'sent' : 'not sent']), [[ANA, 'sent'], [BO, 'not sent']]);
});

test('someone who opts out here after the hand-over is taken off the Worker', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send({}, { sendAt: NOON + 3600_000 });
  await w.connect(5);
  assert.equal(w.worker.rows("SELECT * FROM sends WHERE status = 'queued'").length, 2);
  setConsent(w.db, 2, { channel: 'email', status: 'opted_out', source: 'You' }, 'owner');
  await w.connect(4);
  assert.equal(w.worker.rows("SELECT * FROM sends WHERE status = 'skipped'").length, 1);
  w.advance(3600_000);
  await w.cron();
  assert.deepEqual(w.smtp.received.map((r) => r.to[0]), [ANA]);
});

test('someone opted out before the hand-over is never handed over', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send();
  setConsent(w.db, 2, { channel: 'email', status: 'opted_out', source: 'You' }, 'owner');
  await w.connect(5);
  assert.equal(w.worker.rows('SELECT * FROM sends').length, 1);
});

test('a flyer picture goes over once per picture and arrives inside each email', async (t) => {
  const w = await world(t);
  await w.connect(3);
  const flyer = saveFlyer(w.db, { name: 'Sale', doc: flyerTemplates(DEFAULT_STYLE_KIT)[0]!.doc }, 't');
  w.person('Ana', ANA); w.person('Bo', BO);
  w.send({ flyerId: flyer.id });
  await w.connect(6);
  assert.equal(w.runs()[0]!.cloud, 'active');
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 2 });
  for (const r of w.smtp.received) {
    assert.equal(r.mail.attachments.length, 1);
    assert.equal(r.mail.attachments[0]!.contentType, 'image/jpeg');
    assert.ok(r.mail.attachments[0]!.content.length > 1000);
  }
  assert.ok(w.worker.files.size >= 1 && w.worker.files.size <= 2, 'kept by hash, not per message');
});

test('pause, resume and cancel here reach the Worker for email too', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA);
  w.send({}, { sendAt: NOON + 600_000 });
  await w.connect(5);
  controlRun(w.db, 1, 'pause', 'owner', Date.now());
  await w.connect(3);
  assert.equal(w.worker.rows('SELECT state FROM batches')[0]!.state, 'paused');
  w.advance(900_000);
  assert.deepEqual(await w.cron(), { attempted: 0 });
  controlRun(w.db, 1, 'resume', 'owner', Date.now());
  await w.connect(3);
  assert.deepEqual(await w.cron(), { attempted: 1 });

  const second = await world(t);
  await second.connect(3);
  second.person('Ana', ANA);
  second.send({}, { sendAt: NOON + 600_000 });
  await second.connect(5);
  controlRun(second.db, 1, 'cancel', 'owner', Date.now());
  await second.connect(3);
  second.advance(900_000);
  assert.deepEqual(await second.cron(), { attempted: 0 });
  assert.equal(second.smtp.received.length, 0);
});

test('a message the server never confirmed shows here, and cannot be retried from here', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA); w.person('Bo', BO);
  w.smtp.faults.push({ kind: 'accept-then-hang-up' });
  w.send();
  await w.connect(5);
  w.advance(60_000);
  await w.cron();
  await w.connect(5);
  assert.deepEqual(w.outbox().map((r) => r.status), ['unknown', 'queued']);
  assert.equal(w.runs()[0]!.state, 'paused');
  const id = Number(w.db.prepare("SELECT id FROM email_outbox WHERE status = 'unknown'").get()!.id);
  assert.throws(() => resolveUnknownEmail(w.db, id, 'retry', 'owner', Date.now()), /sent from the Cloudflare Worker/);
  resolveUnknownEmail(w.db, id, 'sent', 'owner', Date.now());
});

test('switching it off takes unstarted email sends back and removes the sign-in from the Worker', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA);
  w.send();
  assert.equal(w.runs()[0]!.cloud, 'pending');
  saveEmailSettings(w.db, { cloudSending: false }, 't');
  await w.connect(4);
  assert.equal(w.runs()[0]!.cloud, '', 'handed back to this computer');
  assert.equal(w.worker.rows("SELECT * FROM meta WHERE key = 'mailer'").length, 0);
  for (let i = 0; i < 5; i++) { await w.local.tick(); w.advance(1100); }
  assert.equal(w.smtp.received.length, 1, 'and sent from here, once');
});

test('with it off, or not ready yet, email is sent from this computer as before', async (t) => {
  const off = await world(t, { cloud: false });
  off.person('Ana', ANA);
  off.send();
  assert.equal(off.runs()[0]!.cloud, '');
  const early = await world(t);
  early.person('Ana', ANA);
  early.send();
  assert.equal(early.runs()[0]!.cloud, '', 'switched on, but the Worker has not been given the server yet');
});

test('texts and email can both be sent from the Worker at once', async (t) => {
  const w = await world(t);
  await w.connect(3);
  w.person('Ana', ANA);
  w.send();
  await w.connect(5);
  assert.equal(emailStatus(w.db, w.config).cloud.runs, 1);
  w.advance(60_000);
  assert.deepEqual(await w.cron(), { attempted: 1 });
});

void [BO, CY];
