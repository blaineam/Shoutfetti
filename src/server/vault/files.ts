// Encrypted files: ChaCha20-Poly1305 over 64 KiB chunks, so a large video can be written as it uploads and read from any byte
// (range requests) without decrypting the rest. Every file has its own random salt, and its key is derived from the vault's
// file key and that salt, so a counter nonce can never repeat under one key.
//
// Layout:  "SFE1" | chunk size as a power of two (1 byte) | salt (16 bytes) | chunk 0 | chunk 1 | ...
// Chunk:   ciphertext (up to 64 KiB) + 16-byte tag. The nonce is the chunk number. The authenticated data is the header and a
//          flag that is 1 only on the last chunk, so cutting a file short, reordering chunks or splicing two files all fail.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('SFE1');
const CHUNK_LOG = 16;
const CHUNK = 1 << CHUNK_LOG;
const TAG = 16;
const SALT = 16;
const HEADER = MAGIC.length + 1 + SALT;

export class FileCorrupt extends Error {
  constructor() {
    super('An encrypted file is damaged, or was not made with this key.');
  }
}

const fileKey = (root: Buffer, salt: Buffer) => Buffer.from(hkdfSync('sha256', root, salt, 'shoutfetti/file/v1', 32));
const nonceFor = (index: number) => {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(index), 4);
  return nonce;
};
const aad = (header: Buffer, last: boolean) => Buffer.concat([header, Buffer.from([last ? 1 : 0])]);

/** Whether a file starts like one of ours. Used to tell a plaintext file from an encrypted one when a migration was interrupted. */
export function looksEncrypted(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return false;
  }
  try {
    const head = Buffer.alloc(HEADER);
    return readSync(fd, head, 0, HEADER, 0) === HEADER && head.subarray(0, 4).equals(MAGIC) && head[4] === CHUNK_LOG;
  } finally {
    closeSync(fd);
  }
}

/** A Transform that encrypts what is written to it. */
export function encryptor(root: Buffer): Transform {
  const salt = randomBytes(SALT);
  const header = Buffer.concat([MAGIC, Buffer.from([CHUNK_LOG]), salt]);
  const key = fileKey(root, salt);
  let index = 0;
  let pending: Buffer = Buffer.alloc(0);
  let started = false;
  const seal = (data: Buffer, last: boolean) => {
    const cipher = createCipheriv('chacha20-poly1305', key, nonceFor(index++), { authTagLength: TAG });
    cipher.setAAD(aad(header, last), { plaintextLength: data.length });
    return Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  };
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const out: Buffer[] = [];
      if (!started) { out.push(header); started = true; }
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      // One chunk is always held back, so the last one can be marked as the last.
      while (pending.length > CHUNK) {
        out.push(seal(pending.subarray(0, CHUNK), false));
        pending = pending.subarray(CHUNK);
      }
      done(null, Buffer.concat(out));
    },
    flush(done) {
      const out: Buffer[] = [];
      if (!started) out.push(header);
      out.push(seal(pending, true));
      done(null, Buffer.concat(out));
    },
  });
}

/** The size of what is inside an encrypted file, worked out from the file's own size. */
export function plainSize(encryptedSize: number): number {
  const body = encryptedSize - HEADER;
  if (body < TAG) throw new FileCorrupt();
  const chunks = Math.ceil(body / (CHUNK + TAG));
  const last = body - (chunks - 1) * (CHUNK + TAG);
  if (last < TAG) throw new FileCorrupt();
  return (chunks - 1) * CHUNK + (last - TAG);
}

export class EncryptedFile {
  readonly size: number;
  readonly #fd: number;
  readonly #key: Buffer;
  readonly #header: Buffer;
  readonly #chunks: number;
  #closed = false;

  constructor(path: string, root: Buffer) {
    this.#fd = openSync(path, 'r');
    try {
      const total = fstatSync(this.#fd).size;
      this.#header = Buffer.alloc(HEADER);
      if (readSync(this.#fd, this.#header, 0, HEADER, 0) !== HEADER || !this.#header.subarray(0, 4).equals(MAGIC) || this.#header[4] !== CHUNK_LOG) throw new FileCorrupt();
      this.#key = fileKey(root, this.#header.subarray(5));
      this.size = plainSize(total);
      this.#chunks = Math.ceil((total - HEADER) / (CHUNK + TAG));
    } catch (error) {
      closeSync(this.#fd);
      throw error;
    }
  }

  #chunk(index: number): Buffer {
    const last = index === this.#chunks - 1;
    const sealed = Buffer.alloc(CHUNK + TAG);
    const got = readSync(this.#fd, sealed, 0, sealed.length, HEADER + index * (CHUNK + TAG));
    if (got < TAG) throw new FileCorrupt();
    try {
      const decipher = createDecipheriv('chacha20-poly1305', this.#key, nonceFor(index), { authTagLength: TAG });
      decipher.setAAD(aad(this.#header, last), { plaintextLength: got - TAG });
      decipher.setAuthTag(sealed.subarray(got - TAG, got));
      return Buffer.concat([decipher.update(sealed.subarray(0, got - TAG)), decipher.final()]);
    } catch {
      throw new FileCorrupt();
    }
  }

  /** One chunk's worth of plain bytes, starting at `at`, which must be a multiple of the chunk size. */
  readSync(at: number): Buffer {
    return this.#chunk(Math.floor(at / CHUNK));
  }

  /** The bytes from `start` to `end`, both included, one chunk at a time. */
  async *range(start = 0, end = this.size - 1): AsyncGenerator<Buffer> {
    if (this.size === 0 || start > end) return;
    const from = Math.floor(start / CHUNK);
    for (let index = from; index <= Math.floor(end / CHUNK); index++) {
      const plain = this.#chunk(index);
      const base = index * CHUNK;
      yield plain.subarray(Math.max(0, start - base), Math.min(plain.length, end - base + 1));
    }
  }

  stream(start = 0, end = this.size - 1): Readable {
    const source = Readable.from(this.range(start, end), { objectMode: false });
    source.once('close', () => this.close());
    return source;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    closeSync(this.#fd);
  }
}

/** Encrypts `source` into `target`, written under a temporary name and renamed when complete, so a crash never leaves half a file under the real name. */
export async function encryptStreamTo(source: NodeJS.ReadableStream, target: string, root: Buffer): Promise<void> {
  const part = `${target}.part`;
  try {
    await pipeline(source, encryptor(root), createWriteStream(part, { mode: 0o600, flags: 'w' }));
    renameSync(part, target);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}

export const encryptFileTo = (from: string, target: string, root: Buffer) => encryptStreamTo(createReadStream(from), target, root);

/** Decrypts a whole file to `target`. Used to give a tool that needs a real file (ffmpeg, an upload to a network) a copy in a scratch folder. */
export async function decryptFileTo(path: string, target: string, root: Buffer): Promise<number> {
  const file = new EncryptedFile(path, root);
  const fd = openSync(target, 'w', 0o600);
  let written = 0;
  try {
    for await (const piece of file.range()) written += writeSync(fd, piece);
  } catch (error) {
    closeSync(fd);
    file.close();
    rmSync(target, { force: true });
    throw error;
  }
  closeSync(fd);
  file.close();
  return written;
}

export async function readEncrypted(path: string, root: Buffer): Promise<Buffer> {
  const file = new EncryptedFile(path, root);
  try {
    const parts: Buffer[] = [];
    for await (const piece of file.range()) parts.push(piece);
    return Buffer.concat(parts);
  } finally {
    file.close();
  }
}
