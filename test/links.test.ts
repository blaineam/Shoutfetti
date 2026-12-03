// Short links on the business's own address: making them, following them, shortening a message, and counting clicks.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { previewCampaign, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { addClicks, ALPHABET, createLink, deleteLink, follow, listLinks, shortenText } from '../src/server/links.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';

const ORIGIN = 'https://shop.example.com';
/** The text with every character that means something in a pattern turned into a plain one. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LONG = 'https://www.example.com/products/spring-collection/very-long-name-for-a-wreath?utm_source=text&utm_campaign=spring-2027';

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sf-links-'));
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: ORIGIN });
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  const app = createApp(db, config, box);
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'o@example.com', timeZones: ['America/Chicago'] }, 't');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const get = (path: string, method = 'GET') => app.request(`${ORIGIN}${path}`, { method, headers: { host: 'shop.example.com' } });
  return { db, config, box, app, get };
}

test('a link is made once for an address, and only a real web address can be made', (t) => {
  assert.ok(!/[ilo01IO]/i.test(ALPHABET), 'no letter or number that looks like another');
  assert.equal(new Set(ALPHABET).size, ALPHABET.length);
  const w = world(t);
  const first = createLink(w.db, LONG, 'Spring wreaths', 't');
  assert.match(first.code, /^[a-hj-km-np-zA-HJ-KM-NP-Z2-9]{6}$/, 'no letters that look alike');
  assert.equal(first.short, `${ORIGIN}/l/${first.code}`);
  assert.equal(createLink(w.db, LONG, '', 't').code, first.code, 'the same address, the same short link');
  assert.equal(listLinks(w.db).length, 1);
  for (const bad of ['', 'not a link', 'ftp://example.com/x', 'javascript:alert(1)', 'https://user:pass@example.com/x', `https://example.com/${'a'.repeat(2100)}`, `${ORIGIN}/l/abc123`]) {
    assert.throws(() => createLink(w.db, bad, '', 't'), /./, `refused: ${bad.slice(0, 30)}`);
  }
  assert.equal(listLinks(w.db).length, 1);
});

test('anyone may follow one, it is counted, and what it is not is a 404', async (t) => {
  const w = world(t);
  const link = createLink(w.db, LONG, '', 't');
  const response = await w.get(`/l/${link.code}`);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), LONG);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await w.get(`/l/${link.code}`, 'HEAD')).status, 302);
  assert.equal(listLinks(w.db)[0]!.clicks, 2);
  for (const missing of ['/l/zzzzzz', '/l/a', '/l/..%2Fsecret', `/l/${link.code}x`]) assert.equal((await w.get(missing)).status, 404, missing);
  assert.equal(follow(w.db, 'nope12'), null);
  // The same code in the other case is a different code, which a random code may not have (all digits has none).
  const swapped = [...link.code].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join('');
  addClicks(w.db, { nope: 5, ...(swapped === link.code ? {} : { [swapped]: -1 }), [link.code]: 3 });
  assert.equal(listLinks(w.db)[0]!.clicks, 5);
  deleteLink(w.db, link.code, 't');
  assert.equal((await w.get(`/l/${link.code}`)).status, 404);
  assert.throws(() => deleteLink(w.db, link.code, 't'), /no longer exists/);
});

test('words have their long links made short, and short ones, punctuation and other words are left alone', (t) => {
  const w = world(t);
  const result = shortenText(w.db, `Spring is here! See ${LONG}. Or www.short.com and https://a.co/x too.`);
  assert.equal(result.changed.length, 1);
  assert.match(result.text, new RegExp(`^Spring is here! See ${escapeRegExp(ORIGIN)}/l/[A-Za-z0-9]{6}\\. Or www\\.short\\.com and https://a\\.co/x too\\.$`), 'the full stop after the link stays');
  assert.ok(result.saved > 50);
  const again = shortenText(w.db, result.text);
  assert.equal(again.text, result.text, 'already short');
  assert.equal(again.changed.length, 0);
  assert.equal(shortenText(w.db, `${LONG} and ${LONG}`).changed.length, 2);
  assert.equal(listLinks(w.db).length, 1, 'the same address gets one short link');
});

test('without a public address nothing is shortened and nothing is made', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-links-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDb(':memory:');
  assert.equal(shortenText(db, LONG).text, LONG);
  assert.throws(() => createLink(db, LONG, '', 't'), /public address/);
  db.close();
});

test('a text can have its links shortened as it is made, so the preview is what is sent', (t) => {
  const w = world(t);
  const person = createContact(w.db, { firstName: 'Ana', phone: '+12025550101' }, 't');
  seedOptIn(w.db, person.id, 'sms');
  const plain = saveCampaign(w.db, { name: 'Plain', parts: [{ type: 'text', text: `New wreaths: ${LONG}` }] }, 't');
  const short = saveCampaign(w.db, { name: 'Short', parts: [{ type: 'text', text: `New wreaths: ${LONG}` }], shortenLinks: true }, 't');
  assert.equal(plain.shortenLinks, false);
  assert.equal(short.shortenLinks, true);
  const a = previewCampaign(w.db, plain).recipients[0]!;
  const b = previewCampaign(w.db, short).recipients[0]!;
  assert.ok(a.body.includes(LONG));
  assert.ok(!b.body.includes(LONG) && b.body.includes(`${ORIGIN}/l/`));
  assert.ok(b.segments < a.segments, `${b.segments} segments, not ${a.segments}`);
  assert.equal(previewCampaign(w.db, short).recipients[0]!.body, b.body, 'the same each time, so an approved plan stays valid');
  const email = saveCampaign(w.db, { name: 'Mail', channel: 'email', subject: [{ type: 'text', text: 'Hi' }], parts: [{ type: 'text', text: LONG }], shortenLinks: true }, 't');
  assert.equal(email.shortenLinks, false, 'only texts, where length costs something');
});

test('only someone who may edit can make or remove one, and the words box can shorten', async (t) => {
  const w = world(t);
  const reader = createToken(w.db, { name: 'r', scopes: ['read'] }).token;
  const editor = createToken(w.db, { name: 'e', scopes: ['read', 'edit'] }).token;
  const call = (method: string, path: string, token: string | null, body?: unknown) => w.app.request(`${ORIGIN}${path}`, {
    method, headers: { host: 'shop.example.com', origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await call('POST', '/api/links', null, { url: LONG })).status, 401);
  assert.equal((await call('POST', '/api/links', reader, { url: LONG })).status, 403);
  const made = await call('POST', '/api/links', editor, { url: LONG, label: 'Spring' });
  assert.equal(made.status, 201);
  const link = await made.json() as { code: string };
  assert.equal((await call('GET', '/api/links', reader, undefined)).status, 200);
  assert.equal((await call('DELETE', `/api/links/${link.code}`, reader)).status, 403);
  const shortened = await (await call('POST', '/api/links/shorten', editor, { text: `Visit ${LONG}` })).json() as { text: string; changed: unknown[] };
  assert.equal(shortened.changed.length, 1);
  assert.equal((await call('DELETE', `/api/links/${link.code}`, editor)).status, 200);
});
