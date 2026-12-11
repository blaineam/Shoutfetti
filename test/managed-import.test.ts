// Moving an owner's self-hosted install into a managed workspace: what survives, what is re-sealed, and what the workspace refuses.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { test, type TestContext } from 'node:test';
import { saveCampaign } from '../src/server/campaigns.ts';
import { createContact, listContacts, seedOptIn } from '../src/server/contacts.ts';
import { createWorkspace, MIGRATIONS_COUNT, openDb } from '../src/server/db.ts';
import { applyMigration, exportMigration, stageMigration } from '../src/server/migration.ts';
import { LocalKeyService } from '../src/server/managed/keys.ts';
import { MANAGED_POLICY } from '../src/server/managed/store.ts';
import { saveSchedule, listSchedules } from '../src/server/schedules.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { getSettings, saveSettings } from '../src/server/settings.ts';
import { saveDraft } from '../src/server/social/posts.ts';
import { read, write } from '../src/server/social/settings.ts';
import { credentials, saveCredentials } from '../src/server/texting/settings.ts';
import { isLive } from '../src/server/texting/sender.ts';
import { openStored, setFileKey } from '../src/server/vault/storage.ts';

const PASS = 'a long passphrase for tests';

test('a self-hosted install moves into a managed workspace, re-sealed under the workspace\'s own keys, with schedules, social, media and settings intact', async (t: TestContext) => {
  // ---- The owner's self-hosted install (plain here; the move file is the same either way) ----
  const home = mkdtempSync(join(tmpdir(), 'sf-import-old-'));
  const root = mkdtempSync(join(tmpdir(), 'sf-import-new-'));
  t.after(() => { setFileKey(null); rmSync(home, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); });
  const old = openDb(home);
  const oldBox = SecretBox.fromDataDir(home);
  saveSettings(old, { businessName: 'Sunny Side', smsFooter: 'Sunny Side. Reply STOP to unsubscribe.' }, 't');
  const ana = createContact(old, { firstName: 'Ana', phone: '+12025550101', email: 'ana@example.com' }, 't');
  seedOptIn(old, ana.id, 'sms');
  saveCredentials(old, oldBox, { accountSid: `AC${'a'.repeat(32)}`, authToken: 'twilio-token-secret', number: '+12025550100' }, 't');
  write(old, 'token', oldBox.seal('smartpost-token-secret'));
  const message = saveCampaign(old, { name: 'Monthly treat', parts: [{ type: 'text', text: 'Here is a treat.' }] }, 't');
  saveSchedule(old, { campaignId: message.id, name: 'Monthly', rule: { kind: 'monthly', day: 1, hour: 9 }, birthdays: 'this' }, 't', Date.UTC(2027, 0, 1));
  saveDraft(old, { content: 'Grand opening', media: [], destinations: [], scheduledAt: Date.UTC(2027, 5, 1) }, 't');
  const photo = randomBytes(300_000);
  mkdirSync(join(home, 'social-media'));
  writeFileSync(join(home, 'social-media', 'cake.jpg'), photo);
  const file = join(home, 'out.sfmove');
  await pipeline(exportMigration(old, home, 'https://shoutfetti.example', PASS, true).stream, createWriteStream(file));
  const oldSealed = String(old.prepare("SELECT value FROM social WHERE key = 'token'").get()?.value ?? '');
  old.close();

  // ---- A new managed workspace: its own keys from the master key and its own salt, texting off ----
  const keys = new LocalKeyService(randomBytes(32));
  const dir = join(root, 'workspaces', '7');
  const k = keys.keysFor(7, dir);
  const raw = openDb(dir, MIGRATIONS_COUNT, k.database);
  const db = createWorkspace(raw, 1, 'Sunny Side', MANAGED_POLICY);
  const box = new SecretBox(k.secrets);
  setFileKey(k.files);
  const staged = await stageMigration(file, PASS, dir, 'one');
  assert.equal(staged.counts.contacts, 1);
  const applied = applyMigration(db, box, dir, join(dir, 'backups'), 'https://hosted.example', staged, { keepWorker: true, media: true, managed: true }, 'owner');
  setFileKey(k.files);

  // Survived.
  assert.equal(getSettings(db).businessName, 'Sunny Side');
  assert.deepEqual(listContacts(db).map((c) => c.firstName), ['Ana']);
  assert.equal(listSchedules(db, Date.now()).length, 1);
  assert.equal(db.prepare(`SELECT count(*) AS n FROM social_posts WHERE workspace_id = ${db.workspace}`).get()!.n, 1);
  assert.equal(applied.mediaCopied, 1);
  assert.equal(applied.restartNeeded, false, 'a Cloudflare Worker is never carried into a managed workspace');
  // Re-sealed: the workspace's own key opens the logins, and the old install's key no longer does.
  assert.equal(credentials(db, box)!.authToken, 'twilio-token-secret');
  const newSealed = String(db.prepare("SELECT value FROM social WHERE key = 'token'").get()?.value ?? '');
  assert.notEqual(newSealed, oldSealed);
  assert.equal(box.open(JSON.parse(newSealed)), 'smartpost-token-secret');
  assert.equal(oldBox.tryOpen(JSON.parse(newSealed)), null);
  assert.equal(read(db, 'token', ''), JSON.parse(newSealed));
  assert.equal(db.prepare("SELECT count(*) AS n FROM vault_secrets WHERE name = 'secrets.key'").get()!.n, 0, 'the old install\'s key is not kept');
  // The picture is encrypted on disk under the workspace's file key and readable through it.
  const stored = join(dir, 'social-media', 'cake.jpg');
  assert.ok(existsSync(stored));
  assert.ok(!readFileSync(stored).includes(photo.subarray(0, 64)));
  const opened = openStored(stored);
  const chunks: Buffer[] = [];
  for await (const c of opened.stream(0, opened.size - 1)) chunks.push(Buffer.from(c));
  assert.ok(Buffer.concat(chunks).equals(photo));
  // Texting is still off, whatever the old install had; no plain backup key was left beside the data.
  assert.equal(isLive(db), false);
  assert.ok(!readdirSync(dir).includes('backup.key') && !readdirSync(dir).includes('secrets.key'));
  assert.ok(!readFileSync(join(dir, 'shoutfetti.db')).includes(Buffer.from('twilio-token-secret')));
  raw.close();
});

test('re-sealing finds a login in a column, in JSON and nested, and leaves everything else alone', async () => {
  const { resealAll } = await import('../src/server/migration.ts');
  const db = openDb(':memory:');
  const from = new SecretBox(randomBytes(32));
  const to = new SecretBox(randomBytes(32));
  const other = new SecretBox(randomBytes(32));
  db.prepare('INSERT INTO social (key, value) VALUES (?, ?)').run('a', JSON.stringify(from.seal('one')));
  db.prepare('INSERT INTO social (key, value) VALUES (?, ?)').run('b', JSON.stringify({ x: { sealedAccess: from.seal('two') }, note: 'a long sentence that is not sealed at all, just text', foreign: other.seal('three') }));
  const n = resealAll(db, from, to);
  assert.equal(n, 2);
  const a = JSON.parse(String(db.prepare("SELECT value FROM social WHERE key = 'a'").get()!.value));
  const b = JSON.parse(String(db.prepare("SELECT value FROM social WHERE key = 'b'").get()!.value));
  assert.equal(to.open(a), 'one');
  assert.equal(to.open(b.x.sealedAccess), 'two');
  assert.equal(other.open(b.foreign), 'three', 'something sealed by another key is not touched');
  assert.equal(b.note.startsWith('a long sentence'), true);
});
