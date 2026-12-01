// SmartPost's public API. https://api.smartpostapp.com/docs/index.html
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { msg } from '../../shared/i18n/core.ts';

export class SocialError extends Error {
  /** rejected: refused. busy: try later. auth: the token is wrong. unknown: it may have worked. */
  outcome: 'rejected' | 'busy' | 'auth' | 'unknown';
  status: number;
  retryAfterMs: number;
  constructor(message: string, outcome: SocialError['outcome'], status = 0, retryAfterMs = 60_000) {
    super(message);
    this.outcome = outcome;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

type Json = Record<string, any>;

export interface RemotePost {
  id: number;
  content: string | null;
  postTime: string | null;
  destinations: Array<{ connectedAccountId: number; status: string; publishedUrl?: string | null; error?: string | null; errorCode?: string | null }>;
  mediaProcessing: Array<{ status: string; error?: string | null }>;
}

const isLocal = (url: URL) => ['127.0.0.1', 'localhost'].includes(url.hostname);

export class SmartPost {
  #token: string;
  base: string;

  constructor(token: string, base: string) {
    this.#token = token;
    this.base = base;
  }

  async #call(method: string, path: string, body?: unknown): Promise<any> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.base), {
        method,
        headers: { authorization: `Bearer ${this.#token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new SocialError(msg('SmartPost could not be reached.'), 'unknown');
    }
    const data = response.status === 204 ? {} : ((await response.json().catch(() => null)) as Json | null);
    if (response.ok && data) return data;
    const detail = String(data?.detail ?? data?.title ?? '').slice(0, 300);
    // Two whole sentences, so each can be translated.
    const answered = detail
      ? msg('SmartPost answered {status}. {detail}', { status: response.status, detail })
      : msg('SmartPost answered {status}.', { status: response.status });
    if (response.status === 401) throw new SocialError(msg('SmartPost refused the token. Check it, or make a new one.'), 'auth', 401);
    if (response.status === 403) throw new SocialError(msg('This SmartPost token cannot do that. It needs read and write access.'), 'auth', 403);
    if (response.status === 429) {
      const wait = Number(response.headers.get('retry-after'));
      throw new SocialError(msg('SmartPost’s limit is reached. Shoutfetti will wait.'), 'busy', 429, (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000);
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408) throw new SocialError(answered, 'rejected', response.status);
    throw new SocialError(answered, 'unknown', response.status);
  }

  usage(): Promise<{ plan: string; requestsUsed: number; requestsLimit: number; resetsAt: string }> {
    return this.#call('GET', '/v1/public/usage');
  }

  async accounts(): Promise<Array<{ id: number; name: string | null; accountType: string; needsReactivation: boolean; canPublish: boolean }>> {
    const data = await this.#call('GET', '/v1/public/social-accounts');
    if (!Array.isArray(data)) throw new SocialError(msg('SmartPost sent an unexpected answer.'), 'unknown');
    return data;
  }

  /** Sends one file's bytes to the address SmartPost gives. The token never goes to that address. */
  async upload(file: { path: string; name: string; mime: string; size: number }): Promise<string> {
    const grant = await this.#call('POST', '/v1/public/media/uploads', { filename: file.name, contentType: file.mime, size: file.size });
    if (typeof grant.url !== 'string' || typeof grant.mediaReference !== 'string') throw new SocialError(msg('SmartPost sent an unexpected answer.'), 'unknown');
    const target = new URL(grant.url);
    if (target.protocol !== 'https:' && !(isLocal(target) && isLocal(new URL(this.base)))) {
      throw new SocialError(msg('SmartPost gave an upload address that is not secure.'), 'rejected');
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(grant.headers ?? {})) {
      if (!/^authorization$/i.test(key)) headers[key] = String(value);
    }
    headers['content-length'] = String(file.size);
    let response: Response;
    try {
      response = await fetch(target, {
        method: 'PUT', headers, redirect: 'error', signal: AbortSignal.timeout(15 * 60_000),
        body: Readable.toWeb(createReadStream(file.path)) as ReadableStream, duplex: 'half',
      } as RequestInit);
    } catch {
      throw new SocialError(msg('The upload was interrupted.'), 'busy');
    }
    // "Precondition failed" means an earlier try already stored the file.
    if (!response.ok && response.status !== 412) {
      throw new SocialError(msg('The upload was refused ({status}).', { status: response.status }), response.status >= 500 ? 'busy' : 'rejected', response.status);
    }
    return grant.mediaReference;
  }

  /** There is no idempotency key: after an unclear answer, look for the post before doing anything. */
  async create(post: Json): Promise<number[]> {
    const data = await this.#call('POST', '/v1/public/posts', post);
    if (!Array.isArray(data.postIds) || !data.postIds.length) throw new SocialError(msg('SmartPost sent an unexpected answer.'), 'unknown');
    return data.postIds.map(Number);
  }

  get(id: number): Promise<RemotePost> {
    return this.#call('GET', `/v1/public/posts/${id}`);
  }

  async scheduled(): Promise<RemotePost[]> {
    const found: RemotePost[] = [];
    for (let page = 1; page <= 20; page++) {
      const data = await this.#call('GET', `/v1/public/posts?status=scheduled&page=${page}&page_size=50`);
      if (!Array.isArray(data.items)) throw new SocialError(msg('SmartPost sent an unexpected answer.'), 'unknown');
      found.push(...data.items);
      if (!data.items.length || found.length >= Number(data.totalCount ?? 0)) return found;
    }
    throw new SocialError(msg('There are too many scheduled posts to check.'), 'unknown');
  }

  replace(id: number, post: Json): Promise<unknown> {
    return this.#call('PUT', `/v1/public/posts/${id}`, post);
  }

  cancel(id: number): Promise<unknown> {
    return this.#call('DELETE', `/v1/public/posts/${id}`);
  }
}
