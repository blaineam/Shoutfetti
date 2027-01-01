// Talking to the Haven agent: a small program that runs as one of the owner's own Haven devices and posts to circles for them.
// The contract is docs/HAVEN-AGENT.md. Shoutfetti never holds Haven keys; it holds the agent's address and a token.
import { openAsBlob } from 'node:fs';
import { msg } from '../../shared/i18n/core.ts';
import { fetchNamed } from '../outbound.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;

export interface HavenCircle {
  id: string;
  name: string;
  members: number;
}

/** https, or plain http on this computer only: the token is never sent in the clear to anywhere else. */
export function cleanAgentUrl(input: unknown): string {
  let url: URL;
  try {
    url = new URL(String(input ?? '').trim());
  } catch {
    throw new SocialError(msg('That is not a web address. It starts with https://'), 'rejected');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new SocialError(msg('The Haven agent must be reached over https, or over http on this computer. Use a tunnel or tailscale serve for another machine.'), 'rejected');
  }
  if (url.username || url.password) throw new SocialError(msg('The Haven agent address must not contain a user name or password.'), 'rejected');
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

function outcomeOf(status: number, data: Json | null, retryAfter: number): { outcome: SocialError['outcome']; message: string; wait: number } {
  const code = String(data?.error ?? '');
  const words = String(data?.message ?? '').slice(0, 300);
  const answered = words ? msg('The Haven agent answered {status}. {detail}', { status, detail: words }) : msg('The Haven agent answered {status}.', { status });
  if (status === 401 || status === 403 || code === 'token') return { outcome: 'auth', message: msg('The Haven agent no longer accepts this token. Connect Haven again.'), wait: 0 };
  if (status === 429 || code === 'busy') return { outcome: 'busy', message: msg('The Haven agent is busy. Shoutfetti will wait.'), wait: retryAfter };
  if (status === 503 || code === 'offline') return { outcome: 'busy', message: msg('The Haven agent cannot reach the circle right now. Shoutfetti will try again.'), wait: Math.max(retryAfter, 300) };
  if (status === 404 || code === 'no_circle') return { outcome: 'rejected', message: msg('That Haven circle is no longer there, or this device left it.'), wait: 0 };
  if (status >= 500) return { outcome: 'unknown', message: answered, wait: 0 };
  return { outcome: 'rejected', message: answered, wait: 0 };
}

export class HavenAgent {
  base: string;
  #token: string;

  constructor(base: string, token: string) {
    this.base = base;
    this.#token = token;
  }

  async #call(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}, timeout = 30_000): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      // A redirect would carry the token somewhere else, so none are followed.
      response = await fetchNamed(`${this.base}${path}`, {
        method, body, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { authorization: `Bearer ${this.#token}`, accept: 'application/json', ...headers },
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('The Haven agent could not be reached.'), 'unknown');
    }
    if (response.ok && data) return data;
    const wait = Number(response.headers.get('retry-after'));
    const found = outcomeOf(response.status, data, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 60_000);
    throw new SocialError(found.message, found.outcome, response.status, found.wait || 60_000);
  }

  /** Who answers: the agent, speaking a version this app knows. */
  async hello(): Promise<{ device: string }> {
    const data = await this.#call('GET', '/v1/hello');
    if (data.agent !== 'haven-agent' || data.api !== 1) throw new SocialError(msg('That is not a Haven agent this version of Shoutfetti can use.'), 'rejected');
    return { device: String(data.device ?? '').slice(0, 80) };
  }

  async circles(): Promise<HavenCircle[]> {
    const data = await this.#call('GET', '/v1/circles');
    if (!Array.isArray(data.circles)) throw new SocialError(msg('The Haven agent sent an unexpected answer.'), 'unknown');
    return (data.circles as Json[]).filter((c) => typeof c.id === 'string' && c.id).map((c) => ({ id: String(c.id), name: String(c.name ?? c.id).slice(0, 80), members: Number(c.members) || 0 }));
  }

  /**
   * One post to one circle. The key makes it safe to send again after an unclear answer: the agent returns the first result and
   * never makes a second post. Returns the message's number.
   */
  async post(circleId: string, key: string, post: { text: string; file?: { path: string; name: string; mime: string } }): Promise<string> {
    const path = `/v1/circles/${encodeURIComponent(circleId)}/posts`;
    const headers = { 'idempotency-key': key };
    let data: Json;
    if (post.file) {
      const form = new FormData();
      form.set('text', post.text);
      form.set('media', await openAsBlob(post.file.path, { type: post.file.mime }), post.file.name);
      data = await this.#call('POST', path, form, headers, 10 * 60_000);
    } else {
      data = await this.#call('POST', path, JSON.stringify({ text: post.text }), { ...headers, 'content-type': 'application/json' });
    }
    if (typeof data.id !== 'string' || !data.id) throw new SocialError(msg('The Haven agent sent an unexpected answer.'), 'unknown');
    return data.id;
  }
}
