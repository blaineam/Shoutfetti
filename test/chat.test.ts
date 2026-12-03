// Live chat and the public sign-up API: who may start a conversation, what a visitor's email address may become, and what is refused.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import {
  addBlock, saveAsContact, setHours, addCanned, listCanned, removeCanned, cleanOrigin, createSite, deleteConversation, listConversations, openConversation, originAllowed, ownerReplies, ownerSeen, purgeOldChat, setAway,
  editSite,
} from '../src/server/chat/chat.ts';
import { loadConfig } from '../src/server/config.ts';
import { consentHistory, getContact, listContacts } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { confirmEmail } from '../src/server/email/signup.ts';
import { makeToken } from '../src/server/email/tokens.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { widgetScript, widgetWords } from '../src/server/chat/widget.ts';
import { type Hours, withinHours, chatTranscript, filterConversations } from '../src/shared/chat.ts';
import { type Language, LANGUAGES } from '../src/shared/i18n/core.ts';

const ORIGIN = 'https://shop.example.com';
const SITE = 'https://www.example.org';

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-chat-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: ORIGIN });
  const db = openDb(':memory:');
  const app = createApp(db, config, new SecretBox(randomBytes(32)));
  saveSettings(db, { businessName: 'Test Co' }, 't');
  const site = createSite(db, { name: 'Main site', origins: [SITE, 'https://*.example.net'] }, 't');
  ownerSeen(db);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const call = (path: string, init: { method?: string; body?: unknown; origin?: string | null; ip?: string; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { host: 'shop.example.com', 'cf-connecting-ip': init.ip ?? `203.0.113.${(n++ % 200) + 1}`, ...init.headers };
    if (init.origin !== null) headers.origin = init.origin ?? SITE;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    return app.request(`${ORIGIN}${path}`, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  };
  const start = (extra: Record<string, unknown> = {}, init: Parameters<typeof call>[1] = {}) =>
    call('/chat/api/start', { body: { key: site.key, message: 'Hello, do you ship to Canada?', ...extra }, ...init });
  return { db, config, app, site, call, start };
}

test('a website lists its addresses, and only those may use the chat', () => {
  assert.equal(cleanOrigin('HTTPS://Example.com/'), 'https://example.com');
  assert.equal(cleanOrigin('http://localhost:3000'), 'http://localhost:3000');
  for (const bad of ['example.com', 'http://example.com', 'https://example.com/path', 'https://*.com', 'https://a.*.example.com', 'javascript:alert(1)', 'https://u:p@example.com']) {
    assert.throws(() => cleanOrigin(bad), /./, bad);
  }
  const list = ['https://www.example.org', 'https://*.example.net'];
  assert.ok(originAllowed(list, 'https://www.example.org'));
  assert.ok(originAllowed(list, 'https://a.b.example.net'));
  assert.equal(originAllowed(['https://*.example.org/a*'], 'https://x.example.org/aaa'), false, 'a second * is not a wildcard');
  for (const no of ['https://example.net', 'https://evilexample.net', 'https://www.example.org.evil.com', 'http://www.example.org', 'https://x.example.net.evil.com', '', null]) {
    assert.ok(!originAllowed(list, no as string), String(no));
  }
});

test('the script is one file with all nine languages, and nothing in it reaches another site', () => {
  const script = widgetScript();
  for (const language of Object.keys(LANGUAGES)) assert.ok(script.includes(`"${language}":{`), language);
  assert.ok(!script.includes('/*WORDS*/'));
  const addresses = script.match(/https?:\/\/[^\s'"]+/g) ?? [];
  assert.ok(addresses.every((a) => a.startsWith('https://github.com/blaineam/Shoutfetti') || a.startsWith('https://your-address/')), `only the help link: ${addresses}`);
});

test('the widget is served to anyone, and config answers only a listed website', async (t) => {
  const w = world(t);
  const script = await w.call('/chat/widget.js', { origin: null });
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type')!, /javascript/);
  const ok = await w.call(`/chat/api/config?key=${w.site.key}`);
  assert.deepEqual(await ok.json(), { enabled: true, online: true, business: 'Test Co', color: '', greeting: '' });
  assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
  const other = await w.call(`/chat/api/config?key=${w.site.key}`, { origin: 'https://evil.example' });
  assert.deepEqual(await other.json(), { enabled: false });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await (await w.call('/chat/api/config?key=pk_nothing_here', {})).json(), { enabled: false });
  assert.deepEqual(await (await w.call(`/chat/api/config?key=${w.site.key}`, { origin: null })).json(), { enabled: false }, 'not a browser');
  const preflight = await w.call('/chat/api/start', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), SITE);
  editSite(w.db, w.site.id, { enabled: false }, 't');
  assert.deepEqual(await (await w.call(`/chat/api/config?key=${w.site.key}`)).json(), { enabled: false });
});

test('a visitor chats, the owner replies, and the visitor hears it without asking twice', async (t) => {
  const w = world(t);
  const started = await w.start({ name: 'Ana', email: 'ana@example.com' });
  assert.equal(started.status, 200);
  const { id, secret, kind } = await started.json() as { id: number; secret: string; kind: string };
  assert.equal(kind, 'chat');
  assert.equal(listConversations(w.db)[0]!.unread, 1);

  // Waiting for an answer is woken the moment the owner writes.
  const waiting = w.call(`/chat/api/poll?key=${w.site.key}&id=${id}&secret=${secret}&after=1&wait=5`);
  setTimeout(() => ownerReplies(w.db, id, 'Yes we do!'), 30);
  const heard = await (await waiting).json() as { messages: Array<{ sender: string; body: string }> };
  assert.deepEqual(heard.messages.map((m) => [m.sender, m.body]), [['owner', 'Yes we do!']]);

  const sent = await w.call('/chat/api/send', { body: { key: w.site.key, id, secret, message: 'Great, thanks' } });
  assert.equal(sent.status, 200);
  const opened = openConversation(w.db, id);
  assert.deepEqual(opened.messages.map((m) => m.sender), ['visitor', 'owner', 'visitor']);
  assert.equal(opened.conversation.unread, 0, 'opening it reads it');

  // Someone else's conversation, a wrong secret, and the wrong website all look the same.
  for (const bad of [{ id, secret: 'x'.repeat(32) }, { id: id + 5, secret }, { id, secret: undefined }]) {
    const r = await w.call('/chat/api/send', { body: { key: w.site.key, message: 'hi', ...bad } });
    assert.equal(r.status, 404);
  }
  const wrongSite = await w.call(`/chat/api/poll?key=${w.site.key}&id=${id}&secret=${secret}`, { origin: 'https://evil.example' });
  assert.equal(wrongSite.status, 403);
  assert.equal((await w.call(`/chat/api/poll?key=${w.site.key}&id=${id}&secret=${secret}&wait=0`)).status, 200);
});

test('when the owner is away, a message is left, with an email address to answer', async (t) => {
  const w = world(t);
  setAway(w.db, true, 't');
  assert.equal((await (await w.call(`/chat/api/config?key=${w.site.key}`)).json() as { online: boolean }).online, false);
  const noEmail = await w.start();
  assert.equal(noEmail.status, 400);
  const left = await w.start({ email: 'Bo@Example.com', name: 'Bo' });
  assert.equal((await left.json() as { kind: string }).kind, 'message');
  const found = listConversations(w.db)[0]!;
  assert.equal(found.kind, 'message');
  assert.equal(found.email, 'bo@example.com');
  setAway(w.db, false, 't');
  // Said to be left on purpose (the Worker kept it while the computer was off): a message even though the owner is here.
  const offline = await w.start({ email: 'cy@example.com', offline: true });
  assert.equal((await offline.json() as { kind: string }).kind, 'message');
  // Nobody has a window open: away too.
  const w2 = world(t);
  (await import('../src/server/chat/chat.ts')).ownerSeen(w2.db, 0);
  assert.equal((await (await w2.call(`/chat/api/config?key=${w2.site.key}`)).json() as { online: boolean }).online, false);
});

test('a visitor\'s email is not a contact, and never a text opt-in, unless they ask for news and then confirm', async (t) => {
  const w = world(t);
  await w.start({ email: 'dee@example.com', name: 'Dee Lee' });
  assert.equal(listContacts(w.db).length, 0, 'giving an address to be answered is not signing up');
  assert.equal(Number(w.db.prepare('SELECT count(*) AS n FROM email_signups').get()!.n), 0);

  const ask = await w.start({ email: 'dee@example.com', name: 'Dee Lee', news: true, lang: 'fr' });
  assert.equal(ask.status, 200);
  assert.equal(listContacts(w.db).length, 0, 'still nobody until the link is pressed');
  const row = w.db.prepare('SELECT * FROM email_signups WHERE email = ?').get('dee@example.com')!;
  assert.match(String(row.wording), /Test Co/);
  assert.match(String(row.wording), /désinscrire|me désabonner|désabonner/i, 'the words they were shown, in their language');
  assert.match(String(row.details), /chat: Main site/);

  assert.ok(confirmEmail(w.db, makeToken(w.db, { purpose: 'confirm', address: 'dee@example.com', at: Date.now() }), Date.now()));
  const [contact] = listContacts(w.db);
  assert.equal(contact!.emailStatus, 'opted_in');
  assert.equal(contact!.smsStatus, 'unknown', 'never texts');
  assert.ok(consentHistory(w.db, contact!.id).every((e) => e.channel === 'email'));
  assert.match(consentHistory(w.db, contact!.id)[0]!.evidence, /chat: Main site/);
  // A conversation by someone who is already a contact is shown with them.
  await w.start({ email: 'dee@example.com' });
  assert.equal(listConversations(w.db)[0]!.contactId, contact!.id);
});

test('robots, floods, big messages, links and blocked people are refused, and a robot is not told', async (t) => {
  const w = world(t);
  const robot = await w.start({ website: 'http://spam.example' });
  assert.equal(robot.status, 200);
  assert.deepEqual(await robot.json(), { ok: true }, 'looks like it worked');
  assert.equal(listConversations(w.db).length, 0, 'but nothing is kept');

  assert.equal((await w.start({ message: 'x'.repeat(2001) })).status, 400);
  assert.equal((await w.start({ message: '   ' })).status, 400);
  assert.equal((await w.call('/chat/api/start', { body: { key: w.site.key, message: 'a'.repeat(20_000) } })).status, 413);
  assert.equal((await w.start({ message: 'buy http://a.example http://b.example http://c.example' })).status, 403);
  assert.equal((await w.start({ email: 'not an email' })).status, 400);

  addBlock(w.db, 'word', 'crypto', 't');
  addBlock(w.db, 'email', 'spam.example', 't');
  assert.equal((await w.start({ message: 'Invest in CRYPTO now' })).status, 403);
  assert.equal((await w.start({ email: 'x@spam.example' })).status, 403);
  assert.equal(listConversations(w.db).length, 0);

  // One address may start only a few an hour.
  const ip = '198.51.100.9';
  const results = [];
  for (let i = 0; i < 7; i++) results.push((await w.start({}, { ip })).status);
  assert.deepEqual(results, [200, 200, 200, 200, 200, 429, 429]);

  // Blocking the visitor from a conversation stops them for good.
  const first = listConversations(w.db)[0]!;
  const blocked = await w.app.request(`${ORIGIN}/api/chat/conversations/${first.id}/block`, { method: 'POST', headers: { host: 'shop.example.com', origin: ORIGIN } });
  assert.equal(blocked.status, 401, 'only the owner may');
});

test('deleting a conversation removes every message, and old ones go when the website says', (t) => {
  const w = world(t);
  const insert = (at: number) => {
    const id = Number(w.db.prepare("INSERT INTO chat_conversations (site_id, secret_hash, kind, created_at, last_at) VALUES (?, 'aa', 'chat', ?, ?)").run(w.site.id, at, at).lastInsertRowid);
    w.db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'visitor', 'hi', ?)").run(id, at);
    return id;
  };
  const day = 86_400_000;
  const old = insert(Date.now() - 100 * day);
  const recent = insert(Date.now() - 10 * day);
  assert.equal(purgeOldChat(w.db), 1, 'the default is 90 days');
  assert.deepEqual(listConversations(w.db).map((c) => c.id), [recent]);
  editSite(w.db, w.site.id, { retainDays: 0 }, 't');
  assert.equal(purgeOldChat(w.db, Date.now() + 5000 * day), 0, '0 keeps them');
  deleteConversation(w.db, recent, 't');
  assert.equal(Number(w.db.prepare('SELECT count(*) AS n FROM chat_messages').get()!.n), 0);
  assert.throws(() => deleteConversation(w.db, old, 't'), /no longer exists/);
});

test('the owner\'s chat screens need a sign-in, and a token for sign-ups can do nothing else', async (t) => {
  const w = world(t);
  const get = (path: string, token?: string) => w.app.request(`${ORIGIN}${path}`, { headers: { host: 'shop.example.com', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  assert.equal((await get('/api/chat')).status, 401);
  const reader = createToken(w.db, { name: 'r', scopes: ['read'] }).token;
  assert.equal((await get('/api/chat', reader)).status, 200);
  assert.equal(Number(w.db.prepare('SELECT count(*) AS n FROM chat_sites').get()!.n), 1);
  const signup = createToken(w.db, { name: 'lightpost', scopes: ['signup'] }).token;
  assert.equal((await get('/api/chat', signup)).status, 403);
  assert.equal((await get('/api/contacts', signup)).status, 403);
});

const GOOD = {
  email: 'Eve@Example.com', consent: true, consentText: 'Send me news from Test Co.', source: 'https://www.example.org/news', list: 'Spring list',
  tags: ['VIP'], firstName: 'Eve', ip: '203.0.113.5', language: 'es',
};

test('a newsletter sign-up is only a request until the person presses the link, and then it carries its proof and tag', async (t) => {
  const w = world(t);
  const token = createToken(w.db, { name: 'lightpost', scopes: ['signup'] }).token;
  const post = (body: unknown, auth: string | null = token) => w.app.request(`${ORIGIN}/api/public/newsletter`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { host: 'shop.example.com', 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
  });
  assert.equal((await post(GOOD, null)).status, 403, 'a browser page cannot call it');
  assert.equal((await post(GOOD, 'sf_wrong')).status, 401);
  assert.equal((await post(GOOD, createToken(w.db, { name: 'r', scopes: ['read'] }).token)).status, 403);
  for (const bad of [{ ...GOOD, consent: false }, { ...GOOD, consent: 'yes' }, { ...GOOD, consentText: '' }, { ...GOOD, email: 'nope' }, { ...GOOD, consentedAt: '2001-01-01' }, { ...GOOD, tags: ['1', '2', '3', '4', '5', '6'] }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(listContacts(w.db).length, 0);

  const done = await post(GOOD);
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { ok: true });
  assert.equal(listContacts(w.db).length, 0, 'nobody is on the list yet');
  assert.deepEqual(await (await post(GOOD)).json(), { ok: true }, 'asking again says the same');

  assert.ok(confirmEmail(w.db, makeToken(w.db, { purpose: 'confirm', address: 'eve@example.com', at: Date.now() }), Date.now()));
  const [contact] = listContacts(w.db);
  assert.equal(contact!.email, 'eve@example.com');
  assert.equal(contact!.emailStatus, 'opted_in');
  assert.equal(contact!.smsStatus, 'unknown');
  assert.deepEqual(contact!.tags, ['Spring list', 'VIP']);
  assert.equal(contact!.firstName, 'Eve');
  assert.equal(getContact(w.db, contact!.id).language, 'es');
  const [event] = consentHistory(w.db, contact!.id);
  assert.equal(event!.source, 'website sign-up + confirmation link');
  assert.equal(event!.wording, 'Send me news from Test Co.');
  assert.match(event!.evidence, /https:\/\/www\.example\.org\/news/);
  assert.match(event!.evidence, /203\.0\.113\.5/);
});

test('a sign-up never brings back someone who unsubscribed, and a plain one is tagged Newsletter', async (t) => {
  const w = world(t);
  const token = createToken(w.db, { name: 'lightpost', scopes: ['signup'] }).token;
  const post = (body: unknown) => w.app.request(`${ORIGIN}/api/public/newsletter`, {
    method: 'POST', body: JSON.stringify(body), headers: { host: 'shop.example.com', 'content-type': 'application/json', authorization: `Bearer ${token}` },
  });
  w.db.prepare("INSERT INTO suppressions (workspace_id, channel, address, at) VALUES (1, 'email', 'gone@example.com', ?)").run(new Date().toISOString());
  await post({ ...GOOD, email: 'gone@example.com' });
  assert.equal(Number(w.db.prepare("SELECT count(*) AS n FROM email_signups WHERE email = 'gone@example.com'").get()!.n), 0, 'nothing is even asked');
  await post({ email: 'fay@example.com', consent: true, consentText: 'Yes, email me.' });
  confirmEmail(w.db, makeToken(w.db, { purpose: 'confirm', address: 'fay@example.com', at: Date.now() }), Date.now());
  assert.deepEqual(listContacts(w.db).find((c) => c.email === 'fay@example.com')!.tags, ['Newsletter']);
});

test('the conversation list can be narrowed by kind and by words', () => {
  const base = { name: '', email: '', lastText: '', siteName: 'Main', page: '', status: 'open' as const, unread: 0, kind: 'chat' as const };
  const list = [
    { ...base, id: 1, name: 'Ana Ruiz', lastText: 'Do you ship to Canada?', unread: 2 },
    { ...base, id: 2, email: 'bo@example.com', kind: 'message' as const, lastText: 'Prices please' },
    { ...base, id: 3, name: 'Cy', status: 'closed' as const, lastText: 'Thanks' },
    { ...base, id: 4, name: 'Di', status: 'closed' as const, unread: 1 },
  ];
  const ids = (f: Parameters<typeof filterConversations>[1], q = '') => filterConversations(list, f, q).map((c) => c.id);
  assert.deepEqual(ids('all'), [1, 2, 4], 'closed ones are hidden, unless something new arrived');
  assert.deepEqual(ids('unread'), [1, 4]);
  assert.deepEqual(ids('messages'), [2]);
  assert.deepEqual(ids('closed'), [3, 4]);
  assert.deepEqual(ids('all', 'canada ANA'), [1], 'every word must match, in any case');
  assert.deepEqual(ids('all', 'example.com'), [2]);
  assert.deepEqual(ids('all', 'nobody'), []);
});

test('a conversation can be kept as plain text', () => {
  const text = chatTranscript(
    { who: 'Ana', email: 'ana@example.com', site: 'Main', page: '' },
    [{ sender: 'visitor', body: 'Hi\nthere', at: 1 }, { sender: 'owner', body: 'Hello', at: 2 }],
    { visitor: 'Ana', owner: 'You' }, (at) => `t${at}`,
  );
  assert.equal(text, 'Ana · ana@example.com · Main\n\n[t1] Ana: Hi\n    there\n[t2] You: Hello\n');
});

test('quick replies are saved, replaced by name, limited, and only the owner can change them', async (t) => {
  const w = world(t);
  addCanned(w.db, { title: 'Hours', text: 'We are open 9 to 5.' }, 't');
  addCanned(w.db, { title: 'Hours', text: 'We are open 10 to 6.' }, 't');
  assert.deepEqual(listCanned(w.db), [{ title: 'Hours', text: 'We are open 10 to 6.' }]);
  assert.throws(() => addCanned(w.db, { title: '', text: 'x' }, 't'), /short name/);
  assert.throws(() => addCanned(w.db, { title: 'Long', text: 'x'.repeat(2001) }, 't'), /too long/);
  for (let i = 0; i < 19; i++) addCanned(w.db, { title: `q${i}`, text: 'x' }, 't');
  assert.throws(() => addCanned(w.db, { title: 'one more', text: 'x' }, 't'), /too many/);
  removeCanned(w.db, 'Hours', 't');
  assert.equal(listCanned(w.db).length, 19);
  const get = (m: string, path: string, token?: string, body?: unknown) => w.app.request(`${ORIGIN}${path}`, {
    method: m, body: body ? JSON.stringify(body) : undefined,
    headers: { host: 'shop.example.com', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  const reader = createToken(w.db, { name: 'r', scopes: ['read'] }).token;
  assert.equal((await get('POST', '/api/chat/canned', reader, { title: 'a', text: 'b' })).status, 403);
  const editor = createToken(w.db, { name: 'e', scopes: ['read', 'edit'] }).token;
  assert.equal((await get('DELETE', '/api/chat/canned?title=q1', editor)).status, 200);
  assert.ok(!(await (await get('GET', '/api/chat', reader)).json() as { canned: Array<{ title: string }> }).canned.some((c) => c.title === 'q1'));
});

test('opening hours decide when the owner takes chats, in the owner\'s time zone', async (t) => {
  const week: Hours = { enabled: true, days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', zone: 'America/New_York' };
  const at = (iso: string) => Date.parse(iso);
  assert.ok(withinHours(week, at('2027-03-01T15:00:00Z')), 'Monday 10:00 in New York');
  assert.ok(!withinHours(week, at('2027-03-01T13:00:00Z')), 'Monday 08:00');
  assert.ok(!withinHours(week, at('2027-03-01T22:00:00Z')), 'Monday 17:00 is closed');
  assert.ok(!withinHours(week, at('2027-03-06T16:00:00Z')), 'Saturday');
  assert.ok(withinHours({ ...week, enabled: false }, at('2027-03-06T16:00:00Z')), 'off means always');
  const night: Hours = { ...week, days: [5], from: '22:00', to: '02:00' };
  assert.ok(withinHours(night, at('2027-03-06T03:00:00Z')), 'Friday 22:00 to Saturday 02:00, seen at 22:00 Friday');
  assert.ok(withinHours(night, at('2027-03-06T06:00:00Z')), 'Saturday 01:00 still counts');
  assert.ok(!withinHours(night, at('2027-03-06T08:00:00Z')), 'Saturday 03:00 does not');

  const w = world(t);
  assert.throws(() => setHours(w.db, { enabled: true, days: [], from: '09:00', to: '17:00', zone: 'UTC' }, 't'), /at least one day/);
  assert.throws(() => setHours(w.db, { enabled: true, days: [1], from: '9am', to: '17:00', zone: 'UTC' }, 't'), /such as 09:00/);
  assert.throws(() => setHours(w.db, { enabled: true, days: [1], from: '09:00', to: '17:00', zone: 'Mars/Base' }, 't'), /not known/);
  // Every day, around the clock but for one minute: certainly closed now unless it is that minute. Use a window that excludes the present instead.
  const now = new Date();
  const hour = (now.getUTCHours() + 12) % 24;
  const away = `${String(hour).padStart(2, '0')}:00`;
  setHours(w.db, { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: away, to: `${String((hour + 1) % 24).padStart(2, '0')}:00`, zone: 'UTC' }, 't');
  const cfg = await (await w.call(`/chat/api/config?key=${w.site.key}`)).json() as { online: boolean };
  assert.equal(cfg.online, false, 'outside hours, visitors are asked for a message');
  setHours(w.db, { enabled: false, days: [1], from: '09:00', to: '17:00', zone: 'UTC' }, 't');
  assert.equal((await (await w.call(`/chat/api/config?key=${w.site.key}`)).json() as { online: boolean }).online, true);
});

test('a website can have its own button color and first line, kept and sent to the widget', async (t) => {
  const w = world(t);
  assert.deepEqual(await (await w.call(`/chat/api/config?key=${w.site.key}`)).json(), { enabled: true, online: true, business: 'Test Co', color: '', greeting: '' });
  editSite(w.db, w.site.id, { color: '#0a7d4b', greeting: '  Ask us   anything! ' }, 't');
  const cfg = await (await w.call(`/chat/api/config?key=${w.site.key}`)).json() as { color: string; greeting: string };
  assert.equal(cfg.color, '#0a7d4b');
  assert.equal(cfg.greeting, 'Ask us anything!');
  // Editing something else keeps the look.
  editSite(w.db, w.site.id, { name: 'Renamed' }, 't');
  assert.equal(((await (await w.call(`/chat/api/config?key=${w.site.key}`)).json()) as { color: string }).color, '#0a7d4b');
  for (const bad of [{ color: 'red' }, { color: '#12345' }, { color: 'javascript:1' }, { greeting: 'x'.repeat(301) }]) {
    assert.throws(() => editSite(w.db, w.site.id, bad, 't'), /./, JSON.stringify(bad));
  }
  editSite(w.db, w.site.id, { color: '' }, 't');
  assert.equal(((await (await w.call(`/chat/api/config?key=${w.site.key}`)).json()) as { color: string }).color, '');
  assert.match(widgetScript(), /data-color/, 'a color in the page\'s own tag still wins');
});

test('saving a chat visitor as a contact keeps their details and consents to nothing', async (t) => {
  const w = world(t);
  await w.start({ email: 'gus@example.com', name: 'Gus Van Dyke' });
  const [first] = listConversations(w.db).filter((c) => c.email);
  const id = saveAsContact(w.db, first!.id, 't');
  const contact = getContact(w.db, id);
  assert.equal(contact.email, 'gus@example.com');
  assert.equal(contact.firstName, 'Gus');
  assert.equal(contact.lastName, 'Van Dyke');
  assert.deepEqual(contact.tags, ['Chat']);
  assert.equal(contact.emailStatus, 'unknown');
  assert.equal(contact.smsStatus, 'unknown');
  assert.equal(consentHistory(w.db, id).length, 0);
  assert.equal(saveAsContact(w.db, first!.id, 't'), id, 'again does nothing new');
  assert.equal(listContacts(w.db).length, 1);
  // A later conversation by the same address joins the same contact.
  await w.start({ email: 'gus@example.com' }, { ip: '198.51.100.21' });
  const second = listConversations(w.db).find((c) => c.id !== first!.id && c.email)!;
  assert.equal(second.contactId, id);
  assert.throws(() => saveAsContact(w.db, 9999, 't'), /no longer exists/);
  const noMail = Number(w.db.prepare("INSERT INTO chat_conversations (site_id, secret_hash, kind, created_at, last_at) VALUES (?, 'aa', 'chat', 1, 1)").run(w.site.id).lastInsertRowid);
  assert.throws(() => saveAsContact(w.db, noMail, 't'), /no email address/);
});

test('a flood of messages, polls, new chats or sign-ups runs into a limit, and the limit does not spill onto others', async (t) => {
  const w = world(t);
  const flooder = '198.51.100.20';
  const { id, secret } = await (await w.start({}, { ip: flooder })).json() as { id: number; secret: string };

  // Sending: 60 a minute from one address, then 429; another address is not slowed.
  const send = (ip: string) => w.call('/chat/api/send', { ip, body: { key: w.site.key, id, secret, message: 'again' } });
  const sent: number[] = [];
  for (let i = 0; i < 62; i++) sent.push((await send(flooder)).status);
  assert.equal(sent.filter((s) => s === 200).length, 60);
  assert.deepEqual([...new Set(sent.slice(-2))], [429]);
  assert.equal((await send('198.51.100.21')).status, 200, 'a different address is fine');

  // Polling: 120 a minute.
  const poll = (ip: string) => w.call(`/chat/api/poll?key=${w.site.key}&id=${id}&secret=${secret}&wait=0`, { ip });
  let refused = 0;
  for (let i = 0; i < 123; i++) if ((await poll('198.51.100.22')).status === 429) refused++;
  assert.equal(refused, 3);
  assert.equal((await poll('198.51.100.23')).status, 200);

  // A conversation can only grow so long, and a closed one takes nothing more.
  const count = () => Number(w.db.prepare('SELECT count(*) AS n FROM chat_messages WHERE conversation_id = ?').get(id)!.n);
  const at = Date.now();
  while (count() < 300) w.db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'visitor', 'x', ?)").run(id, at);
  const tooLong = await send('198.51.100.24');
  assert.equal(tooLong.status, 409);
  assert.equal(count(), 300, 'nothing was added');

  // One website takes only 200 new conversations a day, then says it is busy, and says nothing about why.
  const w2 = world(t);
  const when = Date.now();
  for (let i = 0; i < 200; i++) {
    w2.db.prepare("INSERT INTO chat_conversations (site_id, secret_hash, kind, name, email, language, ip_hash, unread, created_at, last_at) VALUES (?, 'ab', 'chat', '', '', 'en', ?, 0, ?, ?)").run(w2.site.id, `h${i}`, when, when);
  }
  const busy = await w2.start({}, { ip: '198.51.100.30' });
  assert.equal(busy.status, 429);
  assert.equal(Number(w2.db.prepare('SELECT count(*) AS n FROM chat_conversations').get()!.n), 200);
  // Yesterday's do not count.
  w2.db.prepare('UPDATE chat_conversations SET created_at = ?').run(when - 2 * 86_400_000);
  assert.equal((await w2.start({}, { ip: '198.51.100.31' })).status, 200);
});

test('sign-ups from the API are capped for one address, and an oversized one is refused', async (t) => {
  const w = world(t);
  const token = createToken(w.db, { name: 'lightpost', scopes: ['signup'] }).token;
  const post = (body: unknown) => w.app.request(`${ORIGIN}/api/public/newsletter`, {
    method: 'POST', body: JSON.stringify(body), headers: { host: 'shop.example.com', 'content-type': 'application/json', authorization: `Bearer ${token}` },
  });
  const asked = () => Number(w.db.prepare('SELECT count(*) AS n FROM email_signups').get()!.n);

  // The same address asking over and over starts one request, however many times it is sent, and the answer never changes.
  for (let i = 0; i < 6; i++) assert.deepEqual(await (await post(GOOD)).json(), { ok: true });
  assert.equal(asked(), 1);

  // Different addresses are each asked once, and answered the same.
  for (let i = 0; i < 5; i++) assert.deepEqual(await (await post({ ...GOOD, email: `p${i}@example.com` })).json(), { ok: true });
  assert.equal(asked(), 6);

  // Wording far longer than anyone saw next to a box is refused.
  const huge = await post({ ...GOOD, consentText: 'a'.repeat(5000) });
  assert.equal(huge.status, 400);
});

test('the widget names who said what, announces a reply while closed, and fits a phone with a notch and a short landscape screen', () => {
  const script = widgetScript();
  for (const language of Object.keys(LANGUAGES)) {
    const words = widgetWords(language as Language);
    for (const k of ['youSaid', 'theySaid', 'newMessage', 'reply', 'newMessageNoName']) assert.ok(words[k] && words[k] !== k, `${language} ${k}`);
  }
  assert.ok(script.includes("role: 'status'"), 'a reply is announced even while the chat is shut');
  assert.match(script, /safe-area-inset-bottom/);
  assert.match(script, /max-height:480px/, 'a phone on its side gets the full screen');
  assert.match(script, /forced-colors:active/);
});
