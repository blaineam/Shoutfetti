// The parts of X's API (version 2) that Shoutfetti uses to post straight to X.
// Written from X's documentation, and tried only against a stand-in so far. Posting costs money per post
// (billed by X to the developer account), so nothing here posts anything that was not approved.
//   https://docs.x.com/x-api/posts/creation-of-a-post
//   https://docs.x.com/x-api/media/upload-media
import { createHash, randomBytes } from 'node:crypto';
import { openAsBlob, readFileSync } from 'node:fs';
import { msg } from '../../shared/i18n/core.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;

export const X_SCOPES = 'tweet.read tweet.write users.read media.write offline.access';
const CHUNK = 4 * 1024 * 1024;

export interface XTokens {
  access: string;
  refresh: string;
  /** Milliseconds since 1970 at which the access token stops working. */
  expiresAt: number;
}

/** The two values PKCE needs: a secret kept here, and its fingerprint given to X. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function outcomeOf(status: number, data: Json | null): { outcome: SocialError['outcome']; message: string; retryAfterMs?: number } {
  const detail = String(data?.detail ?? data?.error_description ?? data?.title ?? '').slice(0, 300);
  const answered = detail ? msg('X answered {status}. {detail}', { status, detail }) : msg('X answered {status}.', { status });
  if (status === 401) return { outcome: 'auth', message: msg('X no longer accepts this sign-in. Connect X again.') };
  // X bills each post to the developer account. Without credit it refuses, and waiting does not help.
  if (status === 402) return { outcome: 'rejected', message: msg('X says the developer account has no credit left. Add credit in the X developer portal.') };
  if (status === 429) return { outcome: 'busy', message: msg('X’s limit is reached. Shoutfetti will wait.') };
  if (status >= 500) return { outcome: 'unknown', message: answered };
  return { outcome: 'rejected', message: answered };
}

export class X {
  base: string;
  authorizeBase: string;

  constructor(base = 'https://api.x.com', authorizeBase = 'https://x.com') {
    this.base = base;
    this.authorizeBase = authorizeBase;
  }

  async #call(method: string, path: string, token: string | null, body?: BodyInit, headers: Record<string, string> = {}, timeout = 30_000): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      // A redirect would carry the token somewhere else, so none are followed.
      response = await fetch(new URL(path, this.base), {
        method, body, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('X could not be reached.'), 'unknown');
    }
    if (response.ok && data) return data;
    // 204 and similar: nothing to read, and nothing wrong.
    if (response.ok) return {};
    const found = outcomeOf(response.status, data);
    const wait = Number(response.headers.get('retry-after'));
    throw new SocialError(found.message, found.outcome, response.status, (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000);
  }

  // ---- Signing in -----------------------------------------------------------------------------

  authorizeUrl(clientId: string, redirectUri: string, state: string, challenge: string): string {
    const url = new URL('/i/oauth2/authorize', this.authorizeBase);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: X_SCOPES, state,
      code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  /** Trades the code, or a refresh token, for tokens. A new refresh token replaces the old, which then stops working. */
  async token(clientId: string, secret: string, form: Record<string, string>, at: number): Promise<XTokens> {
    const data = await this.#call('POST', '/2/oauth2/token', null, new URLSearchParams({ ...form, client_id: clientId }), {
      'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
    });
    if (typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') throw new SocialError(msg('X sent an unexpected answer.'), 'unknown');
    return { access: data.access_token, refresh: data.refresh_token, expiresAt: at + (Number(data.expires_in) || 7200) * 1000 };
  }

  async me(token: string): Promise<{ id: string; username: string; name: string }> {
    const data = await this.#call('GET', '/2/users/me', token);
    const user = data.data;
    if (!user || typeof user.id !== 'string' || typeof user.username !== 'string') throw new SocialError(msg('X sent an unexpected answer.'), 'unknown');
    return { id: user.id, username: user.username, name: String(user.name ?? user.username) };
  }

  // ---- Media ------------------------------------------------------------------------------------

  /** Pictures and GIFs go up in one piece. Returns the media number. */
  async uploadSmall(token: string, file: { path: string; name: string; mime: string; kind: string }): Promise<string> {
    const form = new FormData();
    form.set('media', await openAsBlob(file.path, { type: file.mime }), file.name);
    form.set('media_type', file.mime);
    form.set('media_category', file.kind === 'gif' ? 'tweet_gif' : 'tweet_image');
    const data = await this.#call('POST', '/2/media/upload', token, form, {}, 120_000);
    return this.#mediaId(data);
  }

  /** Video goes up in pieces, and then X processes it. Returns the media number once it is ready to use. */
  async uploadVideo(token: string, file: { path: string; name: string; mime: string; size: number }, wait: (ms: number) => Promise<void>): Promise<string> {
    const start = await this.#call('POST', '/2/media/upload/initialize', token, JSON.stringify({ media_type: file.mime, total_bytes: file.size, media_category: 'tweet_video' }), { 'content-type': 'application/json' });
    const id = this.#mediaId(start);
    const bytes = readFileSync(file.path);
    for (let index = 0, offset = 0; offset < bytes.length; index++, offset += CHUNK) {
      const form = new FormData();
      form.set('media', new Blob([bytes.subarray(offset, offset + CHUNK)]), file.name);
      form.set('segment_index', String(index));
      await this.#call('POST', `/2/media/upload/${encodeURIComponent(id)}/append`, token, form, {}, 5 * 60_000);
    }
    let state = await this.#call('POST', `/2/media/upload/${encodeURIComponent(id)}/finalize`, token, undefined, {}, 60_000);
    for (let tries = 0; tries < 30; tries++) {
      const info = state.data?.processing_info;
      if (!info || info.state === 'succeeded') return id;
      if (info.state === 'failed') throw new SocialError(msg('X could not process the video.'), 'rejected');
      await wait(Math.min(30, Math.max(1, Number(info.check_after_secs) || 2)) * 1000);
      state = await this.#call('GET', `/2/media/upload?${new URLSearchParams({ command: 'STATUS', media_id: id })}`, token);
    }
    throw new SocialError(msg('X is taking too long to process the video.'), 'unknown');
  }

  #mediaId(data: Json): string {
    const id = data.data?.id ?? data.id;
    if (typeof id !== 'string' || !id) throw new SocialError(msg('X sent an unexpected answer.'), 'unknown');
    return id;
  }

  // ---- Posting ----------------------------------------------------------------------------------

  /** Not safe to repeat: a second call posts it again, and is billed again. */
  async post(token: string, text: string, mediaIds: string[]): Promise<string> {
    const body: Json = { text };
    if (mediaIds.length) body.media = { media_ids: mediaIds };
    const data = await this.#call('POST', '/2/tweets', token, JSON.stringify(body), { 'content-type': 'application/json' });
    const id = data.data?.id;
    if (typeof id !== 'string' || !id) throw new SocialError(msg('X sent an unexpected answer.'), 'unknown');
    return id;
  }
}
