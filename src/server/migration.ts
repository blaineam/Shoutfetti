// Moving Shoutfetti to another computer: one file that holds everything, and a way to put it into another instance.
//
// The file is encrypted with a passphrase the person chooses (scrypt, then AES-256-GCM in sealed pieces), because it holds the
// provider logins too. It is streamed both ways, so a big social library does not have to fit in memory. It contains:
//   manifest.json        what it is and what is in it, so the other side can say so before changing anything
//   shoutfetti.db        a consistent snapshot of the database (contacts, consent, messages, flyers, settings, history)
//   secrets.key          the key that opens the provider logins saved in the database
//   edge.key, edge.json  the Cloudflare Worker this one uses, if any (optional on the other side)
//   social-media/*       the social library's pictures and videos (optional)
//
// Putting it in never swaps files under a running server. The pieces are unpacked to a staging folder, made safe the same way a restored
// backup is (nothing that was waiting is sent again, everything is switched off), and then copied into the live database in one
// transaction. This instance's own sign-in (passkeys, sessions, tokens) is never touched, so the person who restores stays signed in.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import {
  chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { audit, type DB, openDb, MIGRATIONS_COUNT, transaction } from './db.ts';
import { copyOut } from './vault/encrypt.ts';
import { encryptor } from './vault/files.ts';
import { readKeystore } from './vault/keystore.ts';
import { encrypting, fileKey, openStored, scratchDir, wipeFile } from './vault/storage.ts';
import { createBackup, prepareRestored, readCarriedFrom } from './backup.ts';
import { readEdgeKey } from './config.ts';
import { mediaDir } from './social/media.ts';
import { UserError } from './normalize.ts';
import { SecretBox } from './secrets.ts';
import { msg } from '../shared/i18n/core.ts';

const MAGIC = Buffer.from('SFMV1');
const SALT_LENGTH = 16;
const PIECE = 1 << 20;
const TAG = 16;
const KDF = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const MIN_PASSPHRASE = 12;
export const STAGE_PREFIX = 'migration-';
/** A file this big is refused: nothing real is, and it keeps a mistake from filling the disk. */
export const MAX_BUNDLE_BYTES = 64 * 1024 ** 3;
const MAX_ENTRIES = 200_000;
const MAX_MANIFEST = 64 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
/** What a move never copies in: this instance's own way of signing in, and its own history of what was done. */
const KEEP = new Set(['passkeys', 'sessions', 'challenges', 'one_time_codes', 'api_tokens', 'audit', 'vault_secrets']);
/** What the Worker was told, remembered so it would not be told twice. Cleared, so the Worker this one uses is told again. */
const FORGET_TEXTING = ['cloudSetupHash', 'cloudSetupMode', 'cloudReady', 'cloudAvailable', 'cloudProblem', 'workerVersion'];
const FORGET_EMAIL = ['cloudSetupHash', 'cloudReady', 'cloudAvailable', 'cloudProblem'];

export interface Manifest {
  format: 1;
  createdAt: string;
  /** The database's schema version. A newer one cannot be read by an older Shoutfetti. */
  schema: number;
  /** The address the source ran at, so the other side can say if the iPhone shortcut needs a new code. */
  origin: string;
  includesMedia: boolean;
  mediaFiles: number;
  mediaBytes: number;
  worker: string | null;
  counts: Counts;
}

export interface Counts {
  contacts: number;
  campaigns: number;
  flyers: number;
  socialPosts: number;
  shortLinks: number;
  chatConversations: number;
}

export function countsOf(db: DB): Counts {
  const n = (sql: string) => Number(db.prepare(sql).get()!.n);
  const scoped = (table: string) => n(`SELECT count(*) AS n FROM ${table} WHERE workspace_id = ${db.workspace}`);
  return {
    contacts: scoped('contacts'), campaigns: scoped('campaigns'), flyers: scoped('flyers'),
    socialPosts: scoped('social_posts'), shortLinks: n('SELECT count(*) AS n FROM short_links'),
    chatConversations: n('SELECT count(*) AS n FROM chat_conversations'),
  };
}

export function checkPassphrase(passphrase: unknown): string {
  const text = typeof passphrase === 'string' ? passphrase : '';
  if ([...text].length < MIN_PASSPHRASE) throw new UserError(msg('Choose a passphrase of at least {count} characters.', { count: MIN_PASSPHRASE }));
  return text;
}

const keyFrom = (passphrase: string, salt: Buffer) => scryptSync(passphrase.normalize('NFKC'), salt, 32, KDF);
const nonce = (index: number) => {
  const out = Buffer.alloc(12);
  out.writeBigUInt64BE(BigInt(index), 4);
  return out;
};

// ---- What is on this computer --------------------------------------------------------------------

export interface Part {
  name: string;
  size: number;
  /** A file to read, or the bytes themselves. */
  from: string | Buffer;
  /** A social media file: read through the vault, so an encrypted one is sent as the picture or video it holds. */
  stored?: boolean;
}

function mediaFiles(dataDir: string): Array<{ name: string; size: number; path: string }> {
  const folder = mediaDir(dataDir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => SAFE_NAME.test(name) && !name.endsWith('.part'))
    .map((name) => ({ name, path: join(folder, name), size: openStored(join(folder, name)).size }));
}

/** The secrets that, on a protected install, live in the encrypted database instead of in files beside it. */
const secretOf = (db: DB, name: string): string | null => {
  try {
    return String(db.prepare('SELECT value FROM vault_secrets WHERE name = ?').get(name)?.value ?? '') || null;
  } catch {
    return null;
  }
};

/** What a move would carry, for the screen to show before anyone chooses. */
export function describeInstance(db: DB, dataDir: string) {
  const media = mediaFiles(dataDir);
  const database = statSync(join(dataDir, 'shoutfetti.db')).size;
  return { counts: countsOf(db), databaseBytes: database, mediaFiles: media.length, mediaBytes: media.reduce((sum, f) => sum + f.size, 0), worker: workerOf(dataDir, db) };
}

function workerOf(dataDir: string, db: DB): string | null {
  try {
    const url = (JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) as { edge?: { url?: string } }).edge?.url;
    return url && (encrypting() ? secretOf(db, 'edge.key') : readEdgeKey(dataDir)) ? url : null;
  } catch {
    return null;
  }
}

// ---- Making the file -----------------------------------------------------------------------------

export interface Export {
  stream: Readable;
  name: string;
  done: () => void;
}

/**
 * The file, as a stream. A snapshot of the database is made first, so what is in it is consistent however busy the app is, and the
 * unencrypted copy is removed as soon as the file has been read.
 */
export function exportMigration(db: DB, dataDir: string, origin: string, passphrase: string, includeMedia: boolean): Export {
  checkPassphrase(passphrase);
  // On a protected install the snapshot is made as a plain database in scratch (memory where there is a place for that), because the
  // other computer has its own keys. It is wiped as soon as the file has been read.
  const snapshot = encrypting() ? join(scratchDir(), `${STAGE_PREFIX}snapshot-${randomBytes(6).toString('hex')}.db`) : join(dataDir, `${STAGE_PREFIX}snapshot-${randomBytes(6).toString('hex')}.db`);
  if (encrypting()) {
    const fresh = openDb(scratchDir(), MIGRATIONS_COUNT, null, snapshot.split('/').pop());
    fresh.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    fresh.close();
    copyOut(db, snapshot, ['vault_secrets']);
  } else {
    db.prepare('VACUUM INTO ?').run(snapshot);
  }
  const cleanup = () => { for (const suffix of ['', '-wal', '-shm']) wipeFile(snapshot + suffix); };
  try {
    const media = includeMedia ? mediaFiles(dataDir) : [];
    const worker = workerOf(dataDir, db);
    const manifest: Manifest = {
      format: 1, createdAt: new Date().toISOString(), schema: MIGRATIONS_COUNT, origin, includesMedia: includeMedia,
      mediaFiles: media.length, mediaBytes: media.reduce((sum, f) => sum + f.size, 0), worker, counts: countsOf(db),
    };
    const parts: Part[] = [
      { name: 'manifest.json', size: 0, from: Buffer.from(JSON.stringify(manifest)) },
      { name: 'shoutfetti.db', size: statSync(snapshot).size, from: snapshot },
      { name: 'secrets.key', size: 0, from: encrypting() ? Buffer.from(`${secretOf(db, 'secrets.key')}\n`) : readFileSync(join(dataDir, 'secrets.key')) },
    ];
    if (worker) {
      parts.push({ name: 'edge.key', size: 0, from: Buffer.from(encrypting() ? secretOf(db, 'edge.key')! : readEdgeKey(dataDir)!) });
      parts.push({ name: 'edge.json', size: 0, from: Buffer.from(JSON.stringify({ url: worker })) });
    }
    for (const file of media) parts.push({ name: `social-media/${file.name}`, size: file.size, from: file.path, stored: true });
    for (const part of parts) if (typeof part.from !== 'string') part.size = part.from.length;

    const stream = sealParts(parts, passphrase);
    stream.once('close', cleanup);
    return { stream, name: `shoutfetti-move-${new Date().toISOString().slice(0, 10)}.sfmove`, done: cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** The parts as a sealed stream. Used by the export, and by tests that need a file the export would never make. */
export function sealParts(parts: Part[], passphrase: string): Readable {
  const salt = randomBytes(SALT_LENGTH);
  return Readable.from(sealedPieces(keyFrom(passphrase, salt), salt, plain(parts)));
}

/** The entries, one after the other: a name, a size, and the bytes. A name of length zero ends them. */
async function* plain(parts: Part[]): AsyncGenerator<Buffer> {
  for (const part of parts) {
    const name = Buffer.from(part.name);
    const head = Buffer.alloc(2 + name.length + 8);
    head.writeUInt16BE(name.length, 0);
    name.copy(head, 2);
    head.writeBigUInt64BE(BigInt(part.size), 2 + name.length);
    yield head;
    if (typeof part.from === 'string') yield* (part.stored ? openStored(part.from).stream() : createReadStream(part.from));
    else yield part.from;
  }
  yield Buffer.alloc(2);
}

/** Pieces of about a megabyte, each sealed on its own with its position and whether it is the last, so nothing can be cut, reordered or added. */
async function* sealedPieces(key: Buffer, salt: Buffer, source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  yield Buffer.concat([MAGIC, salt]);
  let index = 0;
  let pending: Buffer = Buffer.alloc(0);
  const seal = (data: Buffer, final: boolean) => {
    const cipher = createCipheriv('aes-256-gcm', key, nonce(index++));
    cipher.setAAD(Buffer.from([final ? 1 : 0]));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    const head = Buffer.alloc(5);
    head.writeUInt32BE(body.length, 0);
    head[4] = final ? 1 : 0;
    return Buffer.concat([head, cipher.getAuthTag(), body]);
  };
  for await (const chunk of source) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length > PIECE) {
      yield seal(pending.subarray(0, PIECE), false);
      pending = pending.subarray(PIECE);
    }
  }
  yield seal(pending, true);
}

// ---- Opening the file ----------------------------------------------------------------------------

/** The sealed pieces of a file, opened one at a time. A wrong passphrase, a damaged file or a cut one is said so. */
async function* opened(path: string, passphrase: string): AsyncGenerator<Buffer> {
  const wrong = () => new UserError(msg('That file could not be opened: wrong passphrase, or the file is damaged or incomplete.'));
  const input = createReadStream(path);
  let buffer: Buffer = Buffer.alloc(0);
  const iterator = input[Symbol.asyncIterator]();
  const take = async (count: number): Promise<Buffer | null> => {
    while (buffer.length < count) {
      const next = await iterator.next();
      if (next.done) return null;
      buffer = buffer.length ? Buffer.concat([buffer, next.value as Buffer]) : next.value as Buffer;
    }
    const out = buffer.subarray(0, count);
    buffer = buffer.subarray(count);
    return out;
  };
  try {
    const head = await take(MAGIC.length + SALT_LENGTH);
    if (!head || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new UserError(msg('That is not a Shoutfetti move file.'));
    const key = keyFrom(passphrase, head.subarray(MAGIC.length));
    let index = 0;
    for (;;) {
      const frame = await take(5 + TAG);
      if (!frame) throw wrong();
      const length = frame.readUInt32BE(0);
      const final = frame[4] === 1;
      if (length > PIECE + 1024) throw wrong();
      const tag = Buffer.from(frame.subarray(5));
      const body = length ? await take(length) : Buffer.alloc(0);
      if (!body) throw wrong();
      const decipher = createDecipheriv('aes-256-gcm', key, nonce(index++));
      decipher.setAAD(Buffer.from([final ? 1 : 0]));
      decipher.setAuthTag(tag);
      let plainPiece: Buffer;
      try {
        plainPiece = Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        throw wrong();
      }
      if (final) {
        // Nothing may follow the last piece. Checked before it is handed on, since the reader stops once it has its last entry.
        if (buffer.length || !(await iterator.next()).done) throw wrong();
        yield plainPiece;
        return;
      }
      yield plainPiece;
    }
  } finally {
    input.destroy();
  }
}

export interface Staged {
  dir: string;
  /** Where the plain pieces (database, keys) are. The same folder, except on a protected install, where they stay in scratch. */
  plain: string;
  manifest: Manifest;
  /** What is in the file's own database, counted after it was opened here. */
  counts: Counts;
  hasWorker: boolean;
}

/** Removes a staging folder, and the plain pieces kept in scratch on a protected install. */
export function discardStage(staged: Pick<Staged, 'dir' | 'plain'>): void {
  rmSync(staged.dir, { recursive: true, force: true });
  if (staged.plain !== staged.dir && existsSync(staged.plain)) {
    for (const name of readdirSync(staged.plain)) wipeFile(join(staged.plain, name));
    rmSync(staged.plain, { recursive: true, force: true });
  }
}

/** Unpacks the file into a staging folder, checking every name and size, and says what is in it. Changes nothing else. */
export async function stageMigration(file: string, passphrase: string, dataDir: string, id: string): Promise<Staged> {
  const dir = join(dataDir, `${STAGE_PREFIX}stage-${id}`);
  const plain = encrypting() ? join(scratchDir(), `${STAGE_PREFIX}stage-${id}`) : dir;
  rmSync(dir, { recursive: true, force: true });
  rmSync(plain, { recursive: true, force: true });
  mkdirSync(join(dir, 'social-media'), { recursive: true, mode: 0o700 });
  mkdirSync(plain, { recursive: true, mode: 0o700 });
  try {
    const source = opened(file, passphrase);
    let pending: Buffer = Buffer.alloc(0);
    const iterator = source[Symbol.asyncIterator]();
    let finished = false;
    const fill = async (count: number) => {
      while (pending.length < count && !finished) {
        const next = await iterator.next();
        if (next.done) finished = true;
        else pending = pending.length ? Buffer.concat([pending, next.value]) : next.value;
      }
      if (pending.length < count) throw new UserError(msg('That file is incomplete.'));
    };
    const read = async (count: number) => {
      await fill(count);
      const out = pending.subarray(0, count);
      pending = pending.subarray(count);
      return out;
    };
    const seen = new Set<string>();
    let manifest: Manifest | null = null;
    for (let entries = 0; entries < MAX_ENTRIES; entries++) {
      const nameLength = (await read(2)).readUInt16BE(0);
      if (nameLength === 0) break;
      if (nameLength > 200) throw new UserError(msg('That file is not valid.'));
      const name = (await read(nameLength)).toString('utf8');
      const size = Number((await read(8)).readBigUInt64BE(0));
      const allowed = ['manifest.json', 'shoutfetti.db', 'secrets.key', 'edge.key', 'edge.json'].includes(name)
        || (name.startsWith('social-media/') && SAFE_NAME.test(name.slice('social-media/'.length)));
      if (!allowed || seen.has(name) || size > MAX_BUNDLE_BYTES) throw new UserError(msg('That file is not valid.'));
      seen.add(name);
      if (name === 'manifest.json' && size > MAX_MANIFEST) throw new UserError(msg('That file is not valid.'));
      const isMedia = name.startsWith('social-media/');
      const target = join(isMedia || name === 'manifest.json' ? dir : plain, name);
      // On a protected install a picture or video is encrypted as it is unpacked, so it never lies on the disk as a plain file.
      const sink = createWriteStream(target, { mode: 0o600 });
      const wrapper = isMedia && encrypting() ? encryptor(fileKey()!) : null;
      wrapper?.pipe(sink);
      const out = wrapper ?? sink;
      let left = size;
      try {
        while (left > 0) {
          await fill(1);
          const take = Math.min(left, pending.length);
          if (!out.write(pending.subarray(0, take))) await new Promise<void>((resume) => out.once('drain', () => resume()));
          pending = pending.subarray(take);
          left -= take;
        }
      } finally {
        await new Promise<void>((resume) => (wrapper ? (sink.once('close', () => resume()), wrapper.end()) : out.end(resume)));
      }
      if (name === 'manifest.json') manifest = JSON.parse(readFileSync(target, 'utf8')) as Manifest;
      if (entries === 0 && name !== 'manifest.json') throw new UserError(msg('That file is not valid.'));
    }
    if (!manifest || manifest.format !== 1 || !seen.has('shoutfetti.db') || !seen.has('secrets.key')) throw new UserError(msg('That file is not valid.'));
    if (!Number.isInteger(manifest.schema) || manifest.schema > MIGRATIONS_COUNT) {
      throw new UserError(msg('That file was made by a newer Shoutfetti. Update this one first, then try again.'));
    }
    const key = readFileSync(join(plain, 'secrets.key'), 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new UserError(msg('That file is not valid.'));
    // Opened here, which also brings an older database up to date.
    const staged = openDb(plain);
    try {
      if (staged.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') throw new UserError(msg('The data in that file is damaged.'));
      const counts = countsOf(staged);
      staged.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return { dir, plain, manifest, counts, hasWorker: seen.has('edge.key') && seen.has('edge.json') };
    } finally {
      staged.close();
    }
  } catch (error) {
    discardStage({ dir, plain });
    throw error;
  }
}

// ---- Putting it in -------------------------------------------------------------------------------

export interface ApplyOptions {
  /** Use the Cloudflare Worker the file came from. Needs a restart to take effect. */
  keepWorker: boolean;
  media: boolean;
  /** Managed edition: no backup of the (new) workspace first, and every login in the file is re-sealed under the workspace's own key. */
  managed?: boolean;
}

export interface Applied {
  counts: Counts;
  /** What this instance had before, saved first. */
  backup: string;
  restartNeeded: boolean;
  /** The iPhone's shortcut holds the old address, so it needs a new setup code. */
  newPhoneCode: boolean;
  keptOptOuts: number;
  mediaCopied: number;
}

const columnsOf = (db: DB, schema: string, table: string): string[] =>
  db.prepare('SELECT name FROM pragma_table_info(?, ?)').all(table, schema).map((r) => String(r.name));

/**
 * Replaces this instance's data with the file's, keeping this instance's own sign-in. One transaction: it all happens or none of it.
 * What this instance had is backed up first.
 */
export function applyMigration(db: DB, box: SecretBox, dataDir: string, backupDir: string, origin: string, staged: Staged, options: ApplyOptions, actor: string): Applied {
  // A managed workspace has no keystore, and its operator backs it up; a plain backup key beside the data is exactly what to avoid.
  const backup = options.managed ? '' : createBackup(db, dataDir, backupDir, encrypting() ? readKeystore(dataDir) : null);
  const stagedPath = join(staged.plain, 'shoutfetti.db');
  const newKey = readFileSync(join(staged.plain, 'secrets.key'), 'utf8').trim();
  const pending = join(dataDir, 'secrets.key.pending');
  const marker = createHash('sha256').update(newKey).digest('hex');

  // Made safe the same way a restored backup is, while it is still a separate file.
  const carried = readCarriedFrom(db);
  const prepared = openDb(staged.plain);
  let keptOptOuts: number;
  try {
    keptOptOuts = prepareRestored(prepared, carried, false);
    const forget = (table: string, keys: string[]) => prepared.prepare(`DELETE FROM ${table} WHERE key IN (${keys.map(() => '?').join(',')})`).run(...keys);
    forget('texting', FORGET_TEXTING);
    forget('email', FORGET_EMAIL);
    prepared.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    prepared.close();
  }

  // The new key waits beside the old one, and the database says it is coming, so a stop half way is finished or undone at the next start.
  // On a protected install the key goes into the encrypted database in the same transaction as the data, so there is no half-way state.
  if (!encrypting() && !options.managed) writeFileSync(pending, `${newKey}\n`, { mode: 0o600 });
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare("ATTACH DATABASE ? AS incoming KEY ''").run(stagedPath);
  try {
    transaction(db, () => {
      const tables = db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => String(r.name));
      for (const table of tables) {
        if (KEEP.has(table)) continue;
        const mine = columnsOf(db, 'main', table);
        const theirs = new Set(columnsOf(db, 'incoming', table));
        const shared = mine.filter((c) => theirs.has(c));
        db.exec(`DELETE FROM main."${table}"`);
        const list = shared.map((c) => `"${c}"`).join(',');
        if (shared.length) db.exec(`INSERT INTO main."${table}" (${list}) SELECT ${list} FROM incoming."${table}"`);
      }
      const sequences = (schema: string) => db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE name = 'sqlite_sequence'`).get() !== undefined;
      if (sequences('main') && sequences('incoming')) {
        db.exec('DELETE FROM main.sqlite_sequence');
        db.exec('INSERT INTO main.sqlite_sequence SELECT * FROM incoming.sqlite_sequence');
      }
      if (db.prepare('PRAGMA main.foreign_key_check').all().length) throw new UserError(msg('The data in that file is not consistent, so nothing was changed.'));
      if (options.managed) resealAll(db, new SecretBox(Buffer.from(newKey, 'hex')), box);
      else if (encrypting()) db.prepare("INSERT OR REPLACE INTO vault_secrets (name, value) VALUES ('secrets.key', ?)").run(newKey);
      else db.prepare("INSERT INTO texting (key, value) VALUES ('migrationKey', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(marker);
    });
  } catch (error) {
    rmSync(pending, { force: true });
    throw error;
  } finally {
    db.exec('DETACH DATABASE incoming');
    db.exec('PRAGMA foreign_keys = ON');
  }
  if (options.managed) { /* already re-sealed under this workspace's own key */ } else if (encrypting()) box.replaceKey(Buffer.from(newKey, 'hex'));
  else finishKey(dataDir, db, box);

  let mediaCopied = 0;
  if (options.media) {
    const from = join(staged.dir, 'social-media');
    const to = mediaDir(dataDir);
    mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const name of existsSync(from) ? readdirSync(from) : []) {
      if (!SAFE_NAME.test(name)) continue;
      copyFileSync(join(from, name), join(to, name));
      chmodSync(join(to, name), 0o600);
      mediaCopied++;
    }
  }
  let restartNeeded = false;
  if (options.keepWorker && staged.hasWorker && !options.managed) {
    const url = (JSON.parse(readFileSync(join(staged.plain, 'edge.json'), 'utf8')) as { url?: string }).url;
    if (url && /^https:\/\/[^/\s]+$/.test(url)) {
      const edgeKey = readFileSync(join(staged.plain, 'edge.key'), 'utf8').trim();
      if (encrypting()) db.prepare("INSERT OR REPLACE INTO vault_secrets (name, value) VALUES ('edge.key', ?)").run(edgeKey);
      else writeFileSync(join(dataDir, 'edge.key'), `${edgeKey}\n`, { mode: 0o600 });
      const path = join(dataDir, 'config.json');
      let config: Record<string, unknown> = {};
      try { config = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { /* none yet */ }
      writeFileSync(path, `${JSON.stringify({ ...config, edge: { ...(config.edge as object | undefined), url } }, null, 2)}\n`, { mode: 0o600 });
      restartNeeded = true;
    }
  }
  audit(db, actor, 'migration.apply', `${staged.counts.contacts} contacts from ${staged.manifest.origin}`);
  discardStage(staged);
  return {
    counts: staged.counts, backup, restartNeeded, keptOptOuts, mediaCopied,
    newPhoneCode: !(options.keepWorker && staged.hasWorker) && staged.manifest.origin !== origin,
  };
}

/**
 * Every login the file holds was sealed with the OLD install's key. This opens each one (the authentication tag proves it was that key's)
 * and seals it again under `to`, wherever it sits: as a column, or inside a JSON value. One pass over every table, in the caller's transaction.
 */
export function resealAll(db: DB, from: SecretBox, to: SecretBox): number {
  let count = 0;
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const plain = from.tryOpen(value);
      if (plain === null) return value;
      count++;
      return to.seal(plain);
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    return value;
  };
  const tables = db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => String(r.name));
  for (const table of tables) {
    if (KEEP.has(table)) continue;
    const cols = columnsOf(db, 'main', table);
    for (const col of cols) {
      const rows = db.prepare(`SELECT rowid AS r, "${col}" AS v FROM main."${table}" WHERE typeof("${col}") = 'text' AND length("${col}") >= 40`).all();
      for (const row of rows) {
        const text = String(row.v);
        let next: string | null = null;
        if (text.startsWith('{') || text.startsWith('[') || text.startsWith('"')) {
          try {
            const before = count;
            const changed = JSON.stringify(walk(JSON.parse(text)));
            if (count !== before) next = changed;
          } catch { /* not JSON: tried as a plain value below */ }
        }
        if (next === null) {
          const plain = from.tryOpen(text);
          if (plain !== null) { count++; next = to.seal(plain); }
        }
        if (next !== null) db.prepare(`UPDATE main."${table}" SET "${col}" = ? WHERE rowid = ?`).run(next, row.r as number);
      }
    }
  }
  return count;
}

/**
 * Makes the new key the key, if the database says it is coming: right after a move is put in, and again at the next start if the first
 * was cut short. With no such word in the database, a key left waiting is the leftover of a move that never happened, and is removed.
 */
export function finishKey(dataDir: string, db: DB, box?: SecretBox): void {
  const pending = join(dataDir, 'secrets.key.pending');
  if (!existsSync(pending)) return;
  const key = readFileSync(pending, 'utf8').trim();
  const said = db.prepare("SELECT value FROM texting WHERE key = 'migrationKey'").get()?.value;
  if (said && said === createHash('sha256').update(key).digest('hex') && /^[0-9a-f]{64}$/.test(key)) {
    renameSync(pending, join(dataDir, 'secrets.key'));
    box?.replaceKey(Buffer.from(key, 'hex'));
    db.prepare("DELETE FROM texting WHERE key = 'migrationKey'").run();
  } else {
    rmSync(pending, { force: true });
  }
}

/** What is left of moves that were never finished: uploads and unpacked files, after a few hours. */
export function purgeMigrationLeftovers(dataDir: string, now: number, olderThanMs = 6 * 3600 * 1000): void {
  if (!existsSync(dataDir)) return;
  for (const name of readdirSync(dataDir)) {
    if (!name.startsWith(STAGE_PREFIX)) continue;
    const path = join(dataDir, name);
    try {
      if (now - statSync(path).mtimeMs > olderThanMs) rmSync(path, { recursive: true, force: true });
    } catch {
      // Gone already.
    }
  }
}

/** The upload is written straight to disk as it arrives, never held in memory. */
export async function saveUpload(source: Readable, dataDir: string, id: string, limit = MAX_BUNDLE_BYTES): Promise<string> {
  const path = join(dataDir, `${STAGE_PREFIX}upload-${id}.sfmove`);
  let bytes = 0;
  const out = createWriteStream(path, { mode: 0o600 });
  source.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > limit) source.destroy(new UserError(msg('That file is too large.'), 413));
  });
  try {
    await pipeline(source, out);
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  }
  if (bytes < MAGIC.length + SALT_LENGTH) {
    rmSync(path, { force: true });
    throw new UserError(msg('That is not a Shoutfetti move file.'));
  }
  return path;
}
