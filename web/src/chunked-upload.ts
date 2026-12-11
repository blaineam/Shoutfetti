// Sends a move file in pieces: each piece is small enough for any proxy, goes to an exact position, is retried with a pause if the
// connection drops, and the page can carry on from where the server says it has got to (after a reload too, via the same upload id).
// The whole file is hashed first with SHA-256 and the server checks it before anything can open the file.
import { msg } from '../../src/shared/i18n/core.ts';
import { Sha256 } from './sha256.ts';

export interface Reply { status: number; json: Record<string, any> | null }
export interface Transport {
  call(method: string, url: string, o: { headers?: Record<string, string>; json?: unknown; body?: Blob; onProgress?: (loaded: number) => void; signal?: AbortSignal }): Promise<Reply>;
}
export type Phase = 'hashing' | 'sending' | 'paused' | 'finishing' | 'done' | 'error';
export interface UploadState { phase: Phase; sent: number; total: number; bytesPerSecond: number; note: string; uploadId: string | null }

const WAITS = [1000, 2000, 4000, 8000, 15_000, 30_000];

/** Browser transport: XMLHttpRequest, because it reports how much of a piece has gone. */
export const xhrTransport: Transport = {
  call: (method, url, o) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    for (const [k, v] of Object.entries(o.headers ?? {})) x.setRequestHeader(k, v);
    if (o.json !== undefined) x.setRequestHeader('content-type', 'application/json');
    if (o.onProgress) x.upload.onprogress = (e) => o.onProgress!(e.loaded);
    x.onerror = () => reject(new Error('network'));
    x.ontimeout = () => reject(new Error('network'));
    x.onabort = () => reject(new Error('aborted'));
    x.onload = () => { let json = null; try { json = JSON.parse(x.responseText); } catch { /* not JSON */ } resolve({ status: x.status, json }); };
    o.signal?.addEventListener('abort', () => x.abort());
    x.send(o.json !== undefined ? JSON.stringify(o.json) : (o.body ?? null));
  }),
};

/** What a person should read for each way an upload can fail. The words are looked up by the page (translated). */
export class UploadError extends Error {}

export class ChunkedUpload {
  #state: UploadState;
  #paused = false;
  #cancelled = false;
  #wake: (() => void) | null = null;
  #abort = new AbortController();
  readonly #file: Blob;
  readonly #headers: Record<string, string>;
  readonly #transport: Transport;
  readonly #onState: (s: UploadState) => void;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #say: (key: string) => string;
  readonly #chunkCap: number;
  #hash: string | null = null;
  #samples: { at: number; bytes: number }[] = [];

  constructor(file: Blob, o: { headers?: Record<string, string>; transport?: Transport; onState?: (s: UploadState) => void; sleep?: (ms: number) => Promise<void>; now?: () => number; say?: (key: string) => string; resumeId?: string; chunkSize?: number }) {
    this.#chunkCap = o.chunkSize ?? Infinity;
    this.#file = file;
    this.#headers = o.headers ?? {};
    this.#transport = o.transport ?? xhrTransport;
    this.#onState = o.onState ?? (() => undefined);
    this.#sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#now = o.now ?? (() => Date.now());
    this.#say = o.say ?? ((k) => k);
    this.#state = { phase: 'hashing', sent: 0, total: file.size, bytesPerSecond: 0, note: '', uploadId: o.resumeId ?? null };
  }

  get state(): UploadState { return this.#state; }
  pause(): void { this.#paused = true; this.#set({ phase: 'paused' }); this.#abort.abort(); }
  resume(): void { if (!this.#paused) return; this.#paused = false; this.#abort = new AbortController(); this.#wake?.(); }
  cancel(): void { this.#cancelled = true; this.#abort.abort(); this.#wake?.(); }

  #set(patch: Partial<UploadState>): void { this.#state = { ...this.#state, ...patch }; this.#onState(this.#state); }

  #speed(sent: number): number {
    const now = this.#now();
    this.#samples.push({ at: now, bytes: sent });
    this.#samples = this.#samples.filter((s) => now - s.at <= 8000);
    const first = this.#samples[0]!;
    return now > first.at ? ((sent - first.bytes) / (now - first.at)) * 1000 : 0;
  }

  async #waitIfPaused(): Promise<void> {
    while (this.#paused && !this.#cancelled) await new Promise<void>((r) => { this.#wake = r; });
    this.#wake = null;
    if (this.#cancelled) throw new UploadError(this.#say(msg('The upload was cancelled.')));
  }

  async #hashFile(): Promise<string> {
    const sha = new Sha256();
    const step = 4 * 1024 * 1024;
    for (let at = 0; at < this.#file.size; at += step) {
      await this.#waitIfPaused();
      sha.update(new Uint8Array(await this.#file.slice(at, at + step).arrayBuffer()));
      this.#set({ sent: 0, note: String(Math.min(100, Math.round((at / this.#file.size) * 100))) });
    }
    return sha.hex();
  }

  /** The whole upload. Resolves with the upload id to open, or throws an UploadError whose message is fit to show. */
  async run(): Promise<string> {
    try {
      this.#hash = await this.#hashFile();
      let id = this.#state.uploadId;
      let chunk = 8 * 1024 * 1024;
      const start = async () => {
        const r = await this.#retry(() => this.#transport.call('POST', '/api/migration/upload/start', { headers: { ...this.#headers, 'x-upload-size': String(this.#file.size) }, json: { size: this.#file.size } }));
        if (r.status !== 201) throw this.#fatal(r);
        id = String(r.json!.uploadId); chunk = Math.min(Number(r.json!.chunkSize) || chunk, this.#chunkCap);
        this.#set({ uploadId: id });
      };
      let received = 0;
      if (id) {
        const r = await this.#retry(() => this.#transport.call('GET', `/api/migration/upload/${id}`, { headers: this.#headers }));
        if (r.status === 200 && Number(r.json?.size) === this.#file.size) received = Number(r.json!.received); else { id = null; }
      }
      if (!id) await start();
      this.#set({ phase: 'sending', sent: received, note: '' });
      while (received < this.#file.size) {
        await this.#waitIfPaused();
        const end = Math.min(this.#file.size, received + chunk);
        received = await this.#sendPiece(id!, received, end);
        this.#set({ sent: received, bytesPerSecond: this.#speed(received) });
      }
      this.#set({ phase: 'finishing', sent: this.#file.size, note: '' });
      const done = await this.#retry(() => this.#transport.call('POST', `/api/migration/upload/${id}/finish`, { headers: this.#headers, json: { sha256: this.#hash } }));
      if (done.status !== 200) throw this.#fatal(done);
      this.#set({ phase: 'done' });
      return String(done.json!.uploadId);
    } catch (error) {
      const e = error instanceof UploadError ? error : new UploadError(this.#say(msg('Could not reach the service. Check your connection and try again.')));
      this.#set({ phase: 'error', note: e.message });
      throw e;
    }
  }

  /** One piece, retried; the server's own count of what it has is always trusted over ours. */
  async #sendPiece(id: string, from: number, to: number): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      await this.#waitIfPaused();
      try {
        const base = this.#state.sent;
        const r = await this.#transport.call('PUT', `/api/migration/upload/${id}?offset=${from}`, {
          headers: { ...this.#headers, 'content-type': 'application/octet-stream' }, body: this.#file.slice(from, to), signal: this.#abort.signal,
          onProgress: (loaded) => this.#set({ sent: Math.min(this.#file.size, base + loaded), bytesPerSecond: this.#speed(base + loaded) }),
        });
        if (r.status === 200) return Number(r.json!.received);
        if (r.status === 409 && typeof r.json?.received === 'number') {
          // Out of step: the server has more (an earlier try got through) or less than we thought. Carry on from what it really has.
          if (Number(r.json.received) !== from) return Number(r.json.received);
          // Still the same place: the server may be finishing off the piece that was cut short. Wait and ask again.
          if (attempt >= WAITS.length) throw this.#fatal(r);
          await this.#sleep(WAITS[Math.min(attempt, WAITS.length - 1)]!);
          continue;
        }
        if (r.status === 422) { this.#set({ note: this.#say(msg('A piece arrived damaged. It will be sent again.')) }); if (attempt >= WAITS.length) throw this.#fatal(r); continue; }
        if (![0, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524].includes(r.status)) throw this.#fatal(r);
        if (attempt >= WAITS.length) throw this.#fatal(r);
      } catch (error) {
        if (error instanceof UploadError) throw error;
        if (this.#paused || this.#cancelled) { await this.#waitIfPaused(); const s = await this.#serverReceived(id); if (s !== null) return s; continue; }
        if (attempt >= WAITS.length) throw new UploadError(this.#say(msg('Could not reach the service. Check your connection and try again.')));
      }
      this.#set({ note: this.#say(msg('The connection dropped. Trying again…')) });
      await this.#sleep(WAITS[Math.min(attempt, WAITS.length - 1)]!);
      const there = await this.#serverReceived(id);
      if (there !== null) { if (there >= to) return there; from = there; to = Math.min(this.#file.size, from + (to - from || 8 * 1024 * 1024)); }
    }
  }

  async #serverReceived(id: string): Promise<number | null> {
    try {
      const r = await this.#transport.call('GET', `/api/migration/upload/${id}`, { headers: this.#headers });
      return r.status === 200 ? Number(r.json!.received) : null;
    } catch { return null; }
  }

  async #retry(fn: () => Promise<Reply>): Promise<Reply> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fn();
        if (![429, 500, 502, 503, 504, 520, 521, 522, 523, 524].includes(r.status) || attempt >= WAITS.length) return r;
      } catch {
        if (attempt >= WAITS.length) throw new UploadError(this.#say(msg('Could not reach the service. Check your connection and try again.')));
      }
      this.#set({ note: this.#say(msg('The connection dropped. Trying again…')) });
      await this.#sleep(WAITS[Math.min(attempt, WAITS.length - 1)]!);
    }
  }

  #fatal(r: Reply): UploadError {
    if (r.status === 401) { try { dispatchEvent(new Event('signed-out')); } catch { /* not in a page */ } }
    if (r.status === 413) return new UploadError(String(r.json?.error ?? this.#say(msg('That file is larger than this workspace\'s plan allows.'))));
    return new UploadError(String(r.json?.error ?? this.#say(msg('The upload failed. Try again.'))));
  }
}
