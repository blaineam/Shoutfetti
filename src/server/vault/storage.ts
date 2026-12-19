// Where files meet the vault. Social media files are stored encrypted when the vault is on and as plain files when it is not
// (an install that has not been protected yet). The tools that need a real file (ffmpeg, a network upload) get a short-lived
// decrypted copy in a scratch folder that is kept in memory where the operating system allows it, and wiped after use.
import { randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, constants, createReadStream, createWriteStream, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EncryptedFile, encryptStreamTo, looksEncrypted } from './files.ts';

let root: Buffer | null = null;
/** Set when the vault unlocks and cleared when it locks. */
export function setFileKey(key: Buffer | null): void {
  if (!key && root) wipeScratch();
  root = key;
}
export const fileKey = () => root;
export const encrypting = () => root !== null;

// ---- Scratch space ------------------------------------------------------------------------------

let scratch: string | null = null;
const copies = new Map<string, string>();
const keyOf = (owner: string, path: string) => `${owner}\0${path}`;

/**
 * Memory-backed where there is a place for that. In Docker, SHOUTFETTI_SCRATCH points at a tmpfs mount. Elsewhere /dev/shm is
 * used on Linux, and on macOS and Windows an ordinary private temporary folder (which is on disk: see docs/ENCRYPTION.md).
 */
export function scratchDir(): string {
  if (scratch) return scratch;
  const wanted = process.env.SHOUTFETTI_SCRATCH;
  const base = wanted || (existsSync('/dev/shm') ? '/dev/shm' : tmpdir());
  const dir = join(base, `shoutfetti-scratch-${process.getuid?.() ?? 'u'}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The name is predictable and may sit in a shared tmp folder: only use it if it is a real directory we own, closed to others.
  const st = lstatSync(dir);
  if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) throw new Error('scratch folder is not private to this user');
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  // Anything left by a crash is gone before anything new is made.
  for (const name of readdirSync(dir)) wipeFile(join(dir, name));
  scratch = dir;
  return dir;
}

/** Overwrites a file with zeros and deletes it. On a journaling or copy-on-write filesystem old blocks may remain until they are reused. */
export function wipeFile(path: string): void {
  // A folder (an unpacked move file left by a stopped process) is emptied file by file. Without this the next start died on it, forever.
  try {
    if (lstatSync(path).isDirectory()) {
      for (const name of readdirSync(path)) wipeFile(join(path, name));
      rmSync(path, { recursive: true, force: true });
      return;
    }
  } catch {
    // Not there.
  }
  try {
    // The size comes from the open file, so it is the size of the file that is overwritten. O_NOFOLLOW (where there is one) refuses a link.
    const fd = openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    try {
      const size = fstatSync(fd).size;
      const zeros = Buffer.alloc(1 << 20);
      for (let done = 0; done < size; done += zeros.length) writeSync(fd, zeros, 0, Math.min(zeros.length, size - done), done);
      fsyncSync(fd);
      ftruncateSync(fd, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Not there, or not writable: removing it is still right.
  }
  rmSync(path, { force: true });
}

export function wipeScratch(): void {
  for (const copy of copies.values()) wipeFile(copy);
  copies.clear();
  if (scratch) for (const name of existsSync(scratch) ? readdirSync(scratch) : []) wipeFile(join(scratch, name));
}

/** A fresh path in the scratch folder, for something a tool will write. It is wiped with the rest. */
export function scratchFile(extension = ''): string {
  return join(scratchDir(), `${randomBytes(12).toString('hex')}${extension}`);
}

// ---- Files ---------------------------------------------------------------------------------------

/** A path a tool can read. For an encrypted file that is a decrypted copy in scratch, which stays until `releasePlain`. */
export function plainPath(path: string, owner = 'publish'): string {
  if (!root || !looksEncrypted(path)) return path;
  const known = copies.get(keyOf(owner, path));
  if (known && existsSync(known)) return known;
  const copy = scratchFile(extname(path));
  const file = new EncryptedFile(path, root);
  const fd = openSync(copy, 'w', 0o600);
  try {
    for (const piece of syncPieces(file)) writeSync(fd, piece);
  } catch (error) {
    closeSync(fd);
    file.close();
    wipeFile(copy);
    throw error;
  }
  closeSync(fd);
  file.close();
  copies.set(keyOf(owner, path), copy);
  return copy;
}

function* syncPieces(file: EncryptedFile): Generator<Buffer> {
  for (let at = 0; at < file.size; at += 1 << 16) yield file.readSync(at);
}

/** Drops the decrypted copies made for one purpose (for example after a post has been sent). Locking drops them all. */
export function releasePlain(owner = 'publish'): void {
  for (const [key, copy] of copies) {
    if (!key.startsWith(`${owner}\0`)) continue;
    wipeFile(copy);
    copies.delete(key);
  }
}

/** Writes a stream to `target`, encrypted when the vault is on. Under a temporary name until it is complete. */
export async function saveStream(source: NodeJS.ReadableStream, target: string): Promise<void> {
  if (root) return encryptStreamTo(source, target, root);
  const part = `${target}.part`;
  try {
    await pipeline(source, createWriteStream(part, { mode: 0o600 }));
    renameSync(part, target);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}

export interface Opened {
  size: number;
  stream(start?: number, end?: number): Readable;
}

/** A stored file, for serving or reading: its size is that of what is inside, and a range reads only the chunks it needs. */
export function openStored(path: string): Opened {
  if (root && looksEncrypted(path)) {
    const file = new EncryptedFile(path, root);
    return { size: file.size, stream: (start, end) => file.stream(start, end) };
  }
  const size = statSync(path).size;
  return { size, stream: (start = 0, end = size - 1) => createReadStream(path, { start, end }) };
}

/** What is inside a stored file, in memory. */
export async function readStored(path: string): Promise<Buffer> {
  const file = openStored(path);
  const parts: Buffer[] = [];
  for await (const piece of file.stream()) parts.push(piece as Buffer);
  return Buffer.concat(parts);
}
