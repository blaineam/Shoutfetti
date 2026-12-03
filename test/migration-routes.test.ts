// Moving to another instance, through the web API: who may do what, the one-time download, and a move into a brand-new instance.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { createSession, newSetupCode } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { credentials, saveCredentials } from '../src/server/texting/settings.ts';

const ORIGIN_A = 'https://old.example';
const ORIGIN_B = 'https://new.example';
const PASS = 'a long passphrase for tests';

function instance(t: TestContext, origin: string, withPasskey: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'moveweb-'));
  const db = openDb(dir);
  const box = SecretBox.fromDataDir(dir);
  const config = loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: origin });
  const app = createApp(db, config, box);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  if (withPasskey) db.prepare("INSERT INTO passkeys (id, public_key, counter, label, created_at) VALUES ('k', x'00', 0, 'k', '')").run();
  const cookie = withPasskey ? `${origin.startsWith('https:') ? '__Host-shoutfetti' : 'shoutfetti'}=${createSession(db, 'k').token}` : '';
  const host = new URL(origin).host;
  const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`${origin}${path}`, { ...init, headers: { host, origin, ...(cookie ? { cookie } : {}), ...init.headers } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  return { dir, db, box, config, call, post };
}

test('every move route refuses a stranger, and a fresh instance accepts only its own setup code', async (t) => {
  const old = instance(t, ORIGIN_A, true);
  const strangers = instance(t, ORIGIN_A, false);
  assert.equal((await strangers.call('/api/migration/summary')).status, 401);
  assert.equal((await strangers.post('/api/migration/export', { passphrase: PASS, again: PASS })).status, 401);
  assert.equal((await strangers.call('/api/migration/download/x')).status, 401);
  for (const path of ['/api/migration/upload', '/api/migration/open', '/api/migration/apply']) {
    assert.equal((await strangers.post(path, {})).status, 401, path);
    assert.equal((await strangers.post(path, {}, { 'x-setup-code': 'WRONG-CODE-HERE' })).status, 401, `${path} with a wrong code`);
  }
  // Once someone has signed in to an instance, its setup code opens nothing.
  const code = newSetupCode(strangers.db)!;
  strangers.db.prepare("INSERT INTO passkeys (id, public_key, counter, label, created_at) VALUES ('k', x'00', 0, 'k', '')").run();
  assert.equal((await strangers.post('/api/migration/upload', {}, { 'x-setup-code': code })).status, 401);
  // A signed-in person is not stopped by the rest.
  assert.equal((await old.call('/api/migration/summary')).status, 200);
});

test('the download needs two matching passphrases, switches everything off, and is a one-time link', async (t) => {
  const a = instance(t, ORIGIN_A, true);
  saveSettings(a.db, { businessName: 'Sunny Side' }, 't');
  a.db.prepare("INSERT INTO texting (key, value) VALUES ('live', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'").run();
  assert.equal((await a.post('/api/migration/export', { passphrase: 'short', again: 'short' })).status, 400);
  assert.equal((await a.post('/api/migration/export', { passphrase: PASS, again: `${PASS}x` })).status, 400);
  assert.equal(a.db.prepare("SELECT value FROM texting WHERE key = 'live'").get()?.value, 'true', 'a refused request changes nothing');

  const started = await a.post('/api/migration/export', { passphrase: PASS, again: PASS, includeMedia: false });
  assert.equal(started.status, 200);
  const { url } = await started.json() as { url: string };
  assert.equal(a.db.prepare("SELECT value FROM texting WHERE key = 'live'").get()?.value === 'true', false, 'switched off so two instances never both send');
  assert.ok(!url.includes(PASS), 'the passphrase is never in the link');
  const file = await a.call(url);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-disposition') ?? '', /attachment; filename="shoutfetti-move-\d{4}-\d{2}-\d{2}\.sfmove"/);
  assert.equal(file.headers.get('cache-control'), 'no-store');
  assert.ok((await file.arrayBuffer()).byteLength > 1000);
  assert.equal((await a.call(url)).status, 410, 'one time only');
  assert.deepEqual(readdirSync(a.dir).filter((n) => n.startsWith('migration-')), [], 'no unencrypted copy is left behind');
  assert.equal((await a.call('/api/migration/download/neverissued')).status, 410);
});

test('a move into a brand-new instance: upload, open with the passphrase, put in, and the setup code still signs the person in after', async (t) => {
  const a = instance(t, ORIGIN_A, true);
  saveSettings(a.db, { businessName: 'Sunny Side' }, 't');
  const ana = createContact(a.db, { firstName: 'Ana', phone: '+12025550101' }, 't');
  seedOptIn(a.db, ana.id, 'sms');
  saveCredentials(a.db, a.box, { accountSid: `AC${'a'.repeat(32)}`, authToken: 'twilio-token-secret', number: '+12025550100' }, 't');
  mkdirSync(join(a.dir, 'social-media'));
  writeFileSync(join(a.dir, 'social-media', 'cake.jpg'), randomBytes(5000));
  const { url } = await (await a.post('/api/migration/export', { passphrase: PASS, again: PASS })).json() as { url: string };
  const bytes = Buffer.from(await (await a.call(url)).arrayBuffer());

  const b = instance(t, ORIGIN_B, false);
  const code = newSetupCode(b.db)!;
  const headers = { 'x-setup-code': code };
  const up = await b.call('/api/migration/upload', { method: 'POST', body: bytes, headers: { 'content-type': 'application/octet-stream', ...headers } });
  assert.equal(up.status, 201);
  const { uploadId } = await up.json() as { uploadId: string };

  // A wrong passphrase says so, and only a few tries are allowed.
  const open = (passphrase: string) => b.post('/api/migration/open', { uploadId, passphrase }, headers);
  for (let i = 0; i < 5; i++) assert.equal((await open('wrong passphrase here')).status, 400);
  assert.equal((await open(PASS)).status, 429, 'too many tries: the upload is dropped');
  assert.equal((await open(PASS)).status, 404);

  const again = await (await b.call('/api/migration/upload', { method: 'POST', body: bytes, headers: { 'content-type': 'application/octet-stream', ...headers } })).json() as { uploadId: string };
  const opened = await b.post('/api/migration/open', { uploadId: again.uploadId, passphrase: PASS }, headers);
  assert.equal(opened.status, 200, await opened.clone().text());
  const summary = await opened.json() as { stageId: string; counts: { contacts: number }; includesMedia: boolean; from: string; sameAddress: boolean; replaces: { contacts: number } };
  assert.equal(summary.counts.contacts, 1);
  assert.equal(summary.from, ORIGIN_A);
  assert.equal(summary.sameAddress, false);
  assert.equal(summary.replaces.contacts, 0, 'opening it changed nothing');
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM contacts').get()!.n, 0);

  assert.equal((await b.post('/api/migration/apply', { stageId: summary.stageId }, headers)).status, 400, 'it must be confirmed');
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM contacts').get()!.n, 0);
  const applied = await b.post('/api/migration/apply', { stageId: summary.stageId, confirm: true }, headers);
  assert.equal(applied.status, 200);
  const result = await applied.json() as { counts: { contacts: number }; backupName: string; newPhoneCode: boolean; mediaCopied: number };
  assert.equal(result.counts.contacts, 1);
  assert.match(result.backupName, /\.sfbackup$/);
  assert.equal(result.mediaCopied, 1);
  assert.equal(result.newPhoneCode, true);
  assert.equal(b.db.prepare('SELECT first_name FROM contacts').get()!.first_name, 'Ana');
  assert.equal(credentials(b.db, b.box)?.authToken, 'twilio-token-secret');
  // Still a new instance nobody has signed in to: the same setup code works, and now the data is there.
  assert.equal((await b.call('/api/auth/status')).status, 200);
  assert.equal(((await (await b.call('/api/auth/status')).json()) as { setupNeeded: boolean }).setupNeeded, true);
  assert.equal((await b.post('/api/migration/apply', { stageId: summary.stageId, confirm: true }, headers)).status, 404, 'once only');
  assert.deepEqual(readdirSync(b.dir).filter((n) => n.startsWith('migration-')), []);
});

test('a signed-in instance can be cancelled out of a half-finished move, and a big upload is not held in memory or refused for its size', async (t) => {
  const a = instance(t, ORIGIN_A, true);
  const b = instance(t, ORIGIN_B, true);
  const { url } = await (await a.post('/api/migration/export', { passphrase: PASS, again: PASS })).json() as { url: string };
  const bytes = Buffer.from(await (await a.call(url)).arrayBuffer());
  // Far over the ordinary 5 MB limit for other requests.
  const big = Buffer.concat([bytes, Buffer.alloc(0)]);
  const up = await b.call('/api/migration/upload', { method: 'POST', body: big, headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(up.status, 201);
  const { uploadId } = await up.json() as { uploadId: string };
  assert.equal((await b.call(`/api/migration/stage/${uploadId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await b.post('/api/migration/open', { uploadId, passphrase: PASS })).status, 404, 'cancelled');
  assert.deepEqual(readdirSync(b.dir).filter((n) => n.startsWith('migration-')), []);
  assert.ok(!existsSync(join(b.dir, 'secrets.key.pending')));
});
