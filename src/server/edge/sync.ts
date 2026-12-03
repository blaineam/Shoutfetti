// Your computer's side of the Cloudflare Worker (edge/worker.ts). It only ever dials out:
//   - every few seconds it takes what visitors left in the Worker's queue (sign-ups, Twilio's
//     incoming texts and delivery reports, email unsubscribes) and plays each one into the app
//     exactly as if it had just arrived, so every check happens here, not at Cloudflare;
//   - every minute it hands over the public pages, redrawn if anything changed;
//   - before a picture goes out in a text, it hands over the picture too.
import { createHash } from 'node:crypto';
import { listSites } from '../chat/chat.ts';
import { widgetScript } from '../chat/widget.ts';
import { getSettings } from '../settings.ts';
import { EDGE_CHAT, EDGE_LINKS, EDGE_OLDEST, EDGE_VERSION } from '../../shared/edge-version.ts';
import { addClicks, listLinks } from '../links.ts';
import type { Config } from '../config.ts';
import { hearReply } from '../texting/phone.ts';
import { edgePages } from '../texting/public.ts';
import type { TextingContext } from '../texting/sender.ts';

const PULL_EVERY_MS = 5000;
const PAGES_EVERY_MS = 60_000;
/** Sending waits when the queue has not been read this recently, so a STOP cannot be missed. */
const FRESH_MS = 60_000;
const GIVE_UP_AFTER = 5;

interface QueuedItem {
  id: number;
  at: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  ip: string;
}

export interface EdgeStatus {
  enabled: boolean;
  url: string | null;
  lastPullAt: number | null;
  queued: number;
  lastError: string | null;
  pagesAt: number | null;
}

export class EdgeSync {
  readonly #config: Config;
  readonly #ctx: TextingContext;
  readonly #clock: () => number;
  readonly #fetch: typeof fetch;
  #app: ((request: Request) => Response | Promise<Response>) | null = null;
  #pulledAt = 0;
  #pagesAt = 0;
  #lastOk: number | null = null;
  #queued = 0;
  #error: string | null = null;
  #busy = false;
  #drained = false;
  #sent = new Map<string, string>();
  #media = new Set<string>();
  #workerVersion: number | null = null;
  #failures = new Map<number, number>();

  constructor(ctx: TextingContext, config: Config, clock: () => number = () => Date.now(), fetchImpl: typeof fetch = fetch) {
    this.#ctx = ctx;
    this.#config = config;
    this.#clock = clock;
    this.#fetch = fetchImpl;
  }

  get enabled(): boolean {
    return this.#config.edge !== null;
  }

  /** Where replayed requests go. Set once the app exists. */
  attach(handler: (request: Request) => Response | Promise<Response>): void {
    this.#app = handler;
  }

  /** False while the Worker's queue may hold something not yet applied. Without a Worker, always true. */
  fresh(): boolean {
    return !this.enabled || (this.#drained && this.#clock() - this.#pulledAt < FRESH_MS);
  }

  /** When the queue was last read to the end, or 0 if it has not been. */
  drainedAt(): number {
    return this.#drained ? this.#pulledAt : 0;
  }

  /** The Worker's own version, once it has said (see EDGE_VERSION). */
  workerVersion(): number | null {
    return this.#workerVersion;
  }

  /** A call to the Worker as its owner, for the part of the app that hands it sends. */
  async api(path: string, init: RequestInit = {}): Promise<Response> {
    return this.#call(path, init);
  }

  status(): EdgeStatus {
    return {
      enabled: this.enabled, url: this.#config.edge?.url ?? null, lastPullAt: this.#lastOk,
      queued: this.#queued, lastError: this.#error, pagesAt: this.#pagesAt || null,
    };
  }

  async #call(path: string, init: RequestInit = {}): Promise<Response> {
    const edge = this.#config.edge!;
    const response = await this.#fetch(`${edge.url}${path}`, {
      redirect: 'error', signal: AbortSignal.timeout(20_000), ...init,
      headers: { authorization: `Bearer ${edge.key}`, ...(init.headers as Record<string, string> | undefined) },
    });
    if (!response.ok) throw new Error(`The Cloudflare Worker answered ${response.status} to ${init.method ?? 'GET'} ${path.split('?')[0]}.`);
    return response;
  }

  /** Called every second. Does its own pacing and never overlaps itself. */
  async tick(): Promise<void> {
    if (!this.enabled || this.#busy || !this.#app) return;
    const now = this.#clock();
    if (now - this.#pulledAt < PULL_EVERY_MS && this.#queued === 0) return;
    this.#busy = true;
    try {
      if (now - this.#pagesAt >= PAGES_EVERY_MS) await this.publishPages();
      await this.syncLinks();
      await this.pull();
      this.#error = null;
      this.#lastOk = this.#clock();
    } catch (error) {
      this.#error = (error as Error).message;
      this.#drained = false;
      console.error(`CLOUDFLARE WORKER: ${this.#error}`);
    } finally {
      this.#pulledAt = this.#clock();
      this.#busy = false;
    }
  }

  async pull(): Promise<number> {
    let done = 0;
    for (let round = 0; round < 20; round++) {
      const batch = await (await this.#call('/_edge/pull?limit=25')).json() as { version: number; items: QueuedItem[]; remaining: number };
      this.#workerVersion = batch.version;
      if (batch.version < EDGE_OLDEST || batch.version > EDGE_VERSION) {
        throw new Error('The Cloudflare Worker is a different version from this app. Run "npm run setup" to update it.');
      }
      const finished: number[] = [];
      for (const item of batch.items) {
        if (await this.#replay(item)) finished.push(item.id);
      }
      if (finished.length) {
        await this.#call('/_edge/ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: finished }) });
      }
      done += finished.length;
      this.#queued = Math.max(0, batch.remaining + batch.items.length - finished.length);
      // Items that failed stay queued, so stop here and try them again next time.
      if (finished.length < batch.items.length) {
        this.#drained = false;
        return done;
      }
      if (batch.remaining === 0) {
        this.#drained = true;
        this.#queued = 0;
        this.#pulledAt = this.#clock();
        this.#lastOk = this.#pulledAt;
        return done;
      }
    }
    this.#drained = false;
    return done;
  }

  /** True when the item is dealt with and may leave the queue. */
  async #replay(item: QueuedItem): Promise<boolean> {
    // What the owner's iPhone passed on to the Worker. The Worker checked the phone's key, and only this computer may read the queue.
    if (item.path === '/hooks/phone/incoming' && item.method === 'POST') {
      try {
        const input = JSON.parse(Buffer.from(item.body, 'base64').toString('utf8')) as { from?: unknown; body?: unknown; replied?: unknown };
        await hearReply(this.#ctx, input);
        return true;
      } catch (error) {
        const tries = (this.#failures.get(item.id) ?? 0) + 1;
        this.#failures.set(item.id, tries);
        console.error(`CLOUDFLARE WORKER: could not apply a message from your iPhone (try ${tries}): ${(error as Error).message}`);
        if (tries < GIVE_UP_AFTER) return false;
        this.#failures.delete(item.id);
        return true;
      }
    }
    const headers: Record<string, string> = { ...item.headers, 'cf-connecting-ip': item.ip };
    // A form is only accepted from its own site, and the Worker has already checked that.
    if (item.method === 'POST') headers.origin = this.#config.publicOrigin;
    try {
      const response = await this.#app!(new Request(`${this.#config.publicOrigin}${item.path}`, {
        method: item.method, headers, body: item.method === 'GET' ? undefined : Buffer.from(item.body, 'base64'),
      }));
      // 4xx is an answer (a signature that does not match, a link that expired): no use retrying.
      if (response.status < 500) return true;
      throw new Error(`answered ${response.status}`);
    } catch (error) {
      const tries = (this.#failures.get(item.id) ?? 0) + 1;
      this.#failures.set(item.id, tries);
      console.error(`CLOUDFLARE WORKER: could not apply ${item.method} ${item.path.split('?')[0]} (try ${tries}): ${(error as Error).message}`);
      if (tries < GIVE_UP_AFTER) return false;
      this.#failures.delete(item.id);
      console.error('CLOUDFLARE WORKER: giving up on that one so the rest are not held back.');
      return true;
    }
  }

  /** Gives the Worker the short links when they change, and takes back the clicks it has counted. Only a Worker that knows them. */
  async syncLinks(): Promise<void> {
    if ((this.#workerVersion ?? 0) < EDGE_LINKS) return;
    const links = listLinks(this.#ctx.db).map((l) => ({ code: l.code, url: l.url }));
    const body = JSON.stringify({ links });
    const hash = createHash('sha256').update(body).digest('hex');
    if (this.#sent.get('links') !== hash) {
      await this.#call('/_edge/links', { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
      this.#sent.set('links', hash);
    }
    const counted = (await (await this.#call('/_edge/clicks')).json() as { clicks: Record<string, number> }).clicks;
    if (Object.keys(counted).length) {
      addClicks(this.#ctx.db, counted);
      await this.#call('/_edge/clicks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clicks: counted }) });
    }
  }

  async publishPages(): Promise<number> {
    const snapshot = await edgePages(this.#ctx);
    let changed = 0;
    // The chat widget, the websites that may use it, and the business's name, so the Worker can offer to take a message while this computer is off.
    const chat = (this.#workerVersion ?? 0) >= EDGE_CHAT
      ? {
        chat_js: widgetScript(), chat_business: getSettings(this.#ctx.db).businessName,
        chat_sites: JSON.stringify(listSites(this.#ctx.db).filter((s) => s.enabled).map((s) => ({ key: s.key, origins: s.origins, color: s.color, greeting: s.greeting }))),
      }
      : {};
    const meta = JSON.stringify({ open_text: snapshot.ready && snapshot.openText ? 1 : 0, open_email: snapshot.ready && snapshot.openEmail ? 1 : 0, language: snapshot.language, ...chat });
    if (this.#sent.get('meta') !== meta) {
      await this.#call('/_edge/meta', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: meta });
      this.#sent.set('meta', meta);
      changed++;
    }
    for (const page of snapshot.pages) {
      const body = JSON.stringify({ status: page.status, html: page.html, csp: page.csp });
      const hash = createHash('sha256').update(body).digest('hex');
      if (this.#sent.get(page.key) === hash) continue;
      await this.#call(`/_edge/page/${page.key}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
      this.#sent.set(page.key, hash);
      changed++;
    }
    this.#pagesAt = this.#clock();
    return changed;
  }

  /** Puts a picture where Twilio can fetch it. Kept three days, or longer for a send handed over ahead of time. */
  async publishPicture(name: string, data: Uint8Array, type: string, keepDays = 0): Promise<void> {
    const key = `${name}:${keepDays}`;
    if (!this.enabled || this.#media.has(key)) return;
    await this.#call(`/_edge/media/${name}`, {
      method: 'PUT', headers: { 'content-type': type, ...(keepDays > 3 ? { 'x-keep-days': String(keepDays) } : {}) }, body: data as BodyInit,
    });
    if (this.#media.size > 500) this.#media.clear();
    this.#media.add(key);
  }
}
