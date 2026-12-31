import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { optOut } from './contacts.ts';
import { actsByItself, DB, DB_FILE, MIGRATIONS_COUNT, openDb, transaction } from './db.ts';
import { type Keystore, openKeystore, type Secret, subkey, writeKeystore } from './vault/keystore.ts';
import { UserError } from './normalize.ts';
import { switchSocialOff } from './social/settings.ts';
import { switchEmailOff } from './email/status.ts';
import { switchOff } from './texting/status.ts';
import { msg } from '../shared/i18n/core.ts';

const MAGIC = Buffer.from('SFBK1');
/**
 * Backups of a protected install: the encrypted database exactly as it is on disk, with the keystore that opens it. They need the
 * passphrase (or the recovery key) and nothing else, so there is no backup key to keep, and nothing in one can be read without it.
 */
const MAGIC2 = Buffer.from('SFBK2');
const KEEP = 30;
const SUFFIX = '.sfbackup';

export const keyPath = (dataDir: string) => join(dataDir, 'backup.key');

export function backupKey(dataDir: string): Buffer {
  const path = keyPath(dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; // another process made it first: use that one
  }
  return readKey(path);
}

function readKey(path: string): Buffer {
  const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
  if (key.length !== 32) throw new UserError(msg('The backup key file is damaged.'));
  return key;
}

export function listBackups(backupDir: string): Array<{ name: string; size: number; at: string }> {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((n) => n.startsWith('shoutfetti-') && n.endsWith(SUFFIX))
    .sort()
    .reverse()
    .map((name) => {
      const info = statSync(join(backupDir, name));
      return { name, size: info.size, at: info.mtime.toISOString() };
    });
}

export function packBackup(database: Buffer, store: Keystore): Buffer {
  const keystore = Buffer.from(JSON.stringify(store));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(keystore.length);
  return Buffer.concat([MAGIC2, length, keystore, database]);
}

export function unpackBackup(data: Buffer): { store: Keystore; database: Buffer } {
  if (!data.subarray(0, 5).equals(MAGIC2)) throw new UserError(msg('That is not a Shoutfetti backup.'));
  const length = data.readUInt32BE(5);
  return { store: JSON.parse(data.subarray(9, 9 + length).toString('utf8')) as Keystore, database: data.subarray(9 + length) };
}

export const isProtectedBackup = (file: string) => readFileSync(file).subarray(0, 5).equals(MAGIC2);

export function writeBackupFile(path: string, bytes: Buffer): void {
  writeFileSync(`${path}.part`, bytes, { mode: 0o600 });
  renameSync(`${path}.part`, path);
}

const backupName = () => `shoutfetti-${new Date().toISOString().replace(/[:.]/g, '-')}${SUFFIX}`;

export function createBackup(db: DB, dataDir: string, backupDir: string, store: Keystore | null = null): string {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  if (store) {
    // VACUUM INTO keeps the database's own encryption, so this snapshot is ciphertext on disk like the database it came from.
    const snapshot = join(dataDir, `snapshot-${randomBytes(6).toString('hex')}.db`);
    try {
      db.prepare('VACUUM INTO ?').run(snapshot);
      const path = join(backupDir, backupName());
      writeBackupFile(path, packBackup(readFileSync(snapshot), store));
      for (const old of listBackups(backupDir).slice(KEEP)) rmSync(join(backupDir, old.name), { force: true });
      return path;
    } finally {
      rmSync(snapshot, { force: true });
    }
  }
  const key = backupKey(dataDir);
  // The unencrypted snapshot stays in the private data folder, never in the backup folder.
  const snapshot = join(dataDir, `snapshot-${randomBytes(6).toString('hex')}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(snapshot);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(readFileSync(snapshot)), cipher.final()]);
    const path = join(backupDir, backupName());
    writeFileSync(`${path}.part`, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), encrypted]), { mode: 0o600 });
    renameSync(`${path}.part`, path);
    for (const old of listBackups(backupDir).slice(KEEP)) rmSync(join(backupDir, old.name), { force: true });
    return path;
  } finally {
    rmSync(snapshot, { force: true });
  }
}

/** Takes a backup if the newest is more than a day old. Safe to call often. */
export function backupIfDue(db: DB, dataDir: string, backupDir: string, store: Keystore | null = null): string | null {
  const newest = listBackups(backupDir)[0];
  if (newest && Date.now() - Date.parse(newest.at) < 24 * 3600 * 1000) return null;
  return createBackup(db, dataDir, backupDir, store);
}

export function decryptBackup(file: string, keyFile: string): Buffer {
  const data = readFileSync(file);
  if (!data.subarray(0, 5).equals(MAGIC)) throw new UserError(msg('That is not a Shoutfetti backup.'));
  const decipher = createDecipheriv('aes-256-gcm', readKey(keyFile), data.subarray(5, 17));
  decipher.setAuthTag(data.subarray(17, 33));
  try {
    return Buffer.concat([decipher.update(data.subarray(33)), decipher.final()]);
  } catch {
    throw new UserError(msg('The backup could not be opened: wrong key, or the file is damaged.'));
  }
}

/** Checks a backup opens and is sound, without changing anything. */
export function verifyBackup(file: string, keyFile: string, workDir: string, databaseKey: Buffer | null = null): { contacts: number } {
  const path = join(workDir, `verify-${randomBytes(6).toString('hex')}.db`);
  const protectedOne = isProtectedBackup(file);
  if (protectedOne && !databaseKey) throw new UserError(msg('This backup is encrypted. Unlock Shoutfetti, or use the passphrase or recovery key, to open it.'));
  writeFileSync(path, protectedOne ? unpackBackup(readFileSync(file)).database : decryptBackup(file, keyFile), { mode: 0o600 });
  try {
    const db = new DB(path, protectedOne ? databaseKey : null, true);
    try {
      db.check();
    } catch {
      db.close();
      throw new UserError(msg('The backup could not be opened: wrong key, or the file is damaged.'));
    }
    try {
      if (db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') {
        throw new UserError(msg('The backup is damaged.'));
      }
      if (actsByItself(db)) throw new UserError(msg('The backup is damaged.'));
      return { contacts: Number(db.prepare(`SELECT count(*) AS n FROM contacts WHERE workspace_id = ${db.workspace}`).get()!.n) };
    } finally {
      db.close();
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
  }
}


export type Carried = ReturnType<typeof readCarriedFrom>;

/**
 * Makes a database that came from somewhere else safe to run: nothing waiting is sent again, every way of sending is off, old sign-ins
 * and tokens are gone, and the opt-outs this one already had are kept. `carrySignIn` keeps this one's passkeys and codes too (a restore
 * onto the same computer); a move copies rows into a running database and never touches those tables, so it passes false.
 * Returns how many opt-outs were carried forward.
 */
export function prepareRestored(restored: DB, current: Carried | 'unreadable' | null, carrySignIn: boolean): number {
  let keptOptOuts = 0;
  transaction(restored, () => {
    restored.exec('DELETE FROM sessions; DELETE FROM api_tokens; DELETE FROM plans; DELETE FROM challenges;');
    // An old backup still lists texts as waiting that have since gone out. None of them may be sent again.
    switchOff(restored, msg('Restored from a backup'));
    restored.exec(`UPDATE runs SET state = 'cancelled', note = 'Cancelled by a restore.' WHERE kind = 'live' AND state != 'done';
      UPDATE outbox SET status = 'cancelled', reason = 'Restored from a backup' WHERE status IN ('queued','sending','unknown');
      DELETE FROM signups; DELETE FROM public_media;`);
    switchEmailOff(restored, msg('Restored from a backup'));
    restored.exec(`UPDATE runs SET state = 'cancelled', note = 'Cancelled by a restore.' WHERE kind = 'email' AND state != 'done';
      UPDATE email_outbox SET status = 'cancelled', reason = 'Restored from a backup' WHERE status IN ('queued','sending','unknown');
      DELETE FROM email_signups;`);
    // A post that was waiting then may be in SmartPost by now. None of them may be sent again.
    switchSocialOff(restored);
    restored.prepare(`UPDATE social_posts SET state = 'cancelled', note = ? WHERE workspace_id = ${restored.workspace} AND state IN ('queued','uploading','sending','unknown','held')`)
      .run(msg('Restored from a backup. Check SmartPost before scheduling this again.'));
    if (!current || current === 'unreadable') return;
    for (const b of current.email_bounces!) {
      restored.prepare('INSERT OR IGNORE INTO email_bounces (address, detail, at) VALUES (?,?,?)').run(b.address!, b.detail!, b.at!);
    }
    const add = restored.prepare('INSERT OR IGNORE INTO suppressions (workspace_id, channel, address, at) VALUES (?,?,?,?)');
    for (const s of current.suppressions!) {
      add.run(s.workspace_id!, s.channel!, s.address!, s.at!);
      const column = s.channel === 'sms' ? 'phone' : 'email';
      const status = s.channel === 'sms' ? 'sms_status' : 'email_status';
      for (const c of restored.prepare(`SELECT id FROM contacts WHERE workspace_id = ${restored.workspace} AND ${column} = ? AND ${status} != 'opted_out'`).all(s.address!)) {
        optOut(restored, Number(c.id), s.channel as 'sms' | 'email', msg('kept during restore'), 'restore');
        keptOptOuts++;
      }
    }
    // Sign-in stays as it is now, so a removed passkey or used code does not return.
    if (!carrySignIn) return;
    for (const table of ['passkeys', 'one_time_codes'] as const) {
      restored.exec(`DELETE FROM ${table}`);
      for (const row of current[table]!) {
        const columns = Object.keys(row);
        restored.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
          .run(...Object.values(row));
      }
    }
  });
  return keptOptOuts;
}

/**
 * Replaces the database with a backup. The server must be stopped. Opt-outs made after the
 * backup are carried forward, and old sign-ins and tokens are not brought back to life.
 */
export function restoreBackup(file: string, dataDir: string, keyFile = keyPath(dataDir), databaseKey: Buffer | null = null) {
  verifyBackup(file, keyFile, dataDir, databaseKey);
  const protectedOne = isProtectedBackup(file);
  const staging = join(dataDir, 'restoring');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });
  const stagedPath = join(staging, DB_FILE);
  writeFileSync(stagedPath, protectedOne ? unpackBackup(readFileSync(file)).database : decryptBackup(file, keyFile), { mode: 0o600 });
  const restored = openDb(staging, MIGRATIONS_COUNT, protectedOne ? databaseKey : null);
  const livePath = join(dataDir, DB_FILE);
  // A damaged current database must not stop a restore, but the person has to be told.
  const current = existsSync(livePath) ? readCarried(dataDir, databaseKey) : null;
  const keptOptOuts = prepareRestored(restored, current, true);
  restored.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  restored.close();
  let previous: string | null = null;
  if (existsSync(livePath)) {
    previous = join(dataDir, `before-restore-${Date.now()}.db`);
    renameSync(livePath, previous);
  }
  for (const suffix of ['-wal', '-shm']) rmSync(livePath + suffix, { force: true });
  renameSync(stagedPath, livePath);
  chmodSync(livePath, 0o600);
  rmSync(staging, { recursive: true, force: true });
  // On a new computer, keep using the key the person already saved.
  if (!protectedOne && !existsSync(keyPath(dataDir))) writeFileSync(keyPath(dataDir), readFileSync(keyFile), { mode: 0o600 });
  return { keptOptOuts, previous, currentUnreadable: current === 'unreadable' };
}

/** What a running or freshly opened database has that a replacement must not lose. */
export function readCarriedFrom(db: DB) {
  const all = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();
  return { suppressions: all('suppressions'), email_bounces: all('email_bounces'), passkeys: all('passkeys'), one_time_codes: all('one_time_codes') };
}

function readCarried(dataDir: string, databaseKey: Buffer | null) {
  try {
    const db = openDb(dataDir, MIGRATIONS_COUNT, databaseKey);
    try {
      const carried = readCarriedFrom(db);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return carried;
    } finally {
      db.close();
    }
  } catch {
    return 'unreadable' as const;
  }
}

/**
 * Brings an encrypted backup onto a computer with no data: the backup carries the keystore that opens it, so the passphrase (or the
 * recovery key) is all that is needed. Nothing is written until the secret has opened the backup's own database.
 */
export async function restoreProtectedOntoEmpty(file: string, dataDir: string, secret: Secret): Promise<{ contacts: number }> {
  const { store, database } = unpackBackup(readFileSync(file));
  let dek: Buffer;
  try {
    dek = await openKeystore(store, secret);
  } catch {
    throw new UserError(msg('That is not the right passphrase, recovery key or key file.'), 403);
  }
  const key = subkey(dek, 'database');
  const probe = join(dataDir, `verify-${randomBytes(6).toString('hex')}.db`);
  writeFileSync(probe, database, { mode: 0o600 });
  try {
    const db = new DB(probe, key, true);
    try {
      db.check();
      if (actsByItself(db)) throw new Error('This backup holds something Shoutfetti did not make.');
      const contacts = Number(db.prepare(`SELECT count(*) AS n FROM contacts WHERE workspace_id = ${db.workspace}`).get()!.n);
      db.close();
      writeKeystore(dataDir, store);
      renameSync(probe, join(dataDir, DB_FILE));
      return { contacts };
    } catch {
      db.close();
      throw new UserError(msg('The backup could not be opened: wrong key, or the file is damaged.'));
    }
  } finally {
    rmSync(probe, { force: true });
    for (const suffix of ['-wal', '-shm']) rmSync(probe + suffix, { force: true });
    dek.fill(0);
  }
}
