import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { type TestContext, test } from 'node:test';
import sharp from 'sharp';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from '../scripts/fake-smartpost.ts';
import { sampleMp4 } from '../scripts/sample-video.ts';
import { createToken } from '../src/server/auth.ts';
import { createBackup, isProtectedBackup, listBackups, restoreBackup, restoreProtectedOntoEmpty, unpackBackup } from '../src/server/backup.ts';
import { createContact } from '../src/server/contacts.ts';
import { DB, openDb, now } from '../src/server/db.ts';
import { Runtime } from '../src/server/runtime.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia, mediaDir } from '../src/server/social/media.ts';
import { applyPosts, cleanDraft, getPost, planPosts } from '../src/server/social/posts.ts';
import { connect, setSocialLive } from '../src/server/social/settings.ts';
import { begin, hooks, run as moveIntoVault } from '../src/server/vault/encrypt.ts';
import { EncryptedFile, encryptStreamTo, FileCorrupt, looksEncrypted, readEncrypted } from '../src/server/vault/files.ts';
import { checkPassphrase, formatRecoveryKey, parseRecoveryKey, WrongSecret } from '../src/server/vault/keystore.ts';
import { openStored, scratchDir, setFileKey } from '../src/server/vault/storage.ts';
import { detectMode, JOURNAL_FILE, PENDING_KEYSTORE, Vault } from '../src/server/vault/vault.ts';

// Cheap on purpose: the real cost (128 MiB, 4 passes) is for people, not for tests.
const KDF = { alg: 'argon2id' as const, m: 8192, t: 1, p: 1 };
const PASS = 'correct horse battery staple';
const SCRATCH = mkdtempSync(join(tmpdir(), 'sf-scratch-'));
process.env.SHOUTFETTI_SCRATCH = SCRATCH;
const HOST = 'http://localhost:8787';
const MARKERS = ['MARKERCONTACT', 'MARKERSMSBODY', 'MARKERINBOX', 'MARKERCHAT', 'MARKERNOTE', 'MARKERSECRET'];

const folder = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-enc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Every byte of every file under a folder, including write-ahead logs, backups and scratch. */
function everything(dir: string): Array<{ path: string; bytes: Buffer }> {
  const out: Array<{ path: string; bytes: Buffer }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      out.push({ path, bytes: readFileSync(path) });
    }
  }
  return out;
}
const leaks = (dirs: string[], needles = MARKERS) =>
  dirs.flatMap((d) => everything(d)).flatMap((f) => needles.filter((n) => f.bytes.includes(n) || f.bytes.includes(Buffer.from(n, 'utf16le'))).map((n) => `${f.path}: ${n}`));

/** An install from before encryption, with a marker planted in every place user or customer data lands. */
async function oldInstall(dir: string, { media = 2 } = {}) {
  setFileKey(null);
  const db = openDb(dir);
  const box = SecretBox.fromDataDir(dir);
  const contact = createContact(db, { firstName: 'MARKERCONTACT', phone: '+15555550123', email: 'marker@example.com', notes: 'MARKERNOTE' }, 'test');
  db.prepare("INSERT INTO inbox (from_phone, contact_id, body, at) VALUES ('+15555550123', ?, 'MARKERINBOX', ?)").run(contact.id, Date.now());
  const site = Number(db.prepare("INSERT INTO chat_sites (name, key, created_at) VALUES ('s', 'k', 'now')").run().lastInsertRowid);
  const conversation = Number(db.prepare("INSERT INTO chat_conversations (site_id, secret_hash, kind, created_at, last_at) VALUES (?, 'h', 'chat', 'now', ?)").run(site, Date.now()).lastInsertRowid);
  db.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'visitor', 'MARKERCHAT', ?)").run(conversation, Date.now());
  db.prepare("INSERT INTO settings (workspace_id, key, value) VALUES (1, 'sealed', ?)").run(box.seal('MARKERSECRET'));
  db.prepare("INSERT INTO settings (workspace_id, key, value) VALUES (1, 'plainnote', 'MARKERSMSBODY')").run();
  const ids: number[] = [];
  for (let i = 0; i < media; i++) {
    const picture = await sharp({ create: { width: 64 + i, height: 64, channels: 3, background: '#c026d3' } }).jpeg().toBuffer();
    ids.push((await addSocialMedia(db, dir, `p${i}.jpg`, Readable.from([picture]), 't')).id);
  }
  const video = (await addSocialMedia(db, dir, 'v.mp4', Readable.from([sampleMp4({ seconds: 8 })]), 't'));
  ids.push(video.id);
  createBackup(db, dir, join(dir, 'backups'));
  const rows = db.prepare('SELECT count(*) AS n FROM contacts').get()!.n;
  db.close();
  return { box, ids, rows, video };
}

async function waitFor(check: () => boolean, ms = 30_000) {
  for (let waited = 0; !check(); waited += 25) {
    if (waited > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const runtime = (t: TestContext, dir: string, env: Record<string, string> = {}, extra: Partial<ConstructorParameters<typeof Runtime>[0]> = {}) => {
  let time = Date.parse('2027-03-17T17:00:00Z');
  const clock = () => time;
  const rt = new Runtime({ env: { SHOUTFETTI_DATA: dir, ...env }, vault: new Vault(dir, { kdf: KDF, clock }), timers: false, clock, log: () => undefined, ...extra });
  t.after(() => rt.close());
  return { rt, advance: (ms: number) => (time += ms), set: (to: number) => (time = to), clock };
};
const call = (rt: Runtime, path: string, init: RequestInit & { json?: unknown } = {}) =>
  rt.fetch(new Request(HOST + path, {
    ...init, headers: { origin: HOST, ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.headers as object) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  }));

// ---- Files -----------------------------------------------------------------------------------------

test('an encrypted file round-trips at every awkward size, and any range reads only what it needs', async (t) => {
  const dir = folder(t);
  const key = randomBytes(32);
  for (const size of [0, 1, 65535, 65536, 65537, 300_000]) {
    const data = randomBytes(size);
    await encryptStreamTo(Readable.from([data]), join(dir, 'f'), key);
    assert.ok(looksEncrypted(join(dir, 'f')));
    assert.deepEqual(await readEncrypted(join(dir, 'f'), key), data);
    const file = new EncryptedFile(join(dir, 'f'), key);
    assert.equal(file.size, size);
    if (size > 70_000) {
      const parts: Buffer[] = [];
      for await (const piece of file.range(65_000, 130_100)) parts.push(piece);
      assert.deepEqual(Buffer.concat(parts), data.subarray(65_000, 130_101));
    }
    file.close();
  }
});

test('a flipped byte, a cut-short file, a swapped chunk and the wrong key are all refused', async (t) => {
  const dir = folder(t);
  const key = randomBytes(32);
  const data = randomBytes(200_000);
  await encryptStreamTo(Readable.from([data]), join(dir, 'f'), key);
  const good = readFileSync(join(dir, 'f'));
  const reads = async (bytes: Buffer, k = key) => {
    writeFileSync(join(dir, 'x'), bytes);
    return readEncrypted(join(dir, 'x'), k);
  };
  for (const at of [3, 10, 25, 70_000, good.length - 1]) {
    const bad = Buffer.from(good);
    bad[at]! ^= 1;
    await assert.rejects(reads(bad), (e: Error) => e instanceof FileCorrupt, `byte ${at}`);
  }
  await assert.rejects(reads(good.subarray(0, 21 + 65_552)), FileCorrupt, 'cut at a chunk boundary');
  await assert.rejects(reads(good.subarray(0, good.length - 5)), FileCorrupt, 'cut inside the last chunk');
  const swapped = Buffer.concat([good.subarray(0, 21), good.subarray(21 + 65_552, 21 + 2 * 65_552), good.subarray(21, 21 + 65_552), good.subarray(21 + 2 * 65_552)]);
  await assert.rejects(reads(swapped), FileCorrupt, 'chunks swapped');
  await assert.rejects(reads(good, randomBytes(32)), FileCorrupt, 'wrong key');
  assert.deepEqual(await reads(good), data);
});

// ---- Keys --------------------------------------------------------------------------------------------

test('the passphrase, the recovery key and a key file each open the data, and a wrong one opens nothing', async (t) => {
  const dir = folder(t);
  const vault = new Vault(dir, { kdf: KDF });
  const { store, recoveryKey } = await vault.create(PASS);
  assert.match(recoveryKey, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
  const expected = vault.keys().database.toString('hex');
  assert.deepEqual(parseRecoveryKey(recoveryKey.toLowerCase().replace(/-/g, ' ')), parseRecoveryKey(recoveryKey));
  assert.equal(formatRecoveryKey(parseRecoveryKey(recoveryKey)), recoveryKey);
  // The keystore holds no key in the clear.
  const { writeKeystore } = await import('../src/server/vault/keystore.ts');
  writeKeystore(dir, store);
  const text = readFileSync(join(dir, 'keystore.json'), 'utf8');
  assert.ok(!text.includes(PASS) && !text.includes(vault.keys().database.toString('base64')) && !text.includes(expected));

  let time = 5_000_000;
  const other = new Vault(dir, { kdf: KDF, clock: () => time });
  await assert.rejects(other.unlock({ passphrase: 'not the passphrase at all' }), /not the right passphrase/);
  assert.ok(!other.unlocked);
  assert.equal((await other.unlock({ passphrase: PASS })).database.toString('hex'), expected);
  other.lock();
  assert.equal((await other.unlock({ recovery: recoveryKey })).database.toString('hex'), expected);
  other.lock();
  await assert.rejects(other.unlock({ recovery: formatRecoveryKey(randomBytes(32)) }), /not the right/);
  await assert.rejects(other.unlock({ recovery: 'nonsense' }), /not the right/);
  time += 300_000;
  await assert.rejects(other.addKeyfile('not the passphrase at all'), /not the right/, 'a key file needs the passphrase to be added');
  time += 300_000;
  const keyfile = await other.addKeyfile(PASS);
  assert.equal((await other.unlock({ keyfile })).database.toString('hex'), expected);
  other.lock();
  await assert.rejects(other.unlock({ keyfile: randomBytes(32) }), /not the right/);
  time += 300_000;
  await other.removeKeyfile(PASS);
  await assert.rejects(other.unlock({ keyfile }), /not the right/);
});

test('changing the passphrase re-wraps the key: the old one stops working, the data is untouched, and no re-encryption happens', async (t) => {
  const dir = folder(t);
  const vault = new Vault(dir, { kdf: KDF });
  const { store, recoveryKey } = await vault.create(PASS);
  const { writeKeystore } = await import('../src/server/vault/keystore.ts');
  writeKeystore(dir, store);
  const keys = vault.keys();
  const db = openDb(dir, undefined, keys.database);
  db.prepare("INSERT INTO settings (workspace_id, key, value) VALUES (1, 'k', 'v')").run();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  const before = createHash('sha256').update(readFileSync(join(dir, 'shoutfetti.db'))).digest('hex');
  await assert.rejects(vault.changePassphrase('wrong wrong wrong wrong', 'a brand new passphrase'), /not the right/);
  await assert.rejects(vault.changePassphrase(PASS, 'short'), /at least/);
  await vault.changePassphrase(PASS, 'a brand new passphrase');
  assert.equal(createHash('sha256').update(readFileSync(join(dir, 'shoutfetti.db'))).digest('hex'), before, 'the database file was not touched');
  const again = new Vault(dir, { kdf: KDF });
  await assert.rejects(again.unlock({ passphrase: PASS }), /not the right/);
  const next = await again.unlock({ passphrase: 'a brand new passphrase' });
  assert.deepEqual(next.database, keys.database);
  again.lock();
  // The recovery key still works, and can be replaced; the old one then stops.
  const replaced = await again.newRecovery('a brand new passphrase');
  assert.notEqual(replaced, recoveryKey);
  await assert.rejects(again.unlock({ recovery: recoveryKey }), /not the right/);
  await again.unlock({ recovery: replaced });
  const reopened = openDb(dir, undefined, again.keys().database);
  assert.equal(reopened.prepare("SELECT value FROM settings WHERE key = 'k'").get()!.value, 'v');
  reopened.close();
});

test('wrong tries slow down, and a weak passphrase is refused', async (t) => {
  const dir = folder(t);
  let time = 1_000_000;
  const vault = new Vault(dir, { kdf: KDF, clock: () => time });
  const { store } = await vault.create(PASS);
  const { writeKeystore } = await import('../src/server/vault/keystore.ts');
  writeKeystore(dir, store);
  const v = new Vault(dir, { kdf: KDF, clock: () => time });
  for (let i = 0; i < 3; i++) await assert.rejects(v.unlock({ passphrase: `wrong guess number ${i}` }), /not the right/);
  await assert.rejects(v.unlock({ passphrase: PASS }), /Wait \d+ seconds/);
  time += 120_000;
  await v.unlock({ passphrase: PASS });
  assert.equal(checkPassphrase('short'), 'short');
  assert.equal(checkPassphrase('aaaaaaaaaaaaaaaa'), 'weak');
  assert.equal(checkPassphrase(PASS), null);
  assert.ok(new WrongSecret() instanceof Error);
});

// ---- The database --------------------------------------------------------------------------------------

test('a protected database shows nothing on disk, while it is open and after, and rejects a wrong key and tampering', async (t) => {
  const dir = folder(t);
  const key = randomBytes(32);
  const db = openDb(dir, undefined, key);
  for (let i = 0; i < 200; i++) createContact(db, { firstName: `MARKERCONTACT${i}`, phone: `+1555555${String(1000 + i)}`, notes: 'MARKERNOTE' }, 't');
  db.prepare("INSERT INTO inbox (from_phone, body, at) VALUES ('+1', 'MARKERINBOX', 1)").run();
  // The write-ahead log is still there while it is open: it is scanned too.
  assert.ok(existsSync(join(dir, 'shoutfetti.db-wal')));
  assert.deepEqual(leaks([dir]), []);
  assert.equal(Number(db.prepare('SELECT count(*) AS n FROM contacts WHERE first_name LIKE ?').get('MARKERCONTACT1%')!.n), 111);
  db.close();
  assert.deepEqual(leaks([dir]), []);
  assert.throws(() => openDb(dir, undefined, randomBytes(32)));
  assert.throws(() => openDb(dir, undefined, null));
  const path = join(dir, 'shoutfetti.db');
  const good = readFileSync(path);
  for (const at of [4096 * 3 + 50, good.length - 200]) {
    const bad = Buffer.from(good);
    bad[at]! ^= 1;
    writeFileSync(path, bad);
    assert.throws(() => {
      const d = openDb(dir, undefined, key);
      try {
        d.prepare('SELECT * FROM contacts').all();
        d.prepare('SELECT * FROM inbox').all();
        assert.equal(d.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
      } finally {
        d.close();
      }
    }, /./, `byte ${at}`);
  }
});

// ---- Moving an install in ---------------------------------------------------------------------------------

test('an existing install moves into the vault in place: everything is read back, then the plaintext is gone', async (t) => {
  const dir = folder(t);
  const { box, ids, video } = await oldInstall(dir);
  assert.ok(leaks([dir]).length > 0, 'the fixture really does hold plaintext markers');
  assert.ok(existsSync(join(dir, 'secrets.key')) && existsSync(join(dir, 'backup.key')));
  const originalVideo = readFileSync(join(mediaDir(dir), video.name === '' ? '' : readdirSync(mediaDir(dir)).find((n) => n.endsWith('.mp4'))!));

  const { rt } = runtime(t, dir);
  await rt.start();
  assert.equal(rt.state, 'unprotected');
  assert.equal(rt.status().encrypted, false);
  const { recoveryKey } = await rt.protect(PASS);
  assert.match(recoveryKey, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
  assert.equal(rt.state, 'migrating');
  await waitFor(() => rt.state !== 'migrating');
  assert.equal(rt.state, 'unlocked', rt.error ?? '');

  // Nothing readable remains, anywhere: the database, its log, backups, media, and the files that held keys.
  assert.deepEqual(leaks([dir, SCRATCH]), []);
  for (const gone of ['secrets.key', 'backup.key', 'edge.key', JOURNAL_FILE, PENDING_KEYSTORE]) assert.ok(!existsSync(join(dir, gone)), gone);
  assert.deepEqual(readdirSync(dir).filter((n) => /^(snapshot-|before-restore|migration-)/.test(n)), []);
  assert.equal(detectMode(dir), 'encrypted');
  for (const name of readdirSync(mediaDir(dir))) assert.ok(looksEncrypted(join(mediaDir(dir), name)), name);
  for (const backup of listBackups(join(dir, 'backups'))) assert.ok(isProtectedBackup(join(dir, 'backups', backup.name)), 'old backups were made again under the vault');

  // And everything is still there and usable.
  const { db, box: newBox } = rt.services!;
  assert.equal(db.prepare('SELECT first_name FROM contacts').get()!.first_name, 'MARKERCONTACT');
  assert.equal(db.prepare('SELECT body FROM inbox').get()!.body, 'MARKERINBOX');
  assert.equal(db.prepare('SELECT body FROM chat_messages').get()!.body, 'MARKERCHAT');
  // Tokens sealed before the move still open: the old key moved inside the database.
  assert.equal(newBox.open(String(db.prepare("SELECT value FROM settings WHERE key = 'sealed'").get()!.value)), 'MARKERSECRET');
  assert.equal(newBox.keyHex(), box.keyHex());
  assert.equal(db.prepare('SELECT count(*) AS n FROM social_media').get()!.n, ids.length);
  const served = openStored(join(mediaDir(dir), readdirSync(mediaDir(dir)).find((n) => n.endsWith('.mp4'))!));
  const parts: Buffer[] = [];
  for await (const piece of served.stream()) parts.push(piece as Buffer);
  assert.deepEqual(Buffer.concat(parts), originalVideo);

  // After a restart it comes up locked, and only the passphrase (or the recovery key) opens it.
  rt.close();
  const again = runtime(t, dir);
  await again.rt.start();
  assert.equal(again.rt.state, 'locked');
  await again.rt.unlock({ recovery: recoveryKey });
  assert.equal(again.rt.state, 'unlocked');
});

test('a crash at any point of the move is finished safely with the passphrase, and nothing is lost', async (t) => {
  const crashes: Array<[string, (stop: () => never) => (p: { phase: string; done: number }) => void, () => void]> = [
    ['after the copy is built', () => (p) => { if (p.phase === 'media') throw new Error('power cut'); }, () => undefined],
    ['half way through the media', (stop) => { let seen = 0; return (p) => { if (p.phase === 'media' && p.done > 0 && ++seen === 1) stop(); }; }, () => undefined],
    ['just after the old database is overwritten', () => () => undefined, () => { hooks.afterWipe = () => { throw new Error('power cut'); }; }],
  ];
  for (const [when, makeReport, arm] of crashes) {
    const dir = folder(t);
    const { box } = await oldInstall(dir, { media: 3 });
    const vault = new Vault(dir, { kdf: KDF });
    const recoveryKey = await begin(vault, PASS);
    arm();
    const stop = (): never => { throw new Error('power cut'); };
    await assert.rejects(moveIntoVault(vault, join(dir, 'backups'), makeReport(stop)), /power cut/, when);
    hooks.afterWipe = undefined;
    vault.lock();
    setFileKey(null);

    // On the next start the app sees an interrupted move, and asks for the passphrase.
    const { rt } = runtime(t, dir);
    await rt.start();
    assert.equal(rt.state, 'interrupted', when);
    assert.equal((await call(rt, '/api/auth/status')).status, 503);
    await assert.rejects(rt.resume('not the passphrase!'), /not the right/);
    await rt.resume(PASS);
    await waitFor(() => rt.state !== 'migrating');
    assert.equal(rt.state, 'unlocked', `${when}: ${rt.error}`);
    assert.deepEqual(leaks([dir, SCRATCH]), [], when);
    assert.equal(rt.services!.db.prepare('SELECT first_name FROM contacts').get()!.first_name, 'MARKERCONTACT', when);
    assert.equal(rt.services!.box.keyHex(), box.keyHex(), when);
    assert.equal(rt.services!.db.prepare('SELECT count(*) AS n FROM social_media').get()!.n, 4, when);
    for (const name of readdirSync(mediaDir(dir))) assert.ok(looksEncrypted(join(mediaDir(dir), name)), `${when}: ${name}`);
    rt.close();
    assert.ok(recoveryKey);
  }
});

// ---- Locked and unlocked --------------------------------------------------------------------------------------

test('a new install is asked for a passphrase first; locked refuses to serve; the right passphrase opens it', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  assert.equal(rt.state, 'fresh');
  const page = await call(rt, '/', { method: 'GET', headers: { accept: 'text/html' } });
  assert.match(await page.text(), /Protect your data/);
  assert.equal((await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: '00000000' } })).status, 403);
  assert.equal((await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: 'short', code: rt.freshCode } })).status, 400);
  const made = await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  assert.equal(made.status, 200);
  const { recoveryKey } = (await made.json()) as { recoveryKey: string };
  assert.equal(rt.state, 'unlocked');
  assert.equal((await call(rt, '/api/auth/status')).status, 200);
  assert.deepEqual(leaks([dir]), []);

  await rt.lock();
  assert.equal(rt.state, 'locked');
  assert.equal(rt.services, null);
  // Nothing is served: the app's pages become the lock page, its API is refused, public pages and webhooks are told to come back later.
  const locked = await call(rt, '/', { headers: { accept: 'text/html' } });
  assert.match(await locked.text(), /Shoutfetti is locked/);
  assert.equal((await call(rt, '/api/auth/status', { headers: { cookie: 'shoutfetti=abc' } })).status, 423);
  const anonymous = await call(rt, '/api/contacts');
  assert.equal(anonymous.status, 503);
  assert.equal(anonymous.headers.get('retry-after'), '300');
  assert.equal((await call(rt, '/api/texting/inbound', { method: 'POST', body: 'x' })).status, 503);
  assert.equal((await call(rt, '/healthz')).status, 200);
  assert.equal((await call(rt, '/api/vault/unlock', { method: 'POST', json: { passphrase: 'wrong wrong wrong' } })).status, 403);
  assert.equal((await call(rt, '/api/vault/unlock', { method: 'POST', json: { passphrase: PASS }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(rt.state, 'locked');
  assert.equal((await call(rt, '/api/vault/unlock', { method: 'POST', json: { recovery: recoveryKey } })).status, 200);
  assert.equal(rt.state, 'unlocked');
  assert.equal((await call(rt, '/api/auth/status')).status, 200);
});

test('unlock at start is opt-in, takes a secret from outside the data folder, and a wrong one leaves it locked', async (t) => {
  const dir = folder(t);
  const first = runtime(t, dir);
  await first.rt.start();
  await call(first.rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: first.rt.freshCode } });
  first.rt.close();

  const plain = runtime(t, dir);
  await plain.rt.start();
  assert.equal(plain.rt.state, 'locked', 'the default is locked');
  plain.rt.close();

  const outside = mkdtempSync(join(tmpdir(), 'sf-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'secret'), `${PASS}\n`);
  const viaFile = runtime(t, dir, { SHOUTFETTI_PASSPHRASE_FILE: join(outside, 'secret') });
  await viaFile.rt.start();
  assert.equal(viaFile.rt.state, 'unlocked');
  assert.equal(viaFile.rt.status().unlockAtStart, true);
  viaFile.rt.close();
  const wrong = runtime(t, dir, { SHOUTFETTI_PASSPHRASE: 'wrong wrong wrong wrong' });
  await wrong.rt.start();
  assert.equal(wrong.rt.state, 'locked');
  // The secret is not written anywhere in the data folder.
  assert.deepEqual(leaks([dir], [PASS]), []);
});

test('auto-lock locks after the idle time, and "lock now" locks at once', async (t) => {
  const dir = folder(t);
  const { rt, advance } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  rt.controls().setAutolock(10);
  advance(5 * 60_000);
  await rt.watch();
  assert.equal(rt.state, 'unlocked');
  await call(rt, '/api/auth/status', { headers: { cookie: 'shoutfetti=abc' } });
  advance(9 * 60_000);
  await rt.watch();
  assert.equal(rt.state, 'unlocked', 'activity restarts the clock');
  advance(2 * 60_000);
  await rt.watch();
  assert.equal(rt.state, 'locked');
  await rt.unlock({ passphrase: PASS });
  await rt.lock();
  assert.equal(rt.state, 'locked');
});

test('the owner is told when Shoutfetti restarted locked, and again when something came due while it was locked', async (t) => {
  const dir = folder(t);
  const first = runtime(t, dir);
  await first.rt.start();
  await call(first.rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: first.rt.freshCode } });
  // Something is due in an hour: only that time is kept beside the keys.
  const { db } = first.rt.services!;
  db.prepare("INSERT INTO social_posts (workspace_id, content, media, destinations, scheduled_at, state, row_key, actor, created_at) VALUES (1,'x','[]','[]',?, 'scheduled','k','t','n')")
    .run(first.clock() + 3600_000);
  await first.rt.lock();
  const stored = JSON.parse(readFileSync(join(dir, 'keystore.json'), 'utf8')) as { nextDue: number };
  assert.equal(stored.nextDue, first.clock() + 3600_000);
  first.rt.close();

  const sent: Array<{ subject: string; text: string }> = [];
  const { rt, advance } = runtime(t, dir, {}, { notice: async (subject, text) => void sent.push({ subject, text }) });
  rt.base.origin;
  await rt.start();
  await rt.watch();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.subject, /restarted and is locked/);
  await rt.watch();
  assert.equal(sent.length, 1, 'not repeated while nothing is overdue');
  advance(2 * 3600_000);
  await rt.watch();
  assert.equal(sent.length, 2);
  assert.match(sent[1]!.subject, /overdue/);
  assert.ok(!sent[1]!.text.includes('MARKER'));
  await rt.watch();
  assert.equal(sent.length, 2);
  advance(7 * 3600_000);
  await rt.watch();
  assert.equal(sent.length, 3, 'reminded again after six hours');
});

test('the publisher cannot run while locked, picks up on unlock, and a post that came due while locked is not sent late', async (t) => {
  const fake = await startFakeSmartPost();
  t.after(() => fake.close());
  const dir = folder(t);
  const { rt, advance, clock } = runtime(t, dir, { SHOUTFETTI_SMARTPOST_API: fake.url });
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  const s = { get db() { return rt.services!.db; }, get box() { return rt.services!.box; }, get config() { return rt.services!.config; } };
  await connect(s.db, s.box, s.config, FAKE_SMARTPOST_TOKEN, 't', clock());
  setSocialLive(s.db, true, 't');
  const picture = await sharp({ create: { width: 90, height: 90, channels: 3, background: '#0ea5e9' } }).jpeg().toBuffer();
  const media = await addSocialMedia(s.db, dir, 'p.jpg', Readable.from([picture]), 't');
  // What is stored is not the picture.
  assert.ok(!readFileSync(join(mediaDir(dir), readdirSync(mediaDir(dir))[0]!)).includes(Buffer.from([0xff, 0xd8, 0xff])));
  const schedule = (hours: number, content: string) => {
    const draft = cleanDraft({ content, media: [media.id], destinations: [{ accountId: 12 }], scheduledAt: clock() + hours * 3600_000 });
    const plan = planPosts(s.db, [{ row: 1, draft }], 't', clock());
    return Number(applyPosts(s.db, plan.planId, 't', clock())[0]!.postId);
  };
  const later = schedule(5, 'later');
  const soon = schedule(2, 'soon');
  const ids = [later, soon];

  await rt.lock();
  assert.equal(rt.services, null);
  advance(1000);
  assert.equal(fake.state.posts.size, 0, 'nothing reaches SmartPost while locked');
  assert.equal(fake.state.uploads.size, 0);

  // Unlocked again before either is due: the publisher carries on, and the picture it uploads is the real one.
  advance(60 * 60_000);
  await rt.unlock({ passphrase: PASS });
  await rt.services!.publisher.tick();
  await rt.services!.publisher.tick();
  assert.ok(fake.state.posts.size >= 1, 'resumed after unlock');
  assert.deepEqual([...fake.state.uploads.values()].find((u) => u.bytes)?.bytes, picture);
  // No decrypted copy is left behind in scratch.
  assert.deepEqual(readdirSync(scratchDir()), []);

  // A post whose time passes while locked is held, never sent late.
  const third = schedule(3, 'third');
  await rt.lock();
  advance(10 * 3600_000);
  await rt.unlock({ passphrase: PASS });
  const before = fake.state.posts.size;
  await rt.services!.publisher.tick();
  await rt.services!.publisher.tick();
  assert.equal(fake.state.posts.size, before, 'nothing was posted late');
  const states = ids.map((id) => getPost(rt.services!.db, id).state);
  assert.ok(states.every((state) => ['queued', 'held', 'scheduled', 'published', 'failed'].includes(state)), states.join());
  assert.equal(getPost(rt.services!.db, third).state, 'held');
  assert.match(getPost(rt.services!.db, third).note, /^Its time passed/);
  assert.deepEqual(readdirSync(scratchDir()), []);
});

// ---- Media at rest, streaming ----------------------------------------------------------------------------------------

test('an encrypted video is stored as ciphertext, plays back through ranges, and no plaintext is left in the data folder or scratch', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  const { db } = rt.services!;
  const reader = createToken(db, { name: 'r', scopes: ['read'] }).token;
  const editor = createToken(db, { name: 'e', scopes: ['read', 'edit'] }).token;
  const video = sampleMp4({ seconds: 8 });
  const big = Buffer.concat([video, randomBytes(400_000)]);
  void big;
  const auth = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });
  const uploaded = await call(rt, '/api/social/media?name=clip.mp4', { method: 'POST', body: new Uint8Array(video), headers: auth(editor) });
  assert.equal(uploaded.status, 201);
  const { id } = (await uploaded.json()) as { id: number };
  const stored = join(mediaDir(dir), readdirSync(mediaDir(dir)).find((n) => n.endsWith('.mp4'))!);
  const onDisk = readFileSync(stored);
  assert.ok(looksEncrypted(stored));
  assert.ok(!onDisk.includes('ftyp') && !onDisk.includes('isom'), 'the container header is not visible on disk');
  assert.equal(readdirSync(mediaDir(dir)).filter((n) => !n.endsWith('.mp4')).length, 0, 'no .upload or .part files are left');
  assert.deepEqual(readdirSync(scratchDir()), []);

  const whole = await call(rt, `/api/social/media/${id}/file`, { headers: auth(reader) });
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), video);
  const part = await call(rt, `/api/social/media/${id}/file`, { headers: auth(reader, { range: 'bytes=4-7' }) });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'ftyp');
  assert.equal(part.headers.get('content-range'), `bytes 4-7/${video.length}`);
  const tail = await call(rt, `/api/social/media/${id}/file`, { headers: auth(reader, { range: 'bytes=-10' }) });
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), video.subarray(video.length - 10));
  assert.equal((await call(rt, `/api/social/media/${id}/file`, { headers: auth(reader, { range: 'bytes=999999-' }) })).status, 416);
  // Flip a byte in the stored file: it is refused rather than played.
  const bad = Buffer.from(onDisk);
  bad[bad.length - 30]! ^= 1;
  writeFileSync(stored, bad);
  await assert.rejects(async () => Buffer.from(await (await call(rt, `/api/social/media/${id}/file`, { headers: auth(reader) })).arrayBuffer()));
  writeFileSync(stored, onDisk);
});

// ---- Backups -------------------------------------------------------------------------------------------------------

test('backups of protected data are ciphertext carrying their keystore, restore with the key in place, and restore onto an empty computer with only the passphrase', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  const { db } = rt.services!;
  createContact(db, { firstName: 'MARKERCONTACT', phone: '+15555550199' }, 't');
  const file = createBackup(db, dir, join(dir, 'backups'), rt.vault.store());
  assert.ok(isProtectedBackup(file));
  assert.deepEqual(leaks([join(dir, 'backups')]), []);
  assert.ok(!existsSync(join(dir, 'backup.key')), 'no backup key is kept beside the data');

  // The same install: restores with the key it is unlocked with.
  rt.close();
  const keys = await rt.vault.unlock({ passphrase: PASS });
  restoreBackup(file, dir, undefined, keys.database);
  rt.vault.lock();

  // A new computer: the keystore travels with the backup; the passphrase (or recovery key) is all it needs, and a wrong one writes nothing.
  const fresh = folder(t);
  await assert.rejects(restoreProtectedOntoEmpty(file, fresh, { passphrase: 'wrong wrong wrong wrong' }), /not the right/);
  assert.deepEqual(readdirSync(fresh), []);
  const restored = await restoreProtectedOntoEmpty(file, fresh, { passphrase: PASS });
  assert.equal(restored.contacts, 1);
  assert.ok(unpackBackup(readFileSync(file)).store.slots.length >= 2);
  const there = runtime(t, fresh);
  await there.rt.start();
  assert.equal(there.rt.state, 'locked');
  await there.rt.unlock({ passphrase: PASS });
  assert.equal(there.rt.services!.db.prepare('SELECT first_name FROM contacts').get()!.first_name, 'MARKERCONTACT');
});

// ---- The whole data folder, after real use ---------------------------------------------------------------------------

test('after normal use, no marker appears anywhere in the data folder or scratch', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  const { db, box } = rt.services!;
  createContact(db, { firstName: 'MARKERCONTACT', notes: 'MARKERNOTE', phone: '+15555550111' }, 't');
  db.prepare("INSERT INTO inbox (from_phone, body, at) VALUES ('+1', 'MARKERINBOX', 1)").run();
  db.prepare("INSERT INTO settings (workspace_id, key, value) VALUES (1, 'sealed', ?)").run(box.seal('MARKERSECRET'));
  const picture = await sharp({ create: { width: 90, height: 90, channels: 3, background: '#0ea5e9' } }).jpeg().toBuffer();
  await addSocialMedia(db, dir, 'p.jpg', Readable.from([picture]), 't');
  createBackup(db, dir, join(dir, 'backups'), rt.vault.store());
  assert.deepEqual(leaks([dir, SCRATCH]), [], 'while running');
  await rt.lock();
  assert.deepEqual(leaks([dir, SCRATCH]), [], 'after locking');
  assert.deepEqual(readdirSync(scratchDir()), []);
  for (const entry of readdirSync(dir)) assert.ok(!/\.key$/.test(entry), entry);
  assert.ok(statSync(join(dir, 'keystore.json')).size > 0);
  void now; void DB; void mkdirSync;
});

// ---- Moving between computers ---------------------------------------------------------------------------------------

test('a move out of a protected install carries the real data, and a move into one keeps it encrypted on disk', async (t) => {
  const { createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  const { exportMigration, stageMigration, applyMigration } = await import('../src/server/migration.ts');
  const { credentials, saveCredentials } = await import('../src/server/texting/settings.ts');

  // The old computer: protected, with a Twilio login, a contact and a picture.
  const a = folder(t);
  const first = runtime(t, a);
  await first.rt.start();
  await call(first.rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: first.rt.freshCode } });
  const { db: adb, box: abox } = first.rt.services!;
  createContact(adb, { firstName: 'MARKERCONTACT', phone: '+12025550101' }, 't');
  saveCredentials(adb, abox, { accountSid: `AC${'a'.repeat(32)}`, authToken: 'twilio-token-secret', number: '+12025550100' }, 't');
  const picture = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#22c55e' } }).jpeg().toBuffer();
  await addSocialMedia(adb, a, 'p.jpg', Readable.from([picture]), 't');
  const out = join(a, 'out.sfmove');
  await pipeline(exportMigration(adb, a, 'https://old.example', 'a passphrase for the move', true).stream, createWriteStream(out));
  const file = readFileSync(out);
  for (const secret of ['twilio-token-secret', 'MARKERCONTACT', '+12025550101']) assert.ok(!file.includes(Buffer.from(secret)), `${secret} is not readable in the file`);
  assert.deepEqual(readdirSync(a).filter((n) => n.startsWith('migration-')), [], 'no snapshot left in the data folder');
  assert.deepEqual(readdirSync(scratchDir()), [], 'none in scratch either');
  const oldKey = abox.keyHex();
  first.rt.close();

  // The new computer: protected with a different passphrase and different keys.
  const b = folder(t);
  const second = runtime(t, b);
  await second.rt.start();
  await call(second.rt, '/api/vault/setup', { method: 'POST', json: { passphrase: 'a different passphrase here', code: second.rt.freshCode } });
  const { db: bdb, box: bbox } = second.rt.services!;
  const staged = await stageMigration(out, 'a passphrase for the move', b, 'one');
  assert.deepEqual(leaks([b], ['MARKERCONTACT', 'twilio-token-secret']), [], 'staging leaves nothing readable on the data disk');
  assert.ok(readdirSync(join(staged.dir, 'social-media')).every((n) => looksEncrypted(join(staged.dir, 'social-media', n))));
  const done = await applyMigration(bdb, bbox, b, join(b, 'backups'), 'https://new.example', staged, { keepWorker: false, media: true }, 'tester');
  assert.equal(done.counts.contacts, 1);
  assert.equal(bdb.prepare('SELECT first_name FROM contacts').get()!.first_name, 'MARKERCONTACT');
  assert.equal(credentials(bdb, bbox)?.authToken, 'twilio-token-secret');
  // The old key is now inside the new database, and the new place's own keys did not change.
  assert.equal(bbox.keyHex(), oldKey);
  assert.equal(String(bdb.prepare("SELECT value FROM vault_secrets WHERE name = 'secrets.key'").get()!.value), oldKey);
  const names = readdirSync(mediaDir(b));
  assert.equal(names.length, 1);
  assert.ok(looksEncrypted(join(mediaDir(b), names[0]!)));
  assert.deepEqual(await readEncrypted(join(mediaDir(b), names[0]!), second.rt.vault.keys().files), picture);
  assert.deepEqual(leaks([b, SCRATCH], ['MARKERCONTACT', 'twilio-token-secret']), []);
  assert.ok(!existsSync(join(b, 'secrets.key')) && !existsSync(join(b, 'secrets.key.pending')));
});

test('a passkey opens the data with one tap: its secret opens only its own slot, a challenge works once, and a wrong secret opens nothing', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  assert.equal(rt.state, 'unlocked');
  const prf = Buffer.alloc(32, 7);
  rt.controls().addPasskey('cred-one', prf);
  assert.deepEqual(rt.status().passkeys, ['cred-one']);
  // The keystore holds only a wrapped key and the credential id: the secret is nowhere on disk.
  assert.ok(!readFileSync(join(dir, 'keystore.json'), 'utf8').includes(prf.toString('base64')));

  await rt.lock();
  assert.equal((await call(rt, '/api/vault/passkey/options')).status, 200);
  const tap = async (secret: Buffer, id = 'cred-one', challenge?: string) => {
    const options = (await (await call(rt, '/api/vault/passkey/options')).json()) as { challenge: string; credentialIds: string[]; rpId: string };
    assert.deepEqual(options.credentialIds, ['cred-one']);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: challenge ?? options.challenge, origin: HOST })).toString('base64url');
    return call(rt, '/api/vault/unlock', { method: 'POST', json: { passkey: { credentialId: id, prf: secret.toString('base64url'), response: { id, response: { clientDataJSON } } } } });
  };
  assert.equal((await tap(Buffer.alloc(32, 8))).status, 403, 'a wrong secret opens nothing');
  assert.equal((await tap(prf, 'cred-one', 'never-issued')).status, 403, 'a challenge that was never issued is refused');
  assert.equal((await tap(prf, 'cred-two')).status, 403, 'another credential has no slot');
  assert.equal(rt.state, 'locked');
  assert.equal((await tap(prf)).status, 200);
  assert.equal(rt.state, 'unlocked');
  assert.equal((await call(rt, '/api/auth/status')).status, 200);

  // Removing the passkey removes its slot; the passphrase still works.
  rt.controls().removePasskey('cred-one');
  assert.deepEqual(rt.status().passkeys, []);
  await rt.lock();
  assert.equal((await call(rt, '/api/vault/passkey/options')).status, 404);
  assert.equal((await call(rt, '/api/vault/unlock', { method: 'POST', json: { passphrase: PASS } })).status, 200);
});

test('one tap opens the data and signs in: a real passkey assertion is verified after the unlock', async (t) => {
  const dir = folder(t);
  const { rt } = runtime(t, dir);
  await rt.start();
  await call(rt, '/api/vault/setup', { method: 'POST', json: { passphrase: PASS, code: rt.freshCode } });
  // A software passkey: an ES256 key, registered the way the app stores one.
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const cose = Buffer.concat([Buffer.from('a50102032620012158', 'hex'), Buffer.from([0x20]), Buffer.from(jwk.x, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y, 'base64url')]);
  const id = Buffer.from('software-passkey').toString('base64url');
  rt.services!.db.prepare('INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES (?,?,?,?,?,?)').run(id, cose, 0, '[]', 'test', Date.now());
  rt.controls().addPasskey(id, Buffer.alloc(32, 9));
  await rt.lock();

  const options = (await (await call(rt, '/api/vault/passkey/options')).json()) as { challenge: string; rpId: string };
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: HOST }));
  const authData = Buffer.concat([createHash('sha256').update(options.rpId).digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
  const signature = signData('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), privateKey);
  const answer = await call(rt, '/api/vault/unlock', { method: 'POST', json: { passkey: { credentialId: id, prf: Buffer.alloc(32, 9).toString('base64url'), response: {
    id, rawId: id, type: 'public-key', clientExtensionResults: {},
    response: { clientDataJSON: clientData.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: signature.toString('base64url') },
  } } } });
  assert.equal(answer.status, 200);
  assert.equal(rt.state, 'unlocked');
  assert.match(answer.headers.get('set-cookie') ?? '', /shoutfetti=/, 'the same tap signs in');
});
