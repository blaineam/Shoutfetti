// Moving Shoutfetti to another instance: the file, and putting it in. Two real data folders, one standing in for each computer.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { createContact, getContact, optOut, seedOptIn } from '../src/server/contacts.ts';
import { type DB, MIGRATIONS_COUNT, openDb } from '../src/server/db.ts';
import {
  applyMigration, checkPassphrase, describeInstance, exportMigration, finishKey, type Manifest, type Part, purgeMigrationLeftovers, saveUpload, sealParts, stageMigration,
} from '../src/server/migration.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { credentials, saveCredentials, saveTextingSettings } from '../src/server/texting/settings.ts';
import { enqueue } from '../src/server/texting/queue.ts';
import { fetchPublic, publish } from '../src/server/texting/public-media.ts';
import { deleteSocialMedia, getSocialMedia, mediaPath } from '../src/server/social/media.ts';
import { createBackup, restoreBackup } from '../src/server/backup.ts';

const PASS = 'a long passphrase for tests';

interface Place {
  dir: string;
  backups: string;
  db: DB;
  box: SecretBox;
}

function place(t: TestContext, name: string): Place {
  const dir = mkdtempSync(join(tmpdir(), `move-${name}-`));
  const db = openDb(dir);
  const box = SecretBox.fromDataDir(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, backups: join(dir, 'backups'), db, box };
}

/** What the old computer has: people, a Twilio login sealed with its own key, a social picture, and its own passkey. */
function fill(p: Place) {
  saveSettings(p.db, { businessName: 'Sunny Side', smsFooter: 'Sunny Side. Reply STOP to unsubscribe.' }, 't');
  const ana = createContact(p.db, { firstName: 'Ana', phone: '+12025550101' }, 't');
  seedOptIn(p.db, ana.id, 'sms');
  const bo = createContact(p.db, { firstName: 'Bo', phone: '+12025550102' }, 't');
  seedOptIn(p.db, bo.id, 'sms');
  saveCredentials(p.db, p.box, { accountSid: `AC${'a'.repeat(32)}`, authToken: 'twilio-token-secret', number: '+12025550100' }, 't');
  p.db.prepare("INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES ('old-passkey', x'01', 0, '[]', 'Old laptop', 1)").run();
  mkdirSync(join(p.dir, 'social-media'));
  writeFileSync(join(p.dir, 'social-media', 'cake.jpg'), randomBytes(3_500_000));
  writeFileSync(join(p.dir, 'social-media', 'tiny.png'), 'png');
  return { ana, bo };
}

const toFile = async (stream: Readable, path: string) => { await pipeline(stream, createWriteStream(path)); return path; };

test('a move is a file that holds the data, is sealed with the passphrase, and shows what is in it before anything changes', async (t) => {
  const a = place(t, 'a');
  fill(a);
  const before = describeInstance(a.db, a.dir);
  assert.equal(before.counts.contacts, 2);
  assert.equal(before.mediaFiles, 2);
  assert.equal(before.worker, null);

  const file = await toFile(exportMigration(a.db, a.dir, 'https://old.example', PASS, true).stream, join(a.dir, 'out.sfmove'));
  const bytes = readFileSync(file);
  for (const secret of ['twilio-token-secret', 'Sunny Side', '+12025550101', 'Sunny Side. Reply STOP', a.dir]) assert.ok(!bytes.includes(Buffer.from(secret)), `${secret} must not be readable in the file`);
  // Nothing unencrypted is left lying about.
  assert.deepEqual(readdirSync(a.dir).filter((n) => n.startsWith('migration-')), []);

  const staged = await stageMigration(file, PASS, a.dir, 'one');
  assert.equal(staged.counts.contacts, 2);
  assert.equal(staged.manifest.origin, 'https://old.example');
  assert.equal(staged.manifest.includesMedia, true);
  assert.equal(staged.manifest.mediaFiles, 2);
  assert.equal(staged.manifest.schema, MIGRATIONS_COUNT);
  assert.equal(staged.hasWorker, false);
});

test('a file with the wrong passphrase, a changed byte, a cut end, or extra bytes is refused, and leaves nothing behind', async (t) => {
  const a = place(t, 'a');
  fill(a);
  const file = await toFile(exportMigration(a.db, a.dir, 'https://old.example', PASS, true).stream, join(a.dir, 'out.sfmove'));
  const good = readFileSync(file);
  const refused = async (data: Buffer, passphrase = PASS, label = '') => {
    const path = join(a.dir, 'bad.sfmove');
    writeFileSync(path, data);
    await assert.rejects(stageMigration(path, passphrase, a.dir, 'bad'), /could not be opened|not a Shoutfetti|not valid|incomplete/, label);
    assert.deepEqual(readdirSync(a.dir).filter((n) => n.startsWith('migration-')), [], 'the unpacked files are removed');
  };
  await refused(good, 'a different long passphrase', 'wrong passphrase');
  const flipped = Buffer.from(good);
  flipped[Math.floor(good.length / 2)]! ^= 1;
  await refused(flipped, PASS, 'a changed byte');
  await refused(good.subarray(0, good.length - 40), PASS, 'cut end');
  await refused(good.subarray(0, 200), PASS, 'cut early');
  await refused(Buffer.concat([good, Buffer.from('extra')]), PASS, 'extra bytes');
  await refused(Buffer.from('not a move file at all, just some text that is long enough'), PASS, 'text');
  // A whole piece taken out of the middle is also caught: each piece knows its place.
  const second = good.readUInt32BE(21) + 21 + 5 + 16;
  const length = good.readUInt32BE(second);
  await refused(Buffer.concat([good.subarray(0, second), good.subarray(second + 5 + 16 + length)]), PASS, 'a piece removed');
  assert.throws(() => checkPassphrase('short'), /at least 12/);
  assert.throws(() => exportMigration(a.db, a.dir, 'https://x', 'short', true), /at least 12/);
});

test('a file that names something it should not, or comes from a newer Shoutfetti, is refused', async (t) => {
  const a = place(t, 'a');
  fill(a);
  const manifest = (over: Partial<Manifest> = {}): Part => ({
    name: 'manifest.json', size: 0,
    from: Buffer.from(JSON.stringify({ format: 1, createdAt: 'now', schema: MIGRATIONS_COUNT, origin: 'x', includesMedia: false, mediaFiles: 0, mediaBytes: 0, worker: null, counts: {}, ...over })),
  });
  const sized = (parts: Part[]) => parts.map((p) => ({ ...p, size: typeof p.from === 'string' ? statSync(p.from).size : p.from.length }));
  const stage = async (parts: Part[]) => stageMigration(await toFile(sealParts(sized(parts), PASS), join(a.dir, 'x.sfmove')), PASS, a.dir, 'x');
  const db = { name: 'shoutfetti.db', size: 0, from: Buffer.from('not really a database') };
  const key = { name: 'secrets.key', size: 0, from: Buffer.from('0'.repeat(64)) };
  for (const bad of ['../evil', '/etc/passwd', 'social-media/../x', 'social-media/a/b', 'social-media/.hidden', 'other.txt']) {
    await assert.rejects(stage([manifest(), db, key, { name: bad, size: 0, from: Buffer.from('x') }]), /not valid/, bad);
  }
  await assert.rejects(stage([manifest(), db, key, db]), /not valid/, 'the same name twice');
  await assert.rejects(stage([db, manifest(), key]), /not valid/, 'the manifest comes first');
  await assert.rejects(stage([manifest(), key]), /not valid/, 'no database');
  await assert.rejects(stage([manifest({ schema: MIGRATIONS_COUNT + 1 }), db, key]), /newer Shoutfetti/);
  await assert.rejects(stage([manifest(), { name: 'secrets.key', size: 0, from: Buffer.from('nope') }, db]), /not valid|damaged/);
  assert.deepEqual(readdirSync(a.dir).filter((n) => n.startsWith('migration-')), []);
});

test('putting a move in replaces the data and keeps the new place’s own sign-in, and the old logins still open', async (t) => {
  const a = place(t, 'a');
  const { ana } = fill(a);
  const b = place(t, 'b');
  // The new place has its own sign-in, its own key, an opt-out of its own, and something waiting.
  b.db.prepare("INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES ('new-passkey', x'02', 0, '[]', 'New phone', 2)").run();
  b.db.prepare("INSERT INTO sessions (hash, passkey_id, created_at, expires_at) VALUES ('keepme', 'new-passkey', 'now', 9999999999999)").run();
  const stranger = createContact(b.db, { firstName: 'Zed', phone: '+12025550177' }, 't');
  seedOptIn(b.db, stranger.id, 'sms');
  const same = createContact(b.db, { firstName: 'Ana', phone: '+12025550101' }, 't');
  seedOptIn(b.db, same.id, 'sms');
  optOut(b.db, same.id, 'sms', 'texted STOP', 't');
  const oldKey = readFileSync(join(b.dir, 'secrets.key'), 'utf8');
  assert.notEqual(oldKey, readFileSync(join(a.dir, 'secrets.key'), 'utf8'));
  // The old place is live, with a text waiting, and the move is made while it still is.
  saveTextingSettings(a.db, { contactEmail: 'owner@example.com' }, 't');
  enqueue(a.db, { kind: 'reply', to: '+12025550101', body: 'Waiting' }, Date.now());
  a.db.prepare("UPDATE texting SET value = 'true' WHERE key = 'live'").run();
  a.db.prepare("INSERT INTO texting (key, value) VALUES ('cloudSetupHash', '\"remembered\"')").run();

  const file = await toFile(exportMigration(a.db, a.dir, 'https://old.example', PASS, true).stream, join(a.dir, 'out.sfmove'));
  const staged = await stageMigration(file, PASS, b.dir, 'two');
  const done = await applyMigration(b.db, b.box, b.dir, b.backups, 'https://new.example', staged, { keepWorker: false, media: true }, 'tester');

  // The data is the old place's.
  assert.deepEqual(b.db.prepare('SELECT first_name FROM contacts ORDER BY id').all().map((r) => r.first_name), ['Ana', 'Bo']);
  assert.equal(done.counts.contacts, 2);
  assert.ok(existsSync(done.backup), 'what the new place had was backed up first');
  assert.equal(readdirSync(b.backups).length, 1);
  // The old place's provider login opens here, because its key came too, now and after a restart.
  assert.equal(credentials(b.db, b.box)?.authToken, 'twilio-token-secret');
  assert.equal(readFileSync(join(b.dir, 'secrets.key'), 'utf8'), readFileSync(join(a.dir, 'secrets.key'), 'utf8'));
  assert.equal(credentials(b.db, SecretBox.fromDataDir(b.dir))?.authToken, 'twilio-token-secret');
  assert.ok(!existsSync(join(b.dir, 'secrets.key.pending')));
  // The new place's own sign-in is untouched, and the old place's passkey did not come.
  assert.deepEqual(b.db.prepare('SELECT id FROM passkeys').all().map((r) => r.id), ['new-passkey']);
  assert.equal(b.db.prepare("SELECT count(*) AS n FROM sessions WHERE hash = 'keepme'").get()!.n, 1);
  // Everything is off and nothing waiting is sent again.
  assert.equal(b.db.prepare("SELECT value FROM texting WHERE key = 'live'").get()?.value === 'true', false);
  assert.equal(b.db.prepare("SELECT count(*) AS n FROM outbox WHERE status IN ('queued','sending')").get()!.n, 0);
  assert.equal(b.db.prepare("SELECT count(*) AS n FROM texting WHERE key = 'cloudSetupHash'").get()!.n, 0, 'the Worker will be told again');
  assert.equal(b.db.prepare("SELECT count(*) AS n FROM texting WHERE key = 'migrationKey'").get()!.n, 0);
  // An opt-out the new place already had is not undone.
  assert.equal(getContact(b.db, ana.id).smsStatus, 'opted_out');
  assert.equal(done.keptOptOuts, 1);
  // The social picture came, and the iPhone's shortcut, which holds the old address, needs a new code.
  assert.equal(done.mediaCopied, 2);
  assert.equal(statSync(join(b.dir, 'social-media', 'cake.jpg')).size, 3_500_000);
  assert.equal(done.newPhoneCode, true);
  assert.deepEqual(readdirSync(b.dir).filter((n) => n.startsWith('migration-')), [], 'the unpacked files are removed');
  // New rows get new numbers, not ones that were used.
  const fresh = createContact(b.db, { firstName: 'Cy', phone: '+12025550103' }, 't');
  assert.ok(fresh.id > 2);
});

test('without the social library nothing of it is copied, and a Worker comes only when asked', async (t) => {
  const a = place(t, 'a');
  fill(a);
  writeFileSync(join(a.dir, 'config.json'), JSON.stringify({ origin: 'https://old.example', edge: { url: 'https://moms.workers.dev' } }));
  writeFileSync(join(a.dir, 'edge.key'), `${'e'.repeat(40)}\n`);
  assert.equal(describeInstance(a.db, a.dir).worker, 'https://moms.workers.dev');
  const file = await toFile(exportMigration(a.db, a.dir, 'https://old.example', PASS, false).stream, join(a.dir, 'out.sfmove'));

  const keep = place(t, 'keep');
  const stagedKeep = await stageMigration(file, PASS, keep.dir, 'k');
  assert.equal(stagedKeep.manifest.includesMedia, false);
  assert.equal(stagedKeep.hasWorker, true);
  const done = await applyMigration(keep.db, keep.box, keep.dir, keep.backups, 'https://new.example', stagedKeep, { keepWorker: true, media: true }, 't');
  assert.equal(done.mediaCopied, 0);
  assert.equal(done.restartNeeded, true);
  assert.equal(readFileSync(join(keep.dir, 'edge.key'), 'utf8').trim(), 'e'.repeat(40));
  assert.equal(JSON.parse(readFileSync(join(keep.dir, 'config.json'), 'utf8')).edge.url, 'https://moms.workers.dev');
  assert.equal(done.newPhoneCode, false, 'the Worker is the address the phone already uses');

  const leave = place(t, 'leave');
  const stagedLeave = await stageMigration(file, PASS, leave.dir, 'l');
  const left = await applyMigration(leave.db, leave.box, leave.dir, leave.backups, 'https://new.example', stagedLeave, { keepWorker: false, media: false }, 't');
  assert.equal(left.restartNeeded, false);
  assert.ok(!existsSync(join(leave.dir, 'edge.key')), 'declined: this place keeps its own');
});

test('a move that was stopped half way is finished at the next start if the database says so, and undone if it does not', async (t) => {
  const p = place(t, 'p');
  const key = 'c'.repeat(64);
  const { createHash } = await import('node:crypto');
  writeFileSync(join(p.dir, 'secrets.key.pending'), `${key}\n`);
  // The database never heard of it: a leftover, removed.
  finishKey(p.dir, p.db);
  assert.ok(!existsSync(join(p.dir, 'secrets.key.pending')));
  assert.notEqual(readFileSync(join(p.dir, 'secrets.key'), 'utf8').trim(), key);
  // The database said it was coming: it is finished.
  writeFileSync(join(p.dir, 'secrets.key.pending'), `${key}\n`);
  p.db.prepare("INSERT INTO texting (key, value) VALUES ('migrationKey', ?)").run(createHash('sha256').update(key).digest('hex'));
  finishKey(p.dir, p.db, p.box);
  assert.equal(readFileSync(join(p.dir, 'secrets.key'), 'utf8').trim(), key);
  assert.equal(p.db.prepare("SELECT count(*) AS n FROM texting WHERE key = 'migrationKey'").get()!.n, 0);
});

test('an upload is written to disk as it comes, refused if it is too big, and old leftovers are cleared', async (t) => {
  const p = place(t, 'p');
  const path = await saveUpload(Readable.from([Buffer.alloc(100, 1), Buffer.alloc(100, 2)]), p.dir, 'u1');
  assert.equal(statSync(path).size, 200);
  await assert.rejects(saveUpload(Readable.from([Buffer.alloc(100)]), p.dir, 'u2', 50), /too large/);
  assert.ok(!existsSync(join(p.dir, 'migration-upload-u2.sfmove')));
  await assert.rejects(saveUpload(Readable.from([Buffer.alloc(3)]), p.dir, 'u3'), /not a Shoutfetti move file/);
  const old = new Date(Date.now() - 7 * 3600 * 1000);
  utimesSync(path, old, old);
  mkdirSync(join(p.dir, 'migration-stage-x'));
  writeFileSync(join(p.dir, 'keep.txt'), 'x');
  purgeMigrationLeftovers(p.dir, Date.now());
  assert.ok(!existsSync(path), 'an old upload is cleared');
  assert.ok(existsSync(join(p.dir, 'migration-stage-x')), 'a recent one is not');
  assert.ok(existsSync(join(p.dir, 'keep.txt')), 'and nothing else is touched');
});

const addRow = (db: DB, file: string, mime = 'image/jpeg') => Number(db.prepare(
  "INSERT INTO social_media (name, file, mime, kind, size, width, height, sha, created_at) VALUES ('Cake.jpg', ?, ?, 'image', 1, 1, 1, ?, 'now')",
).run(file, mime, randomBytes(8).toString('hex')).lastInsertRowid);
const moveOf = (p: Place) => toFile(exportMigration(p.db, p.dir, 'https://old.example', PASS, true).stream, join(p.dir, 'out.sfmove'));
const GOOD_NAME = `${'ab'.repeat(16)}.jpg`;

test('a move whose library names anything but its own files, or shows one as something else, is refused', async (t) => {
  const b = place(t, 'b');
  for (const [file, mime] of [['../secrets.key', 'image/jpeg'], ['/etc/hostname', 'image/jpeg'], [`../${GOOD_NAME}`, 'image/jpeg'], [`${GOOD_NAME}\n`, 'image/jpeg'], ['cake.jpg', 'image/jpeg'],
    [GOOD_NAME.replace('.jpg', '.html'), 'text/html'], [GOOD_NAME, 'text/html'], [GOOD_NAME, 'image/svg+xml']] as const) {
    const a = place(t, 'a');
    fill(a);
    addRow(a.db, file, mime);
    await assert.rejects(stageMigration(await moveOf(a), PASS, b.dir, 'x'), /not valid/, `${file} ${mime}`);
    assert.deepEqual(readdirSync(b.dir).filter((n) => n.startsWith('migration-')), []);
  }
  const a = place(t, 'a');
  fill(a);
  addRow(a.db, GOOD_NAME);
  const staged = await stageMigration(await moveOf(a), PASS, b.dir, 'ok');
  await applyMigration(b.db, b.box, b.dir, b.backups, 'https://new.example', staged, { keepWorker: false, media: true }, 't');
  assert.equal(getSocialMedia(b.db, 1).file, GOOD_NAME, 'a real one still comes');
});

test('a library row that names a file elsewhere opens nothing, and removing it leaves that file alone', (t) => {
  const p = place(t, 'p');
  mkdirSync(join(p.dir, 'social-media'));
  writeFileSync(join(p.dir, 'outside.txt'), 'keep me');
  const id = addRow(p.db, '../outside.txt');
  assert.throws(() => getSocialMedia(p.db, id), /no longer exists/);
  assert.throws(() => mediaPath(p.dir, '../outside.txt'), /no longer exists/);
  deleteSocialMedia(p.db, p.dir, id, 't');
  assert.equal(readFileSync(join(p.dir, 'outside.txt'), 'utf8'), 'keep me');
  assert.equal(p.db.prepare('SELECT count(*) AS n FROM social_media').get()!.n, 0);
  // An ordinary one is removed with its file, and is shown as what its name says it is.
  writeFileSync(mediaPath(p.dir, GOOD_NAME), 'x');
  const good = addRow(p.db, GOOD_NAME, 'text/html');
  assert.equal(getSocialMedia(p.db, good).mime, 'image/jpeg');
  deleteSocialMedia(p.db, p.dir, good, 't');
  assert.ok(!existsSync(mediaPath(p.dir, GOOD_NAME)));
});

test('a file that holds a trigger or a view of its own is refused before anything in it runs, moved or restored', async (t) => {
  const b = place(t, 'b');
  for (const sql of [
    "CREATE TRIGGER back AFTER DELETE ON public_media BEGIN INSERT INTO public_media VALUES (OLD.token, 'text/html', OLD.data, OLD.sha, OLD.expires_at); END",
    'DROP TRIGGER consent_events_append_only; CREATE TRIGGER consent_events_append_only BEFORE UPDATE ON consent_events BEGIN DELETE FROM contacts; END',
    'CREATE VIEW extra AS SELECT 1 AS n',
  ]) {
    const a = place(t, 'a');
    fill(a);
    a.db.exec(sql);
    await assert.rejects(stageMigration(await moveOf(a), PASS, b.dir, 'x'), /not valid/, sql);
    const backup = createBackup(a.db, a.dir, a.backups);
    assert.throws(() => restoreBackup(backup, b.dir, join(a.dir, 'backup.key')), /damaged/, sql);
  }
  assert.deepEqual(readdirSync(b.dir).filter((n) => n.startsWith('migration-') || n.startsWith('verify-')), []);
});

test('published files never come with a move, and only pictures and videos are ever handed out', async (t) => {
  const a = place(t, 'a');
  fill(a);
  publish(a.db, Buffer.from('picture'), 'image/jpeg', Date.now());
  const staged = await stageMigration(await moveOf(a), PASS, a.dir, 'x');
  const b = place(t, 'b');
  await applyMigration(b.db, b.box, b.dir, b.backups, 'https://new.example', staged, { keepWorker: false, media: true }, 't');
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM public_media').get()!.n, 0);
  for (const [type, shown] of [['image/jpeg', true], ['video/mp4', true], ['text/html', false], ['image/svg+xml', false], ['application/xhtml+xml', false], ['', false]] as const) {
    const token = publish(b.db, Buffer.from(`of type ${type}`), type, Date.now());
    assert.equal(fetchPublic(b.db, `${token}.jpg`, Date.now()) !== null, shown, type);
  }
});
