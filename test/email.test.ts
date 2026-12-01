import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { createApp } from '../src/server/app.ts';
import { createBackup, restoreBackup } from '../src/server/backup.ts';
import { planSend, practiceSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import {
  consentHistory, createContact, deleteContact, editContact, getContact, listContacts, seedOptIn, setConsent,
} from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { resolveUnknownEmail, testEmail } from '../src/server/email/campaign.ts';
import { composeCampaign } from '../src/server/email/compose.ts';
import { listNotices, reviewEmailHold } from '../src/server/email/events.ts';
import { type MailCursor, type MailSource, ownWords } from '../src/server/email/mailbox.ts';
import { EmailSender, emailIsLive } from '../src/server/email/sender.ts';
import { saveEmailSettings, saveServer } from '../src/server/email/settings.ts';
import { emailStatus, makeEmailContext, setEmailLive, testMailConnection } from '../src/server/email/status.ts';
import { makeToken, openToken } from '../src/server/email/tokens.ts';
import { classify } from '../src/server/email/transport.ts';
import { isSnsUrl, snsStringToSign } from '../src/server/email/webhooks.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { saveFlyer } from '../src/server/flyers.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { controlRun, startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTextingSettings, write as writeTexting } from '../src/server/texting/settings.ts';
import { makeContext } from '../src/server/texting/status.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOON = Date.parse('2027-03-17T17:00:00Z');
const ANA = 'ana@example.com';
const BO = 'bo@example.com';
const OWNER = 'owner@example.com';
const LIST = 'unsubscribe@shop.example';

async function world(t: TestContext, { live = true, imap = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  const smtp = await startFakeSmtp();
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent' });
  const box = new SecretBox(randomBytes(32));
  const mailbox = { queue: [] as Array<{ raw: string; at: number }>, down: false, fetches: 0, uid: 0 };
  const source: MailSource = {
    async fetch(cursor: MailCursor | null) {
      mailbox.fetches++;
      if (mailbox.down) throw new Error('mailbox unreachable');
      const after = cursor?.uid ?? 0;
      const all = mailbox.queue.map((m, i) => ({ key: `v:${i + 1}`, raw: Buffer.from(m.raw), at: m.at }));
      return { messages: all.slice(after), cursor: { validity: 'v', uid: all.length }, more: false };
    },
  };
  const certificates: Record<string, string> = {};
  const visited: string[] = [];
  const ctx = makeEmailContext(db, config, box, () => Date.now(), () => source, async (url) => {
    visited.push(url);
    return certificates[url] ?? 'ok';
  });
  saveSettings(db, { businessName: 'Test Co' }, 't');
  saveEmailSettings(db, {
    fromName: 'Test Co', fromAddress: 'news@shop.example', replyTo: OWNER, postalAddress: 'PO Box 1, Springfield',
    secondsBetween: 1,
  }, 't');
  saveServer(db, box, 'smtp', { host: '127.0.0.1', port: smtp.port, security: 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password }, 't');
  if (imap) {
    saveServer(db, box, 'imap', { host: '127.0.0.1', port: 1143, security: 'none', username: 'u', password: 'p' }, 't');
    saveEmailSettings(db, { unsubscribeAddress: LIST }, 't');
  }
  await testMailConnection(ctx, 't');
  if (live) setEmailLive(db, config, true, true, 't', Date.now());
  const sender = new EmailSender(ctx);
  const texting = makeContext(db, config, box, receive);
  const app = createApp(db, config, box, texting, ctx);
  t.after(async () => { await smtp.close(); db.close(); });

  const advance = (ms: number) => t.mock.timers.tick(ms);
  const run = async (times = 8) => {
    for (let i = 0; i < times; i++) {
      await sender.tick();
      advance(1100);
    }
  };
  const person = (firstName: string, email: string, optedIn = true) => {
    const c = createContact(db, { firstName, email }, 't');
    if (optedIn) seedOptIn(db, c.id, 'email');
    return c;
  };
  const campaign = (extra: Record<string, unknown> = {}) =>
    saveCampaign(db, {
      channel: 'email', name: 'News',
      subject: [{ type: 'text', text: 'News for ' }, { type: 'field', field: 'first_name', fallback: 'you' }],
      parts: [{ type: 'text', text: 'Big news! See https://shop.example/a?x=1&y=2.' }], ...extra,
    }, 't');
  const send = (campaignId: number, options = {}) => startSend(db, campaignId, planSend(db, campaignId, 't').planId, options, 't', Date.now());
  const rows = (where = "kind = 'campaign'") => db.prepare(`SELECT * FROM email_outbox WHERE ${where} ORDER BY id`).all() as Array<Record<string, any>>;
  const statuses = () => rows().map((r) => r.status);
  const runRow = (id: number) => db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, any>;
  const to = (address: string) => smtp.received.filter((m) => m.to.includes(address));
  const request = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`${config.origin}${path}`, { ...init, headers: { host: 'localhost:8787', ...init.headers } });
  const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    request(path, { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });
  const arrive = (raw: string) => mailbox.queue.push({ raw: raw.replaceAll('\n', '\r\n'), at: Date.now() });
  return { smtp, db, config, box, ctx, sender, app, advance, run, person, campaign, send, rows, statuses, runRow, to, request, form, mailbox, arrive, certificates, visited };
}

const pathOf = (header: string, origin: string) => header.match(/<(http[^>]+)>/)![1]!.slice(origin.length);

test('an email carries what the law and mail providers ask for', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  await w.run();
  const [m] = w.to(ANA);
  assert.equal(m!.mail.subject, 'News for Ana');
  assert.equal(m!.header('List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  const link = m!.header('List-Unsubscribe');
  assert.match(link, /^<http:\/\/localhost:8787\/u\/[A-Za-z0-9_-]+>$/, 'no mail address without a mailbox to read it');
  assert.ok(!link.includes('ana'), 'the address is not readable in the link');
  for (const body of [m!.mail.text!, String(m!.mail.html)]) {
    assert.match(body, /PO Box 1, Springfield/);
    assert.match(body, /promotional email from Test Co/);
    assert.match(body, /\/u\/[A-Za-z0-9_-]{40,}/);
  }
  assert.match(String(m!.mail.html), /<a href="https:\/\/shop\.example\/a\?x=1&amp;y=2">/);
  assert.match(String(m!.mail.html), /prefers-color-scheme:dark/);
  assert.match(m!.header('X-Shoutfetti-Id'), /^[a-f0-9]{24}$/);
});

test('contact details cannot inject HTML or extra headers', async (t) => {
  const w = await world(t);
  const c = w.person('Ana', ANA);
  w.db.prepare('UPDATE contacts SET first_name = ? WHERE id = ?').run('<img src=x onerror=1>\r\nBcc: evil@example.com', c.id);
  w.send(w.campaign({ parts: [{ type: 'field', field: 'first_name', fallback: '' }] }).id);
  await w.run();
  const [m] = w.smtp.received;
  assert.deepEqual(m!.to, [ANA]);
  assert.equal(m!.header('Bcc'), '');
  assert.ok(!String(m!.mail.html).includes('<img src=x'));
});

test('a flyer travels inside the email with its words as a description', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const flyer = saveFlyer(w.db, { name: 'F', doc: flyerTemplates(DEFAULT_STYLE_KIT).find((x) => x.key === 'thank-you')!.doc }, 't');
  w.send(w.campaign({ flyerId: flyer.id }).id);
  await w.run();
  const [m] = w.smtp.received;
  const [picture] = m!.mail.attachments;
  assert.equal(picture!.contentType, 'image/jpeg');
  assert.equal(picture!.contentDisposition, 'inline');
  assert.match(m!.raw, /alt=3D"Thank You\. Ana,|alt="Thank You\. Ana,/);
  assert.match(m!.mail.text!, /\[Picture: Thank You/);
});

test('only opted-in addresses, once each, and never before real email is on', async (t) => {
  const w = await world(t, { live: false });
  w.person('Ana', ANA);
  w.person('Twin', ANA);
  w.person('Bo', BO, false);
  const c = w.campaign();
  assert.throws(() => w.send(c.id), /switched off/);
  assert.throws(() => testEmail(w.db, c.id, 1, 't', Date.now()), /switched off/);
  const practice = planSend(w.db, c.id, 't');
  assert.equal(practiceSend(w.db, c.id, practice.planId, 't').simulated, 2);
  await w.run();
  assert.equal(w.smtp.received.length, 0);
  setEmailLive(w.db, w.config, true, true, 't', Date.now());
  const result = w.send(c.id);
  assert.deepEqual([result.queued, result.skipped], [1, 2]);
  await w.run();
  assert.equal(w.smtp.received.length, 1);
  assert.equal(w.runRow(result.runId).state, 'done');
  assert.throws(() => w.send(c.id), /already has this message/);
});

test('real email needs the footer details, a tested server, https and your go-ahead', async (t) => {
  const w = await world(t, { live: false });
  assert.throws(() => setEmailLive(w.db, w.config, true, false, 't'), /sending domain/);
  saveEmailSettings(w.db, { postalAddress: '' }, 't');
  assert.throws(() => setEmailLive(w.db, w.config, true, true, 't'), /postal address/);
  saveEmailSettings(w.db, { postalAddress: 'PO Box 1', unsubscribeAddress: LIST }, 't');
  assert.throws(() => setEmailLive(w.db, w.config, true, true, 't'), /would be missed/);
  saveEmailSettings(w.db, { unsubscribeAddress: '' }, 't');
  saveServer(w.db, w.box, 'smtp', { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'u', password: 'p' }, 't');
  assert.throws(() => setEmailLive(w.db, w.config, true, true, 't'), /Test the mail connection.*https/);
  assert.throws(() => saveServer(w.db, w.box, 'smtp', { host: 'smtp.example.com', port: 25, security: 'none' }, 't'), /unencrypted/);
  assert.throws(() => saveServer(w.db, w.box, 'smtp', { host: 'other.example.com', port: 587, security: 'starttls', username: 'u' }, 't'), /password/);
  assert.ok(!JSON.stringify(emailStatus(w.db, w.config)).includes(FAKE_MAIL.password));
  assert.equal(emailIsLive(w.db), false);
});

test('unsubscribing: opening the link changes nothing, the button or one-click does it', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  w.send(w.campaign().id, { waveSize: 2, waveGapMinutes: 5 });
  await w.run();
  const path = pathOf(w.to(ANA)[0]!.header('List-Unsubscribe'), w.config.origin);
  const opened = await w.request(path);
  assert.equal(opened.status, 200);
  assert.match(await opened.text(), /a•••@example\.com/);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_in', 'a link scanner must not unsubscribe anyone');
  // RFC 8058: a POST with no cookie, sign-in or Origin, answered without a redirect.
  const oneClick = await w.form(path, { 'List-Unsubscribe': 'One-Click' });
  assert.equal(oneClick.status, 200);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_out');
  const boPath = pathOf(w.to(BO)[0]!.header('List-Unsubscribe'), w.config.origin);
  assert.equal((await w.form(boPath, {}, { origin: 'null' })).status, 200);
  assert.equal(getContact(w.db, bo.id).emailStatus, 'opted_out');
  assert.equal((await w.form('/u/' + 'A'.repeat(80), {})).status, 400);
  assert.equal((await w.form(path.slice(0, -2) + 'zz', {})).status, 400, 'a changed link is refused');
  assert.throws(() => w.send(w.campaign().id), /Nobody/);
});

test('unsubscribe links still work with email off, after deletion and after a restore', async (t) => {
  const w = await world(t, { live: false });
  const ana = w.person('Ana', ANA);
  const token = makeToken(w.db, { purpose: 'unsubscribe', address: ANA, at: Date.now() });
  deleteContact(w.db, ana.id, 't');
  assert.equal((await w.form(`/u/${token}`, {})).status, 200);
  assert.equal(createContact(w.db, { email: ANA }, 't').emailStatus, 'opted_out');
  assert.equal(openToken(w.db, token, 'confirm'), null, 'one kind of link cannot be used as the other');

  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-mail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = openDb(dir);
  const old = makeToken(db, { purpose: 'unsubscribe', address: BO, at: Date.now() });
  const file = createBackup(db, dir, join(dir, 'backups'));
  db.close();
  restoreBackup(file, dir);
  db = openDb(dir);
  assert.equal(openToken(db, old, 'unsubscribe')?.address, BO);
  db.close();
});

test('an unsubscribe during a wave, or a changed address, stops that email', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  const cy = w.person('Cy', 'cy@example.com');
  const dee = w.person('Dee', 'dee@example.com');
  w.send(w.campaign().id, { waveSize: 1, waveGapMinutes: 10 });
  await w.run();
  setConsent(w.db, bo.id, { channel: 'email', status: 'opted_out' }, 't');
  editContact(w.db, cy.id, { ...getContact(w.db, cy.id), email: 'new@example.com' }, 't');
  seedOptIn(w.db, cy.id, 'email');
  w.db.prepare("UPDATE contacts SET email_status = 'pending' WHERE id = ?").run(dee.id);
  for (let i = 0; i < 4; i++) { w.advance(11 * MINUTE); await w.run(3); }
  assert.deepEqual(w.smtp.received.map((m) => m.to[0]), [ANA]);
});

test('nothing resembling a placeholder can be emailed, in the subject or the body', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.send(w.campaign().id);
  w.db.exec("UPDATE email_outbox SET subject = 'Hi {name}' WHERE id = 1; UPDATE email_outbox SET body = 'Dear [first name]' WHERE id = 2");
  await w.run();
  assert.equal(w.smtp.received.length, 0);
  assert.throws(() => w.campaign({ subject: [{ type: 'text', text: 'Hi {x}' }] }), /curly brace/);
});

test('each kind of mail server answer is handled, and an unclear send is never repeated', async (t) => {
  assert.equal(classify({ code: 'ESOCKET', message: 'connect ECONNREFUSED', command: 'CONN' }).outcome, 'busy');
  assert.equal(classify({ code: 'ETIMEDOUT', message: 'Timeout', command: 'DATA' }).outcome, 'unknown');
  assert.equal(classify({ code: 'ETIMEDOUT', message: 'Timeout', command: 'CONN' }).outcome, 'unknown', 'a bare timeout may be after the message');
  assert.equal(classify({ responseCode: 451, message: 'later' }).outcome, 'busy');
  assert.equal(classify({ responseCode: 550, message: 'no such user <x@y.com>' }).outcome, 'rejected');
  assert.ok(!classify({ responseCode: 550, message: 'no such user <x@y.com>' }).message.includes('x@y.com'));

  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  w.person('Cy', 'cy@example.com');
  const { runId } = w.send(w.campaign().id);
  w.smtp.faults.push({ kind: 'reject', code: 550, at: 'recipient' }, { kind: 'reject', code: 451, at: 'data' }, { kind: 'accept-then-hang-up' });
  await w.run(12);
  assert.deepEqual(w.statuses(), ['failed', 'queued', 'unknown']);
  assert.equal(w.runRow(runId).state, 'paused');
  w.advance(HOUR / 2);
  await w.run();
  assert.equal(w.to('cy@example.com').length, 1, 'not repeated by itself');
  resolveUnknownEmail(w.db, 3, 'sent', 't', Date.now());
  controlRun(w.db, runId, 'resume', 't', Date.now());
  await w.run();
  assert.equal(w.to(BO).length, 1, 'the one put off is tried again later');
  assert.equal(w.to('cy@example.com').length, 1);
});

test('a bad sign-in pauses the send and keeps its emails', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  saveServer(w.db, w.box, 'smtp', { host: '127.0.0.1', port: w.smtp.port, security: 'none', username: FAKE_MAIL.username, password: 'wrong' }, 't');
  const { runId } = w.send(w.campaign().id);
  await w.run();
  assert.equal(w.runRow(runId).state, 'paused');
  assert.deepEqual(w.statuses(), ['queued']);
});

test('after a crash in mid-send, a restart does not send it again', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  const { runId } = w.send(w.campaign().id);
  w.db.exec("UPDATE email_outbox SET status = 'sending' WHERE id = 1");
  const restarted = new EmailSender(w.ctx);
  for (let i = 0; i < 5; i++) { await restarted.tick(); w.advance(1100); }
  assert.deepEqual(w.statuses(), ['unknown', 'queued']);
  assert.equal(w.runRow(runId).state, 'paused');
  assert.equal(w.smtp.received.length, 0);
});

test('the daily limit, scheduling and missed times apply to email', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  w.person('Bo', BO);
  saveEmailSettings(w.db, { dailyCap: 1 }, 't');
  w.send(w.campaign().id);
  await w.run();
  assert.equal(w.smtp.received.length, 1);
  const later = w.send(w.campaign({ name: 'Later' }).id, { sendAt: Date.now() + HOUR });
  w.advance(2 * DAY);
  await w.run();
  assert.equal(w.runRow(later.runId).state, 'held');
});

test('texting and email sends do not close or hold each other', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  const email = w.send(w.campaign().id, { sendAt: Date.now() + 10 * MINUTE });
  // Overdue by hours: only the email sender may decide what happens to it.
  w.advance(3 * HOUR);
  writeTexting(w.db, 'live', true);
  saveTextingSettings(w.db, { forwardTo: '2025550150' }, 't');
  const texts = new Sender(makeContext(w.db, w.config, w.box, receive));
  (texts as unknown as { catchUp: () => Promise<void> }).catchUp = async () => {};
  const fakeCredentials = { accountSid: `AC${'0'.repeat(32)}`, sealedToken: w.box.seal('x'), sender: '+12025550199', number: '+12025550199' };
  writeTexting(w.db, 'twilio', fakeCredentials);
  writeTexting(w.db, 'heartbeat', Date.now() - 5 * HOUR);
  await texts.tick();
  assert.equal(w.runRow(email.runId).state, 'scheduled', 'the text sender leaves email sends alone');
});

test('mail app unsubscribes and unsubscribe replies are applied before anything is sent', async (t) => {
  const w = await world(t, { imap: true });
  const ana = w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  const cy = w.person('Cy', 'cy@example.com');
  const dee = w.person('Dee', 'dee@example.com');
  const token = makeToken(w.db, { purpose: 'unsubscribe', address: ANA, at: Date.now() });
  w.arrive(`From: Someone Else <else@example.org>\nTo: ${LIST}\nSubject: unsubscribe ${token}\n\n`);
  w.arrive(`From: Bo <${BO}>\nTo: ${LIST}\nSubject: hi\n\nplease`);
  w.arrive(`From: Cy <cy@example.com>\nTo: ${OWNER}\nSubject: Re: News for Cy\n\nUnsubscribe\n\nOn Tue, Test Co wrote:\n> Big news\n> Unsubscribe: http://x`);
  w.arrive(`From: Dee <dee@example.com>\nTo: ${OWNER}\nSubject: Re: News\n\nCould you stop sending these to my work address?\n`);
  w.send(w.campaign().id);
  await w.run();
  assert.equal(w.smtp.received.length, 0);
  assert.deepEqual([ana, bo, cy].map((c) => getContact(w.db, c.id).emailStatus), ['opted_out', 'opted_out', 'opted_out']);
  assert.equal(getContact(w.db, dee.id).emailStatus, 'opted_in');
  assert.equal(listNotices(w.db).find((n) => n.kind === 'review')!.held, true);
  reviewEmailHold(w.db, dee.id, 'keep', 't');
});

test('quoted footers and automatic replies do not unsubscribe anyone', async (t) => {
  assert.equal(ownWords('Thanks!\n\nOn Mon, Shop <a@b.c> wrote:\n> Unsubscribe'), 'Thanks!');
  const w = await world(t, { imap: true });
  const ana = w.person('Ana', ANA);
  w.arrive(`From: ${ANA}\nTo: ${OWNER}\nSubject: Re: News\n\nLove it, see you Saturday!\n\n> To stop these, unsubscribe here`);
  w.arrive(`From: ${ANA}\nTo: ${OWNER}\nSubject: Out of office\nAuto-Submitted: auto-replied\n\nstop`);
  w.arrive(`From: stranger@example.org\nTo: ${OWNER}\nSubject: stop\n\nstop`);
  await w.run(3);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_in');
  assert.equal(listNotices(w.db).length, 0);
});

test('if the mailbox cannot be read, nothing is sent', async (t) => {
  const w = await world(t, { imap: true });
  w.person('Ana', ANA);
  w.send(w.campaign().id);
  w.mailbox.down = true;
  await w.run(4);
  assert.equal(w.smtp.received.length, 0);
  assert.match(emailStatus(w.db, w.config).problem, /No email is being sent/);
  w.mailbox.down = false;
  await w.run(3);
  assert.equal(w.smtp.received.length, 1);
  assert.match(w.smtp.received[0]!.header('List-Unsubscribe'), new RegExp(`mailto:${LIST}\\?subject=unsubscribe%20`));
});

test('returned mail and spam reports count only when they quote a real message', async (t) => {
  const w = await world(t, { imap: true });
  const ana = w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  w.send(w.campaign().id);
  await w.run();
  const ref = (address: string) => w.to(address)[0]!.header('X-Shoutfetti-Id');
  const report = (type: string, status: string, id: string) => `From: mailer-daemon@example.net\nTo: ${OWNER}\nSubject: report\nContent-Type: multipart/report; report-type=${type}; boundary="b"\n\n--b\nContent-Type: text/plain\n\nsorry\n--b\nContent-Type: message/${type}\n\nAction: failed\nStatus: ${status}\n\n--b\nContent-Type: text/rfc822-headers\n\nX-Shoutfetti-Id: ${id}\n\n--b--\n`;
  w.arrive(report('delivery-status', '5.1.1', 'f'.repeat(24)));
  w.advance(11 * MINUTE);
  await w.run(2);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_in', 'a made-up report changes nothing');
  w.arrive(report('delivery-status', '5.1.1', ref(ANA)));
  w.arrive(report('feedback-report', '5.0.0', ref(BO)));
  w.advance(11 * MINUTE);
  await w.run(2);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'undeliverable');
  assert.equal(getContact(w.db, bo.id).emailStatus, 'opted_out');
  assert.deepEqual(listNotices(w.db).map((n) => n.kind).sort(), ['bounced', 'complaint']);
  assert.match(w.rows()[0]!.status, /bounced/);
  assert.equal(createContact(w.db, { firstName: 'Again', email: ANA }, 't').emailStatus, 'unknown');
  assert.throws(() => w.send(w.campaign({ name: 'Next' }).id), /Nobody/);
});

test('Amazon SES reports must be signed, from your topic and from Amazon’s own address', async (t) => {
  for (const url of ['http://sns.us-east-1.amazonaws.com/a.pem', 'https://sns.us-east-1.amazonaws.com.evil.example/a.pem', 'https://evil.example/sns.us-east-1.amazonaws.com', 'https://user@sns.us-east-1.amazonaws.com:8443/a.pem']) {
    assert.equal(isSnsUrl(url), false, url);
  }
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  const topic = 'arn:aws:sns:us-east-1:123456789012:mail';
  saveEmailSettings(w.db, { sesTopicArn: topic }, 't');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cert = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem';
  // The test stands in a bare public key for Amazon's certificate.
  w.certificates[cert] = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const signed = (fields: Record<string, string>, version = '2') => {
    const message: Record<string, string> = { MessageId: randomBytes(6).toString('hex'), Timestamp: new Date().toISOString(), TopicArn: topic, SignatureVersion: version, SigningCertURL: cert, ...fields };
    message.Signature = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(snsStringToSign(message)).sign(privateKey, 'base64');
    return message;
  };
  const post = (message: unknown) => w.request('/hooks/ses', { method: 'POST', body: JSON.stringify(message) });
  const bounceReport = JSON.stringify({ notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: `Ana <${ANA}>` }] } });
  const genuine = signed({ Type: 'Notification', Message: bounceReport });
  assert.equal((await post({ ...genuine, Message: genuine.Message!.replace(ANA, BO) })).status, 403, 'altered');
  assert.equal((await post(signed({ Type: 'Notification', Message: bounceReport, TopicArn: topic + 'x' }))).status, 403, 'another topic');
  assert.equal((await post(signed({ Type: 'Notification', Message: bounceReport, SigningCertURL: 'https://evil.example/a.pem' }))).status, 403);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_in');
  assert.equal((await post(signed({ Type: 'SubscriptionConfirmation', Message: 'confirm', Token: 'tok', SubscribeURL: 'https://evil.example/' }))).status, 403);
  assert.ok(!w.visited.some((u) => u.includes('evil')), 'never fetched');
  const subscribe = 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription';
  assert.equal((await post(signed({ Type: 'SubscriptionConfirmation', Message: 'confirm', Token: 'tok', SubscribeURL: subscribe }, '1'))).status, 200);
  assert.ok(w.visited.includes(subscribe));
  assert.equal((await post(genuine)).status, 200);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'undeliverable');
  const bo = w.person('Bo', BO);
  await post(signed({ Type: 'Notification', Message: JSON.stringify({ notificationType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: BO }] } }) }));
  assert.equal(getContact(w.db, bo.id).emailStatus, 'opted_out');
});

test('SendGrid reports must be signed with your key', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', ANA);
  const bo = w.person('Bo', BO);
  const cy = w.person('Cy', 'cy@example.com');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  saveEmailSettings(w.db, { sendgridKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }, 't');
  const body = JSON.stringify([
    { event: 'bounce', type: 'bounce', email: ANA, sg_event_id: '1', timestamp: Math.floor(Date.now() / 1000) },
    { event: 'spamreport', email: BO, sg_event_id: '2' },
    { event: 'bounce', type: 'blocked', email: 'cy@example.com', sg_event_id: '3' },
  ]);
  const stamp = '1800000000';
  const signature = sign('sha256', Buffer.from(stamp + body), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  const post = (text: string, sig = signature) => w.request('/hooks/sendgrid', {
    method: 'POST', body: text, headers: { 'x-twilio-email-event-webhook-signature': sig, 'x-twilio-email-event-webhook-timestamp': stamp },
  });
  assert.equal((await post(body.replace(ANA, 'zz@example.com'))).status, 403);
  assert.equal((await post(body, 'AAAA')).status, 403);
  assert.equal(getContact(w.db, ana.id).emailStatus, 'opted_in');
  assert.equal((await post(body)).status, 204);
  assert.deepEqual([ana, bo, cy].map((c) => getContact(w.db, c.id).emailStatus), ['undeliverable', 'opted_out', 'opted_in']);
  await post(body);
  assert.equal(listNotices(w.db).length, 3, 'a repeat changes nothing');
});

test('many bounces pause a send', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 8; i++) w.person(`P${i}`, `p${i}@example.com`);
  const { runId } = w.send(w.campaign().id, { waveSize: 4, waveGapMinutes: 30 });
  await w.run();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  saveEmailSettings(w.db, { sendgridKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }, 't');
  const body = JSON.stringify([0, 1, 2].map((i) => ({ event: 'bounce', type: 'bounce', email: `p${i}@example.com`, sg_event_id: `b${i}` })));
  await w.request('/hooks/sendgrid', { method: 'POST', body, headers: { 'x-twilio-email-event-webhook-timestamp': '1', 'x-twilio-email-event-webhook-signature': sign('sha256', Buffer.from('1' + body), { key: privateKey, dsaEncoding: 'der' }).toString('base64') } });
  assert.equal(w.runRow(runId).state, 'paused');
  assert.match(w.runRow(runId).note, /bounced/);
});

test('the email sign-up is confirmed by a button, and cannot be used to pester', async (t) => {
  const w = await world(t);
  saveEmailSettings(w.db, { signupOpen: true }, 't');
  let visitor = 0;
  const submit = (fields: Record<string, string>) => w.form('/join', fields, { origin: w.config.origin, 'cf-connecting-ip': `v${++visitor}` });
  const page = await (await w.request('/join')).text();
  assert.match(page, /name="emailConsent"/);
  assert.ok(!page.includes('name="sms"'), 'texting is not offered while it is not set up');
  assert.equal((await submit({ email: ANA })).status, 400, 'the box must be ticked');
  const thanks = await (await submit({ emailConsent: 'yes', email: ANA, firstName: 'Ana' })).text();
  await submit({ emailConsent: 'yes', email: ANA });
  await w.run();
  assert.equal(w.to(ANA).length, 1, 'one per address per day');
  assert.equal(listContacts(w.db).length, 0, 'not a subscriber yet');
  const confirmation = w.to(ANA)[0]!;
  assert.equal(confirmation.header('List-Unsubscribe'), '', 'a confirmation advertises nothing');
  const path = confirmation.mail.text!.match(/\/c\/[A-Za-z0-9_-]+/)![0];
  assert.equal((await w.request(path)).status, 200);
  assert.equal(listContacts(w.db).length, 0, 'opening the link is not enough');
  assert.equal((await w.form(path, {})).status, 200);
  const [c] = listContacts(w.db);
  assert.deepEqual([c!.firstName, c!.emailStatus, c!.smsStatus], ['Ana', 'opted_in', 'unknown']);
  const proof = consentHistory(w.db, c!.id)[0]!;
  assert.match(proof.wording, /email me news and offers from Test Co/);
  assert.match(proof.evidence, /Confirm button pressed/);
  assert.equal((await w.form(path, {})).status, 400, 'once only');

  setConsent(w.db, c!.id, { channel: 'email', status: 'opted_out' }, 't');
  w.advance(2 * DAY);
  assert.equal(await (await submit({ emailConsent: 'yes', email: ANA })).text(), thanks, 'same answer');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM email_signups').get()!.n, 0, 'not even recorded');
  assert.equal(w.rows("kind = 'confirm' AND status = 'queued'").length, 0);
  await w.run();
  assert.equal(w.to(ANA).length, 1, 'never emailed again because of a form');

  await submit({ emailConsent: 'yes', email: BO });
  await w.run();
  const later = w.to(BO)[0]!.mail.text!.match(/\/c\/[A-Za-z0-9_-]+/)![0];
  const token = makeToken(w.db, { purpose: 'unsubscribe', address: BO, at: Date.now() });
  w.advance(MINUTE);
  await w.form(`/u/${token}`, {});
  assert.equal((await w.form(later, {})).status, 400, 'an unsubscribe after the request wins');
  await submit({ emailConsent: 'yes', email: 'old@example.com' });
  await w.run();
  const stale = w.to('old@example.com')[0]!.mail.text!.match(/\/c\/[A-Za-z0-9_-]+/)![0];
  w.advance(8 * DAY);
  assert.equal((await w.form(stale, {})).status, 400, 'links expire');
});

test('one form for both gives one contact, whichever is confirmed first', async (t) => {
  for (const emailFirst of [true, false]) {
    await t.test(emailFirst ? 'email first' : 'text first', async (inner) => {
      const w = await world(inner);
      saveEmailSettings(w.db, { signupOpen: true }, 't');
      saveTextingSettings(w.db, { contactEmail: OWNER, signupOpen: true }, 't');
      writeTexting(w.db, 'live', true);
      await w.form('/join', { sms: 'yes', phone: '(202) 555-0133', emailConsent: 'yes', email: ANA, firstName: 'Ana' }, { origin: w.config.origin });
      await w.run();
      const confirm = () => w.form(w.to(ANA)[0]!.mail.text!.match(/\/c\/[A-Za-z0-9_-]+/)![0], {});
      const yes = () => receive(makeContext(w.db, w.config, w.box, receive), { sid: 'SMyes', from: '+12025550133', body: 'YES', at: Date.now(), pictures: 0 });
      w.advance(MINUTE);
      if (emailFirst) { await confirm(); await yes(); } else { await yes(); await confirm(); }
      const all = listContacts(w.db);
      assert.equal(all.length, 1);
      assert.deepEqual([all[0]!.email, all[0]!.phone, all[0]!.emailStatus, all[0]!.smsStatus], [ANA, '+12025550133', 'opted_in', 'opted_in']);
    });
  }
});

test('a test email goes only to the owner, and the preview cannot unsubscribe anyone', async (t) => {
  const w = await world(t);
  const bo = w.person('Bo', BO, false);
  const c = w.campaign();
  assert.equal(testEmail(w.db, c.id, bo.id, 't', Date.now()).to, OWNER);
  await w.run();
  assert.deepEqual(w.smtp.received.map((m) => m.to[0]), [OWNER]);
  assert.match(composeCampaign(w.db, { subject: 's', body: 'b' }, 'x', undefined, 'dark').html, /@media all\{body/);
});

test('restoring a backup can never send old queued email', async (t) => {
  await world(t, { live: false });
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-mail2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = openDb(dir);
  saveSettings(db, { businessName: 'T' }, 't');
  saveEmailSettings(db, { fromName: 'T', fromAddress: 'a@t.example', postalAddress: 'PO Box 1' }, 't');
  seedOptIn(db, createContact(db, { email: ANA }, 't').id, 'email');
  db.exec("INSERT INTO email (key, value) VALUES ('live', 'true')");
  const campaign = saveCampaign(db, { channel: 'email', name: 'x', subject: [{ type: 'text', text: 'Hi' }], parts: [{ type: 'text', text: 'Hi' }] }, 't');
  startSend(db, campaign.id, planSend(db, campaign.id, 't').planId, {}, 't', Date.now());
  const file = createBackup(db, dir, join(dir, 'backups'));
  db.close();
  restoreBackup(file, dir);
  db = openDb(dir);
  assert.equal(emailIsLive(db), false);
  assert.equal(db.prepare('SELECT status FROM email_outbox').get()!.status, 'cancelled');
  assert.equal(db.prepare('SELECT state FROM runs').get()!.state, 'cancelled');
  db.close();
});
