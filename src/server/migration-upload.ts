// Chunked, resumable upload of a move file. A big file cannot go through one request: a proxy in front (Cloudflare allows 100 MB on its
// plans) refuses it. So the browser sends it in pieces of a few MB, each one at an exact position, and asks how much has arrived
// after any hiccup. The pieces are written straight to the data folder (never memory, never the small scratch area), a piece that
// breaks off midway is cut back so the file only ever holds whole pieces, and the whole file is checked against its SHA-256
// before anything can open it.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, existsSync, ftruncateSync, openSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { msg } from '../shared/i18n/core.ts';
import { UserError } from './normalize.ts';

/** What the page uses for each piece, and the most the server will take in one request (both far below any proxy's cap). */
export const CHUNK_SIZE = 8 * 1024 * 1024;
export const CHUNK_MAX = 32 * 1024 * 1024;
const MAX_OPEN = 2;
/** Nothing real is shorter (the format's marker plus its salt). */
const MIN_FILE = 21;

export interface Part { id: string; path: string; size: number; received: number; at: number; busy: boolean }

export class ChunkedUploads {
  readonly #parts = new Map<string, Part>();
  readonly #dir: string;
  readonly #max: number;
  readonly #prefix: string;

  constructor(dataDir: string, prefix: string, maxBytes: number) {
    this.#dir = dataDir;
    this.#prefix = prefix;
    this.#max = maxBytes;
  }

  start(size: unknown, declared: string | undefined, now: number): { uploadId: string; chunkSize: number; maxChunk: number } {
    const n = Number(size);
    if (!Number.isSafeInteger(n) || n < MIN_FILE || n > this.#max) throw new UserError(msg('That file size is not valid.'));
    // A proxy in front (the hosted service) reads this to charge the file against the plan before a byte is sent; it must be the same number.
    if (declared !== undefined && Number(declared) !== n) throw new UserError(msg('That file size is not valid.'));
    if (this.#parts.size >= MAX_OPEN) throw new UserError(msg('Too many uploads are open. Finish or cancel one first.'), 429);
    const id = randomBytes(9).toString('base64url');
    const path = join(this.#dir, `${this.#prefix}upload-${id.replace(/[^A-Za-z0-9]/g, '')}.sfmove`);
    closeSync(openSync(path, 'w', 0o600));
    this.#parts.set(id, { id, path, size: n, received: 0, at: now, busy: false });
    return { uploadId: id, chunkSize: CHUNK_SIZE, maxChunk: CHUNK_MAX };
  }

  get(id: string): Part {
    const part = this.#parts.get(id);
    if (!part) throw new UserError(msg('That upload was not started or has expired. Start it again.'), 404);
    return part;
  }

  /** How far the file has got, so a page that lost its place can carry on from there. */
  status(id: string): { received: number; size: number } {
    const p = this.get(id);
    return { received: p.received, size: p.size };
  }

  /** Writes one piece at `offset`. Only the exact next position is accepted; anything else answers where the file really is. */
  async write(id: string, offset: number, body: ReadableStream | null, length: number | null, pieceHash: string | undefined, now: number): Promise<{ received: number; size: number }> {
    const p = this.get(id);
    const where = () => ({ received: p.received, size: p.size });
    if (!Number.isSafeInteger(offset) || offset !== p.received || p.busy) throw Object.assign(new UserError(msg('The upload is out of step. Carrying on from where it stopped.'), 409), { extra: where() });
    if (!body || length === null || !Number.isSafeInteger(length) || length <= 0) throw new UserError(msg('The request was empty.'), 411);
    if (length > CHUNK_MAX) throw new UserError(msg('That piece is too large.'), 413);
    if (p.received + length > p.size) throw new UserError(msg('The file does not match its size. Upload it again.'), 400);
    p.busy = true;
    p.at = now;
    let got = 0;
    const hash = createHash('sha256');
    try {
      const source = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
      source.on('data', (c: Buffer) => {
        got += c.length;
        hash.update(c);
        if (got > length) source.destroy(new UserError(msg('That piece is too large.'), 413));
      });
      await pipeline(source, createWriteStream(p.path, { flags: 'r+', start: offset }));
      if (got !== length) throw new UserError(msg('A piece arrived damaged. It will be sent again.'), 422);
      if (pieceHash && hash.digest('hex') !== pieceHash.toLowerCase()) throw new UserError(msg('A piece arrived damaged. It will be sent again.'), 422);
      p.received = offset + got;
      return where();
    } catch (error) {
      // Cut back to the last whole piece, so a dropped connection never leaves half a piece in the file.
      try { const fd = openSync(p.path, 'r+'); ftruncateSync(fd, offset); closeSync(fd); } catch { /* gone */ }
      if (error instanceof UserError) throw error;
      throw new UserError(msg('The connection dropped while sending. It will be tried again.'), 400);
    } finally {
      p.busy = false;
    }
  }

  /** Checks the whole file against the hash the page worked out from the original, then hands it on as a finished upload. */
  async finish(id: string, sha256: unknown): Promise<string> {
    const p = this.get(id);
    if (p.busy || p.received !== p.size || statSync(p.path).size !== p.size) throw new UserError(msg('The file is not complete yet.'), 409);
    const hash = createHash('sha256');
    await pipeline(createReadStream(p.path), async (source) => { for await (const c of source) hash.update(c as Buffer); });
    if (typeof sha256 !== 'string' || hash.digest('hex') !== sha256.toLowerCase()) {
      this.forget(id);
      throw new UserError(msg('The file arrived damaged. Upload it again.'), 422);
    }
    this.#parts.delete(id);
    return p.path;
  }

  forget(id: string): void {
    const p = this.#parts.get(id);
    if (!p) return;
    rmSync(p.path, { force: true });
    this.#parts.delete(id);
  }

  /** Uploads nobody has touched for a while. */
  sweep(now: number, olderThanMs: number): void {
    for (const [id, p] of this.#parts) if (!p.busy && now - p.at > olderThanMs) this.forget(id);
  }

  exists(path: string): boolean { return existsSync(path); }
}
