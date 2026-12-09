// The parts of Google's YouTube Data API (version 3) that Shoutfetti uses to upload a video and schedule it.
// Written from Google's documentation, and tried only against a stand-in so far.
//   https://developers.google.com/youtube/v3/docs/videos/insert
// A video is uploaded private with a publish time, so YouTube itself makes it public at the time, even if this computer is off.
// Projects that Google has not audited have every upload kept private, whatever the publish time says.
import { openAsBlob } from 'node:fs';
import { msg } from '../../shared/i18n/core.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;

// What Shoutfetti asks Google for. Uploading and reading is enough to post.
export const YOUTUBE_SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
// Taking a video back (moving or cancelling a post whose video is already on YouTube) needs the full "manage" scope.
// It is asked for only when the owner turns that on, because it is a wider permission.
export const YOUTUBE_SCOPES_TAKE_BACK = 'https://www.googleapis.com/auth/youtube';

export interface GoogleTokens {
  access: string;
  /** Google gives the refresh token once, and keeps it working. A later renewal may not send it again. */
  refresh: string;
  expiresAt: number;
}

function outcomeOf(status: number, data: Json | null): { outcome: SocialError['outcome']; message: string } {
  const error = data?.error;
  const reason = String(error?.errors?.[0]?.reason ?? error?.status ?? '');
  const detail = String(error?.message ?? data?.error_description ?? '').slice(0, 300);
  const answered = detail ? msg('YouTube answered {status}. {detail}', { status, detail }) : msg('YouTube answered {status}.', { status });
  if (status === 401 || data?.error === 'invalid_grant') return { outcome: 'auth', message: msg('Google no longer accepts this sign-in. Connect YouTube again. If your Google app is still in Testing, its sign-in ends after 7 days.') };
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') return { outcome: 'busy', message: msg('YouTube’s daily limit for uploads is used up. Shoutfetti will try again later.') };
  if (status === 429 || reason === 'rateLimitExceeded') return { outcome: 'busy', message: msg('YouTube’s limit is reached. Shoutfetti will wait.') };
  if (status === 403 && (reason === 'insufficientPermissions' || /insufficient authentication scopes/i.test(detail))) {
    return { outcome: 'rejected', message: msg('Shoutfetti cannot take this video back from YouTube with the access it has. Turn on “Let Shoutfetti take videos back” under YouTube and connect again, or change the video in YouTube Studio.') };
  }
  if (status === 403) return { outcome: 'rejected', message: answered };
  if (status >= 500) return { outcome: 'unknown', message: answered };
  return { outcome: 'rejected', message: answered };
}

export class YouTube {
  /** Where people sign in, trade a code for tokens, and call the API. One address in a test, three in real life. */
  authBase: string;
  tokenBase: string;
  apiBase: string;

  constructor(authBase = 'https://accounts.google.com', tokenBase = 'https://oauth2.googleapis.com', apiBase = 'https://www.googleapis.com') {
    this.authBase = authBase;
    this.tokenBase = tokenBase;
    this.apiBase = apiBase;
  }

  async #call(method: string, url: URL, token: string | null, body?: BodyInit, headers: Record<string, string> = {}, timeout = 30_000): Promise<{ data: Json; response: Response }> {
    let response: Response;
    let data: Json | null;
    try {
      // A redirect would carry the token somewhere else, so none are followed.
      response = await fetch(url, {
        method, body, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('YouTube could not be reached.'), 'unknown');
    }
    if (response.ok) return { data: data ?? {}, response };
    const found = outcomeOf(response.status, data);
    throw new SocialError(found.message, found.outcome, response.status, 30 * 60_000);
  }

  // ---- Signing in -----------------------------------------------------------------------------

  authorizeUrl(clientId: string, redirectUri: string, state: string, challenge: string, takeBack = false): string {
    const url = new URL('/o/oauth2/v2/auth', this.authBase);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: takeBack ? YOUTUBE_SCOPES_TAKE_BACK : YOUTUBE_SCOPES, state,
      code_challenge: challenge, code_challenge_method: 'S256',
      // Offline access, and the consent screen every time, so Google sends a refresh token.
      access_type: 'offline', prompt: 'consent',
    }).toString();
    return url.toString();
  }

  async token(clientId: string, secret: string, form: Record<string, string>, at: number, keepRefresh = ''): Promise<GoogleTokens> {
    const { data } = await this.#call('POST', new URL('/token', this.tokenBase), null,
      new URLSearchParams({ ...form, client_id: clientId, client_secret: secret }), { 'content-type': 'application/x-www-form-urlencoded' });
    const refresh = typeof data.refresh_token === 'string' ? data.refresh_token : keepRefresh;
    if (typeof data.access_token !== 'string' || !refresh) throw new SocialError(msg('YouTube sent an unexpected answer.'), 'unknown');
    return { access: data.access_token, refresh, expiresAt: at + (Number(data.expires_in) || 3600) * 1000 };
  }

  async channel(token: string): Promise<{ id: string; title: string }> {
    const { data } = await this.#call('GET', new URL('/youtube/v3/channels?part=snippet&mine=true', this.apiBase), token);
    const found = data.items?.[0];
    if (!found || typeof found.id !== 'string') throw new SocialError(msg('This Google account has no YouTube channel. Make one on YouTube first.'), 'rejected');
    return { id: found.id, title: String(found.snippet?.title ?? found.id) };
  }

  // ---- Uploading --------------------------------------------------------------------------------

  /** Asks YouTube for a place to send the video. Nothing exists on the channel yet. */
  async startUpload(token: string, file: { size: number; mime: string }, details: {
    title: string; description: string; categoryId: string; madeForKids: boolean; publishAt: number;
  }): Promise<string> {
    const body = JSON.stringify({
      snippet: { title: details.title, description: details.description, categoryId: details.categoryId },
      // Private until its time. YouTube makes it public itself at publishAt.
      status: { privacyStatus: 'private', publishAt: new Date(details.publishAt).toISOString(), selfDeclaredMadeForKids: details.madeForKids },
    });
    const { response } = await this.#call('POST', new URL('/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', this.apiBase), token, body, {
      'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(file.size), 'x-upload-content-type': file.mime,
    });
    const location = response.headers.get('location') ?? '';
    // The video goes only to a place on the API's own host.
    if (!location || new URL(location, this.apiBase).origin !== new URL(this.apiBase).origin) throw new SocialError(msg('YouTube sent an unexpected answer.'), 'unknown');
    return new URL(location, this.apiBase).toString();
  }

  /**
   * Sends the video, or what is left of it. If the connection breaks, asks how much arrived and carries on from there, so a long
   * upload is never started twice. Returns the video's number, or throws 'unknown' if it cannot be told whether it arrived.
   */
  async upload(session: string, token: string, file: { path: string; size: number; mime: string }): Promise<string> {
    let offset = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const blob = (await openAsBlob(file.path, { type: file.mime })).slice(offset);
        const { data } = await this.#call('PUT', new URL(session), token, blob, {
          'content-type': file.mime, 'content-range': `bytes ${offset}-${file.size - 1}/${file.size}`,
        }, 30 * 60_000);
        return this.#videoId(data);
      } catch (error) {
        if (error instanceof SocialError && error.outcome !== 'unknown') throw error;
        // Ask where it got to.
        const found = await this.#progress(session, token, file.size);
        if (found.id) return found.id;
        offset = found.offset;
      }
    }
    throw new SocialError(msg('The upload to YouTube did not finish.'), 'unknown');
  }

  async #progress(session: string, token: string, size: number): Promise<{ id: string | null; offset: number }> {
    let response: Response;
    try {
      response = await fetch(new URL(session), {
        // 308 here means "keep sending", not a redirect, so it is read as it is. No other redirect is followed.
        method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, 'content-range': `bytes */${size}` },
      });
    } catch {
      throw new SocialError(msg('YouTube could not be reached.'), 'unknown');
    }
    if (response.status === 308) {
      const range = response.headers.get('range')?.match(/bytes=0-(\d+)/);
      return { id: null, offset: range ? Number(range[1]) + 1 : 0 };
    }
    if (response.ok) return { id: this.#videoId((await response.json().catch(() => ({}))) as Json), offset: size };
    throw new SocialError(msg('YouTube could not be reached.'), 'unknown');
  }

  #videoId(data: Json): string {
    if (typeof data.id !== 'string' || !data.id) throw new SocialError(msg('YouTube sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  // ---- Afterwards -------------------------------------------------------------------------------

  async status(token: string, id: string): Promise<{ privacy: string; upload: string; failure: string }> {
    const { data } = await this.#call('GET', new URL(`/youtube/v3/videos?${new URLSearchParams({ part: 'status', id })}`, this.apiBase), token);
    const found = data.items?.[0];
    if (!found) throw new SocialError(msg('YouTube no longer has this video.'), 'rejected', 404);
    return { privacy: String(found.status?.privacyStatus ?? ''), upload: String(found.status?.uploadStatus ?? ''), failure: String(found.status?.failureReason ?? found.status?.rejectionReason ?? '') };
  }

  async remove(token: string, id: string): Promise<void> {
    await this.#call('DELETE', new URL(`/youtube/v3/videos?${new URLSearchParams({ id })}`, this.apiBase), token);
  }
}
