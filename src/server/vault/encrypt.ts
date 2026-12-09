// Moving an install's data into the vault, in place, without ever being in a state that cannot be finished or undone.
//
//   build   an encrypted copy of the database is made next to the old one, and every row is read back and compared
//   media   each social media file is encrypted next to the original, read back and compared, then the original is overwritten
//   swap    the old database is overwritten, the encrypted one takes its name, the new keystore goes live, old key files are
//           overwritten, older backups are re-made as encrypted ones
//
// A journal records the phase. If the process dies, the next start finds the journal and asks for the passphrase to carry on; the
// steps are written to be repeated safely. The old plaintext is only removed after what replaces it has been read back and matched.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { msg } from '../../shared/i18n/core.ts';
import { decryptBackup, listBackups, packBackup, writeBackupFile } from '../backup.ts';
import { DB, DB_FILE, MIGRATIONS_COUNT, openDb, type Row } from '../db.ts';
import { UserError } from '../normalize.ts';
import { PENDING_KEYSTORE, JOURNAL_FILE, type Vault } from './vault.ts';
import { EncryptedFile, encryptFileTo, looksEncrypted } from './files.ts';
import { KEYSTORE_FILE, writeKeystore, type Keystore } from './keystore.ts';
import { scratchDir, wipeFile } from './storage.ts';

export interface Progress { phase: 'build' | 'media' | 'swap' | 'done'; done: number; total: number }
type Journal = { phase: 'build' | 'media' | 'swap'; startedAt: string };

/** Lets a test stop the move at an exact point, as a power cut would. */
export const hooks: { afterWipe?: () => void } = {};

const ENC_DB = `${DB_FILE}.enc`;
const MEDIA = 'social-media';
const WEIGHT = 1 << 20;

// ---- Copying and comparing databases ---------------------------------------------------------------

const tablesOf = (db: DB) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => String(r.name));
const columnsOf = (db: DB, schema: string, table: string) => db.prepare(`PRAGMA ${schema}.table_info("${table}")`).all().map((r) => String(r.name));

/** Replaces what is in `to` with everything in the database at `fromPath` (plain), table by table. */
export function copyAll(to: DB, fromPath: string, skip: string[] = []): void {
  to.exec(`ATTACH DATABASE '${fromPath.replace(/'/g, "''")}' AS old KEY ''`);
  try {
    to.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    const old = new Set(to.prepare("SELECT name FROM old.sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
    for (const table of tablesOf(to)) {
      if (skip.includes(table)) continue;
      to.exec(`DELETE FROM main."${table}"`);
      if (!old.has(table)) continue;
      const have = new Set(columnsOf(to, 'old', table));
      const columns = columnsOf(to, 'main', table).filter((c) => have.has(c)).map((c) => `"${c}"`).join(', ');
      to.exec(`INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM old."${table}"`);
    }
    if (old.has('sqlite_sequence')) to.exec('DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM old.sqlite_sequence');
    to.exec('COMMIT');
  } catch (error) {
    try { to.exec('ROLLBACK'); } catch { /* nothing open */ }
    throw error;
  } finally {
    to.exec('PRAGMA foreign_keys = ON');
    try { to.exec('DETACH DATABASE old'); } catch { /* not attached */ }
  }
}

/** Copies everything in `from` (the protected database) into the plain database at `toPath`, which already has the tables. */
export function copyOut(from: DB, toPath: string, skip: string[] = []): void {
  from.exec(`ATTACH DATABASE '${toPath.replace(/'/g, "''")}' AS snap KEY ''`);
  try {
    from.exec('PRAGMA foreign_keys = OFF; BEGIN');
    for (const table of tablesOf(from)) {
      if (skip.includes(table)) continue;
      from.exec(`DELETE FROM snap."${table}"`);
      const have = new Set(columnsOf(from, 'snap', table));
      const columns = columnsOf(from, 'main', table).filter((c) => have.has(c)).map((c) => `"${c}"`).join(', ');
      if (columns) from.exec(`INSERT INTO snap."${table}" (${columns}) SELECT ${columns} FROM main."${table}"`);
    }
    if (from.prepare("SELECT 1 FROM main.sqlite_master WHERE name = 'sqlite_sequence'").get()) {
      from.exec('DELETE FROM snap.sqlite_sequence; INSERT INTO snap.sqlite_sequence SELECT * FROM main.sqlite_sequence');
    }
    from.exec('COMMIT');
  } catch (error) {
    try { from.exec('ROLLBACK'); } catch { /* nothing open */ }
    throw error;
  } finally {
    try { from.exec('DETACH DATABASE snap'); } catch { /* not attached */ }
    from.exec('PRAGMA foreign_keys = ON');
  }
}

const cell = (v: unknown) => (v instanceof Uint8Array ? `b:${Buffer.from(v).toString('base64')}` : `${typeof v}:${String(v)}`);

/** A fingerprint of a table's rows, read in batches so a table full of photos never has to fit in memory. */
function digest(db: DB, table: string): { rows: number; hash: string } {
  const hash = createHash('sha256');
  let rows = 0;
  const batches = (sql: string, next: (row: Row) => unknown[]) => {
    let after: unknown[] = [];
    for (;;) {
      const batch = db.prepare(sql).all(...after);
      if (!batch.length) return;
      for (const row of batch) {
        hash.update(Object.values(row).map(cell).join('\u0001')).update('\n');
        rows++;
      }
      after = next(batch.at(-1)!);
    }
  };
  try {
    // rowid is hidden from `SELECT *`, so it is read alongside and then ignored.
    let last = -1;
    for (;;) {
      const batch = db.prepare(`SELECT rowid AS _r, * FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT 100`).all(last);
      if (!batch.length) break;
      for (const { _r, ...row } of batch) {
        hash.update(Object.values(row).map(cell).join('\u0001')).update('\n');
        rows++;
        last = Number(_r);
      }
    }
  } catch {
    // A table without a rowid: read whole.
    hash.update(`${table}:whole`);
    rows = 0;
    batches(`SELECT * FROM "${table}" LIMIT 1000000`, () => []);
  }
  return { rows, hash: hash.digest('hex') };
}

/** Throws if the two databases do not hold the same rows. Both are read in full. */
export function sameData(a: DB, b: DB): void {
  const names = tablesOf(a).filter((t) => t !== 'vault_secrets');
  for (const table of names) {
    const x = digest(a, table);
    const y = digest(b, table);
    if (x.rows !== y.rows || x.hash !== y.hash) throw new Error(`The encrypted copy of "${table}" does not match the original.`);
  }
  if (b.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') throw new Error('The encrypted database failed its own check.');
}

// ---- The journal ---------------------------------------------------------------------------------

const journalPath = (dir: string) => join(dir, JOURNAL_FILE);
function setJournal(dir: string, journal: Journal): void {
  const part = `${journalPath(dir)}.part`;
  writeFileSync(part, JSON.stringify(journal), { mode: 0o600 });
  renameSync(part, journalPath(dir));
}
const readJournal = (dir: string): Journal => JSON.parse(readFileSync(journalPath(dir), 'utf8')) as Journal;

// ---- Starting ------------------------------------------------------------------------------------

/**
 * Makes the keystore and writes it under a pending name, and the journal. After this the work can be repeated until it is finished.
 * Returns the recovery key, which is shown once.
 */
export async function begin(vault: Vault, passphrase: string): Promise<string> {
  const dir = vault.dataDir;
  if (existsSync(journalPath(dir)) || existsSync(join(dir, KEYSTORE_FILE))) throw new UserError(msg('This data is already protected, or is being protected now.'), 409);
  const { store, recoveryKey } = await vault.create(passphrase);
  writeKeystore(dir, store, PENDING_KEYSTORE);
  setJournal(dir, { phase: 'build', startedAt: new Date().toISOString() });
  return recoveryKey;
}

/** For a data folder with nothing in it: the database is made encrypted from the start, so no plain file ever exists. */
export async function createFresh(vault: Vault, passphrase: string): Promise<string> {
  const { store, recoveryKey } = await vault.create(passphrase);
  mkdirSync(vault.dataDir, { recursive: true, mode: 0o700 });
  const keys = vault.keys();
  const db = openDb(vault.dataDir, MIGRATIONS_COUNT, keys.database);
  db.prepare("INSERT OR IGNORE INTO vault_secrets (name, value) VALUES ('secrets.key', ?)").run(randomBytes(32).toString('hex'));
  db.close();
  writeKeystore(vault.dataDir, store);
  return recoveryKey;
}

/** Runs (or carries on) the move. `vault` must hold the DEK: from `begin`, or from unlocking the pending keystore. */
export async function run(vault: Vault, backupDir: string, report: (p: Progress) => void = () => undefined): Promise<void> {
  const dir = vault.dataDir;
  const keys = vault.keys();
  let journal = readJournal(dir);
  const plainPath = join(dir, DB_FILE);
  const encPath = join(dir, ENC_DB);

  if (journal.phase === 'build') {
    report({ phase: 'build', done: 0, total: 1 });
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(encPath + suffix, { force: true });
    // Opened as the plain database it is, which also brings an older one up to date.
    const plain = openDb(dir);
    plain.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const enc = openDb(dir, MIGRATIONS_COUNT, keys.database, ENC_DB);
    try {
      copyAll(enc, plainPath, ['vault_secrets']);
      // The files that sat beside the database become rows inside it.
      const put = enc.prepare('INSERT OR REPLACE INTO vault_secrets (name, value) VALUES (?, ?)');
      const secrets = join(dir, 'secrets.key');
      put.run('secrets.key', existsSync(secrets) ? readFileSync(secrets, 'utf8').trim() : randomBytes(32).toString('hex'));
      const edge = join(dir, 'edge.key');
      if (existsSync(edge)) put.run('edge.key', readFileSync(edge, 'utf8').trim());
      // Read back: every row of every table, in both, must be the same.
      sameData(plain, enc);
    } finally {
      plain.close();
      enc.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      enc.close();
    }
    setJournal(dir, (journal = { ...journal, phase: 'media' }));
  }

  if (journal.phase === 'media') {
    await encryptMedia(dir, keys.files, report);
    setJournal(dir, (journal = { ...journal, phase: 'swap' }));
  }

  report({ phase: 'swap', done: 0, total: 1 });
  // From here nothing is read from the old database again.
  if (existsSync(encPath)) {
    for (const suffix of ['', '-wal', '-shm', '-journal']) wipeFile(plainPath + suffix);
    hooks.afterWipe?.();
    renameSync(encPath, plainPath);
  }
  // Older backups were sealed with a key kept beside them, which is no protection. They are made again under the vault.
  const store: Keystore = JSON.parse(readFileSync(join(dir, existsSync(join(dir, PENDING_KEYSTORE)) ? PENDING_KEYSTORE : KEYSTORE_FILE), 'utf8')) as Keystore;
  const unconverted = convertOldBackups(dir, backupDir, keys.database, store);
  if (existsSync(join(dir, PENDING_KEYSTORE))) renameSync(join(dir, PENDING_KEYSTORE), join(dir, KEYSTORE_FILE));
  // backup.key stays only if an old backup could not be made again, because it is the only thing that opens that backup.
  for (const name of ['secrets.key', 'secrets.key.pending', 'edge.key', ...(unconverted ? [] : ['backup.key'])]) wipeFile(join(dir, name));
  for (const name of readdirSync(dir)) {
    if (/^(snapshot-|before-restore-|migration-)/.test(name) || name === 'restoring') {
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  }
  rmSync(journalPath(dir), { force: true });
  report({ phase: 'done', done: 1, total: 1 });
}

// ---- Media ---------------------------------------------------------------------------------------

async function sha(path: string, key?: Buffer): Promise<string> {
  const hash = createHash('sha256');
  if (key) {
    const file = new EncryptedFile(path, key);
    try {
      for await (const piece of file.range()) hash.update(piece);
    } finally {
      file.close();
    }
  } else {
    hash.update(readFileSync(path));
  }
  return hash.digest('hex');
}

async function encryptMedia(dir: string, key: Buffer, report: (p: Progress) => void): Promise<void> {
  const folder = join(dir, MEDIA);
  if (!existsSync(folder)) return;
  const names = readdirSync(folder);
  const total = names.reduce((n, name) => n + Math.ceil(statSync(join(folder, name)).size / WEIGHT), 0) || 1;
  let done = 0;
  for (const name of names) {
    const path = join(folder, name);
    if (name.endsWith('.part') || name.endsWith('.upload')) { wipeFile(path); continue; }
    if (name.endsWith('.enc-tmp')) {
      const original = path.slice(0, -'.enc-tmp'.length);
      // The original is already gone: this is the finished copy. Anything else is a half-done copy to be made again.
      if (!existsSync(original)) {
        await sha(path, key);
        renameSync(path, original);
      } else {
        wipeFile(path);
      }
      continue;
    }
    if (looksEncrypted(path)) { done += Math.ceil(statSync(path).size / WEIGHT); report({ phase: 'media', done, total }); continue; }
    const tmp = `${path}.enc-tmp`;
    const size = statSync(path).size;
    const before = await sha(path);
    await encryptFileTo(path, tmp, key);
    if ((await sha(tmp, key)) !== before) throw new Error(`The encrypted copy of ${name} does not match the original.`);
    wipeFile(path);
    renameSync(tmp, path);
    done += Math.ceil(size / WEIGHT);
    report({ phase: 'media', done, total });
  }
}

// ---- Older backups -------------------------------------------------------------------------------

/** Returns how many could not be converted. */
function convertOldBackups(dir: string, backupDir: string, databaseKey: Buffer, store: Keystore): number {
  if (!existsSync(backupDir) || !existsSync(join(dir, 'backup.key'))) return 0;
  let failed = 0;
  const work = join(scratchDir(), `convert-${randomBytes(4).toString('hex')}`);
  mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    for (const old of listBackups(backupDir)) {
      const path = join(backupDir, old.name);
      if (!readFileSync(path).subarray(0, 5).equals(Buffer.from('SFBK1'))) continue;
      try {
        const plainFile = join(work, 'old.db');
        writeFileSync(plainFile, decryptBackup(path, join(dir, 'backup.key')), { mode: 0o600 });
        const plain = new DB(plainFile);
        plain.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        plain.close();
        const fresh = openDb(work, MIGRATIONS_COUNT, databaseKey, 'new.db');
        copyAll(fresh, plainFile);
        fresh.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        fresh.close();
        writeBackupFile(path, packBackup(readFileSync(join(work, 'new.db')), store));
      } catch {
        failed++;
      } finally {
        for (const name of readdirSync(work)) wipeFile(join(work, name));
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return failed;
}
