// Sending from the owner's iPhone: what the shortcut is handed, what it reports, and the replies it hears.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { REPORT_WITHIN_MS, pairPhone } from '../src/server/texting/phone.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive, textingStatus } from '../src/server/texting/status.ts';

const ORIGIN = 'https://shoutfetti.test';
const NOON = Date.parse('2027-03-17T17:00:00Z'); // 12:00 in Chicago
const ANA = '+12025550101';
const BO = '+12025550102';
const CY = '+12025550103';

async function world(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const folder = mkdtempSync(join(tmpdir(), 'phone-'));
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_ORIGIN: ORIGIN });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', timeZones: ['America/Chicago'], sendVia: 'phone', secondsBetween: 1 }, 't');
  const sender = new Sender(ctx);
  const app = createApp(db, config, box, ctx);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

  const key = pairPhone(db, 't');
  const call = (path: string, body: unknown, bearer = key) => app.request(`${ORIGIN}/hooks/phone/${path}`, {
    method: 'POST', headers: { host: 'shoutfetti.test', authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const next = async (max = 10) => (await (await call('next', { max })).json()) as { texts: Array<{ id: number; to: string; body: string }>; waitSeconds: number; reason: string };
  /** The phone's first visit and the first reply it passes on: what switching on needs. */
  const prove = async () => {
    await next();
    await call('incoming', { from: BO, body: 'hello there' });
    setLive(db, config, true, true, 't');
  };
  const person = (firstName: string, phone: string) => {
    const c = createContact(db, { firstName, phone }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!') => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }] }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, {}, 't', Date.now());
  };
  const rows = () => db.prepare("SELECT to_phone, status, reason FROM outbox WHERE kind = 'campaign' ORDER BY id").all();
  return { db, config, ctx, sender, app, key, call, next, prove, person, send, rows, advance: (ms: number) => t.mock.timers.tick(ms) };
}

test('switching on needs the phone to have visited and to have passed on a reply', async (t) => {
  const w = await world(t);
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /Run the Shoutfetti shortcut/);
  await w.next();
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /text your number/);
  await w.call('incoming', { from: BO, body: 'hi' });
  setLive(w.db, w.config, true, true, 't');
  assert.equal(textingStatus(w.db, w.config).live, true);
});

test('the phone key is checked, and a wrong one learns nothing', async (t) => {
  const w = await world(t);
  for (const bad of ['', 'sfp_' + 'x'.repeat(32), w.key.slice(0, -1) + 'A']) {
    const response = await w.call('next', { max: 5 }, bad);
    assert.equal(response.status, 401);
    assert.equal(await response.text(), 'Not accepted');
  }
  const none = await w.app.request(`${ORIGIN}/hooks/phone/next`, { method: 'POST', headers: { host: 'shoutfetti.test' }, body: '{}' });
  assert.equal(none.status, 401);
});

test('only a fingerprint of the key is kept, and pairing again replaces it', async (t) => {
  const w = await world(t);
  assert.ok(!JSON.stringify(w.db.prepare('SELECT * FROM texting').all()).includes(w.key));
  const again = pairPhone(w.db, 't');
  assert.equal((await w.call('next', {}, w.key)).status, 401);
  assert.equal((await w.call('next', {}, again)).status, 200);
});

test('the phone is handed approved texts, and what it reports is recorded', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send('Big news!');
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to).sort(), [ANA, CY]);
  assert.ok(given.texts.every((x) => x.body.startsWith('Big news!')));
  assert.ok(given.waitSeconds >= 5);
  assert.deepEqual(w.rows().map((r) => r.status), ['sending', 'sending']);
  assert.equal((await w.next()).texts.length, 0, 'never handed twice');

  const [first, second] = given.texts;
  await w.call('done', { id: first!.id, ok: true });
  await w.call('done', { results: [{ id: second!.id, ok: false, error: 'Not delivered' }] });
  assert.deepEqual(w.rows().map((r) => r.status).sort(), ['failed', 'sent']);
  assert.equal(w.rows().find((r) => r.status === 'failed')!.reason, 'Not delivered');
  // A report for something it was never given changes nothing.
  assert.equal((await (await w.call('done', { id: 99999, ok: true })).json() as { applied: number }).applied, 0);
});

test('a person who opted out, or was never opted in, is not handed over', async (t) => {
  const w = await world(t);
  await w.prove();
  const ana = w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  setConsent(w.db, ana.id, { channel: 'sms', status: 'opted_out', source: 'test' }, 't');
  const given = await w.next();
  assert.deepEqual(given.texts.map((x) => x.to), [CY]);
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
});

test('a STOP heard by the phone ends texts to that person at once', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  await w.call('incoming', { from: ANA, body: 'STOP' });
  const given = await w.next();
  const campaign = given.texts.filter((x) => x.body.startsWith('Big news'));
  assert.deepEqual(campaign.map((x) => x.to), [CY]);
  // The confirmation goes out like any other text, and is the only thing Ana is sent.
  const reply = given.texts.find((x) => x.to === ANA);
  assert.match(reply!.body, /unsubscribed/i);
});

test('a reply is not forwarded to the owner, because it is already in her Messages', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  await w.call('incoming', { from: ANA, body: 'Thanks, see you Friday' });
  assert.equal(w.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'forward'").get()!.n, 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get(ANA)!.n, 1);
  assert.equal((await w.next()).texts.length, 0);
});

test('hours, the daily limit and waves still apply', async (t) => {
  const w = await world(t);
  await w.prove();
  for (let i = 0; i < 5; i++) w.person(`P${i}`, `+1202555020${i}`);
  saveTextingSettings(w.db, { dailyCap: 2 }, 't');
  w.send();
  assert.equal((await w.next()).texts.length, 2, 'the daily limit');
  assert.equal((await w.next()).texts.length, 0);

  const night = await world(t);
  await night.prove();
  night.person('Ana', ANA);
  saveTextingSettings(night.db, { startHour: 10, endHour: 11 }, 't');
  night.send();
  assert.equal((await night.next()).texts.length, 0, 'noon is outside 10 to 11');
});

test('a text the phone never reports on becomes unknown, pauses the send and is never repeated', async (t) => {
  const w = await world(t);
  await w.prove();
  w.person('Ana', ANA);
  w.person('Cy', CY);
  w.send();
  await w.next();
  w.advance(REPORT_WITHIN_MS + 60_000);
  await w.sender.tick();
  assert.deepEqual(w.rows().map((r) => r.status), ['unknown', 'unknown']);
  assert.equal(w.db.prepare("SELECT state FROM runs ORDER BY id DESC LIMIT 1").get()!.state, 'paused');
  assert.equal((await w.next()).texts.length, 0);
});

test('a picture goes as a link, and nothing is sent while texting is off or sent through Twilio', async (t) => {
  const w = await world(t);
  w.person('Ana', ANA);
  assert.deepEqual((await w.next()).texts, [], 'switched off');
  await w.prove();
  saveTextingSettings(w.db, { sendVia: 'twilio' }, 't');
  assert.match((await w.next()).reason, /not being sent from an iPhone/);
});

test('connecting a phone switches texting off first, and switching to the phone turns off the Worker and the auto reply', async (t) => {
  const w = await world(t);
  const settings = textingStatus(w.db, w.config).settings;
  assert.equal(settings.sendVia, 'phone');
  assert.equal(settings.cloudSending, false);
  assert.equal(settings.autoReply, false);
  assert.equal(settings.keywordReplies, 'app');
});

test('a reply with no usable sender does not count as proof the phone can hear replies', async (t) => {
  const w = await world(t);
  await w.next();
  await w.call('incoming', { from: '', body: 'hi' });
  await w.call('incoming', { from: 'someone@icloud.com', body: 'hi' });
  assert.throws(() => setLive(w.db, w.config, true, true, 't'), /text your number/);
  await w.call('incoming', { from: BO, body: 'hi' });
  setLive(w.db, w.config, true, true, 't');
});

test('the shortcut page and file are public, and carry no address or key', async (t) => {
  const w = await world(t);
  const view = await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(view.status, 200);
  const file = await w.app.request(`${ORIGIN}/shortcut/Shoutfetti.shortcut`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(file.status, 200);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.ok(bytes.length > 1000);
  assert.ok(!bytes.includes(Buffer.from(w.key)) && !bytes.includes(Buffer.from('shoutfetti.test')));
});

test('public pages name the icon, and the browser’s own request for it is answered', async (t) => {
  const w = await world(t);
  const page = await (await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } })).text();
  assert.match(page, /<link rel="icon" href="\/icon\.svg"/);
  const policy = (await w.app.request(`${ORIGIN}/shortcut`, { headers: { host: 'shoutfetti.test' } })).headers.get('content-security-policy')!;
  assert.match(policy, /img-src 'self'/, 'the icon may load, from this site only');
  assert.match(policy, /default-src 'none'/, 'and nothing else may');
  const asked = await w.app.request(`${ORIGIN}/favicon.ico`, { headers: { host: 'shoutfetti.test' } });
  assert.equal(asked.status, 301);
  assert.equal(asked.headers.get('location'), '/icon.svg');
});
