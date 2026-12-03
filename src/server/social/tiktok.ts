// The parts of TikTok's Content Posting API that Shoutfetti uses. Written from TikTok's documentation, and tried only
// against a stand-in so far.
//   https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
//   https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
// Two ways to post: "direct" (TikTok publishes it, but an app TikTok has not audited can only post private videos) and
// "draft" (TikTok sends it to the person's drafts and they tap Post in the TikTok app).
import { open } from 'node:fs/promises';
import { msg } from '../../shared/i18n/core.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;

export type TikTokVisibility = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';
export const VISIBILITIES: TikTokVisibility[] = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

export interface TikTokTokens {
  access: string;
  refresh: string;
  expiresAt: number;
  openId: string;
  scope: string;
}

const MB = 1024 * 1024;
/** Chunks are 5 to 64 MB, the last up to 128 MB; a file of 64 MB or less goes up in one piece. */
export function chunkPlan(size: number): { chunkSize: number; count: number } {
  if (size <= 64 * MB) return { chunkSize: size, count: 1 };
  return { chunkSize: 64 * MB, count: Math.floor(size / (64 * MB)) };
}

function outcomeOf(status: number, data: Json | null): { outcome: SocialError['outcome']; message: string } {
  const code = String(data?.error?.code ?? data?.error ?? '');
  const detail = String(data?.error?.message ?? data?.error_description ?? '').slice(0, 300);
  const answered = detail ? msg('TikTok answered {status}. {detail}', { status, detail }) : msg('TikTok answered {status}.', { status });
  if (['access_token_invalid', 'invalid_grant', 'scope_not_authorized', 'scope_permission_missed'].includes(code) || status === 401) {
    return { outcome: 'auth', message: msg('TikTok no longer accepts this sign-in. Connect TikTok again.') };
  }
  if (code === 'rate_limit_exceeded' || status === 429) return { outcome: 'busy', message: msg('TikTok’s limit is reached. Shoutfetti will wait.') };
  if (code === 'unaudited_client_can_only_post_to_private_accounts') {
    return { outcome: 'rejected', message: msg('TikTok has not audited this app, so it can only post to a private TikTok account, as a video only you can see. See the TikTok guide.') };
  }
  if (code === 'privacy_level_option_mismatch') return { outcome: 'rejected', message: msg('TikTok does not offer that choice of who can watch for this account. Choose another.') };
  if (code === 'spam_risk_too_many_posts' || code === 'spam_risk_user_banned_from_posting') {
    return { outcome: 'rejected', message: msg('TikTok says this account has posted too much, or may not post right now. Try again tomorrow.') };
  }
  if (status >= 500) return { outcome: 'unknown', message: answered };
  return { outcome: 'rejected', message: answered };
}

export class TikTok {
  base: string;
  authorizeBase: string;

  constructor(base = 'https://open.tiktokapis.com', authorizeBase = 'https://www.tiktok.com') {
    this.base = base;
    this.authorizeBase = authorizeBase;
  }

  async #call(method: string, path: string, token: string | null, body?: BodyInit, headers: Record<string, string> = {}): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      // A redirect would carry the token somewhere else, so none are followed.
      response = await fetch(new URL(path, this.base), {
        method, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('TikTok could not be reached.'), 'unknown');
    }
    // TikTok answers with an "error" object even on success: its code is "ok".
    const errorCode = data?.error?.code;
    if (response.ok && data && (errorCode === undefined || errorCode === 'ok')) return data;
    const found = outcomeOf(response.status, data);
    throw new SocialError(found.message, found.outcome, response.status, 30 * 60_000);
  }

  // ---- Signing in -----------------------------------------------------------------------------

  authorizeUrl(clientKey: string, redirectUri: string, state: string, scopes: string[]): string {
    const url = new URL('/v2/auth/authorize/', this.authorizeBase);
    url.search = new URLSearchParams({ client_key: clientKey, response_type: 'code', scope: scopes.join(','), redirect_uri: redirectUri, state }).toString();
    return url.toString();
  }

  /** Trades the code, or a refresh token, for tokens. Always keep the newest refresh token. */
  async token(clientKey: string, secret: string, form: Record<string, string>, at: number): Promise<TikTokTokens> {
    const data = await this.#call('POST', '/v2/oauth/token/', null, new URLSearchParams({ ...form, client_key: clientKey, client_secret: secret }), {
      'content-type': 'application/x-www-form-urlencoded', 'cache-control': 'no-cache',
    });
    const t = data.access_token !== undefined ? data : data.data;
    if (typeof t?.access_token !== 'string' || typeof t?.refresh_token !== 'string') throw new SocialError(msg('TikTok sent an unexpected answer.'), 'unknown');
    return { access: t.access_token, refresh: t.refresh_token, expiresAt: at + (Number(t.expires_in) || 86_400) * 1000, openId: String(t.open_id ?? ''), scope: String(t.scope ?? '') };
  }

  async me(token: string): Promise<{ openId: string; name: string }> {
    const data = await this.#call('GET', '/v2/user/info/?fields=open_id,display_name', token);
    const user = data.data?.user;
    if (typeof user?.open_id !== 'string') throw new SocialError(msg('TikTok sent an unexpected answer.'), 'unknown');
    return { openId: user.open_id, name: String(user.display_name ?? user.open_id) };
  }

  // ---- Posting ----------------------------------------------------------------------------------

  /** What this account may do right now: who can watch, and how long a video can be. Asked before every direct post. */
  async creatorInfo(token: string): Promise<{ nickname: string; visibilities: string[]; maxSeconds: number }> {
    const data = await this.#call('POST', '/v2/post/publish/creator_info/query/', token, '{}', { 'content-type': 'application/json; charset=UTF-8' });
    const c = data.data;
    if (!Array.isArray(c?.privacy_level_options)) throw new SocialError(msg('TikTok sent an unexpected answer.'), 'unknown');
    return { nickname: String(c.creator_nickname ?? ''), visibilities: c.privacy_level_options.map(String), maxSeconds: Number(c.max_video_post_duration_sec) || 600 };
  }

  /** Makes a place to send the video. Nothing is posted until the whole file has arrived. */
  async init(token: string, mode: 'direct' | 'draft', file: { size: number }, post: {
    title: string; visibility: string; comments: boolean; duet: boolean; stitch: boolean; ownBrand: boolean;
  }): Promise<{ publishId: string; uploadUrl: string; chunkSize: number; count: number }> {
    const plan = chunkPlan(file.size);
    const body: Json = { source_info: { source: 'FILE_UPLOAD', video_size: file.size, chunk_size: plan.chunkSize, total_chunk_count: plan.count } };
    if (mode === 'direct') {
      body.post_info = {
        title: post.title, privacy_level: post.visibility, disable_comment: !post.comments, disable_duet: !post.duet, disable_stitch: !post.stitch,
        ...(post.ownBrand ? { brand_organic_toggle: true } : {}),
      };
    }
    const path = mode === 'direct' ? '/v2/post/publish/video/init/' : '/v2/post/publish/inbox/video/init/';
    const data = await this.#call('POST', path, token, JSON.stringify(body), { 'content-type': 'application/json; charset=UTF-8' });
    const d = data.data;
    if (typeof d?.publish_id !== 'string' || typeof d?.upload_url !== 'string') throw new SocialError(msg('TikTok sent an unexpected answer.'), 'unknown');
    // The video goes only to TikTok's own upload address.
    const target = new URL(d.upload_url);
    const own = new URL(this.base).hostname;
    if (!(target.hostname === own || target.hostname.endsWith('.tiktokapis.com') || target.hostname.endsWith('.tiktokcdn.com') || target.hostname.endsWith('.tiktokv.com'))) {
      throw new SocialError(msg('TikTok sent an unexpected answer.'), 'unknown');
    }
    return { publishId: d.publish_id, uploadUrl: d.upload_url, chunkSize: plan.chunkSize, count: plan.count };
  }

  /** Sends the file piece by piece, trying each piece again if TikTok has a problem. Throws if it cannot be sent. */
  async upload(init: { uploadUrl: string; chunkSize: number; count: number }, file: { path: string; size: number; mime: string }): Promise<void> {
    const handle = await open(file.path, 'r');
    try {
      for (let index = 0; index < init.count; index++) {
        const start = index * init.chunkSize;
        const end = index === init.count - 1 ? file.size - 1 : start + init.chunkSize - 1;
        const buffer = Buffer.alloc(end - start + 1);
        await handle.read(buffer, 0, buffer.length, start);
        let lastError: SocialError | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const response = await fetch(init.uploadUrl, {
              method: 'PUT', body: buffer, redirect: 'error', signal: AbortSignal.timeout(10 * 60_000),
              // The length is added by the runtime. Setting it by hand as well can be refused as a duplicate on newer Node.
              headers: { 'content-type': file.mime, 'content-range': `bytes ${start}-${end}/${file.size}` },
            });
            // 206: more to come. 201: that was the last piece.
            if (response.status === 206 || response.status === 201 || response.status === 200) {
              lastError = null;
              break;
            }
            // A server problem is worth another try; anything else will not get better.
            lastError = new SocialError(msg('TikTok answered {status}.', { status: response.status }), response.status >= 500 ? 'unknown' : 'rejected', response.status);
            if (response.status < 500) break;
          } catch {
            lastError = new SocialError(msg('TikTok could not be reached.'), 'unknown');
          }
        }
        if (lastError) throw lastError;
      }
    } finally {
      await handle.close();
    }
  }

  async status(token: string, publishId: string): Promise<{ state: string; reason: string; postIds: string[] }> {
    const data = await this.#call('POST', '/v2/post/publish/status/fetch/', token, JSON.stringify({ publish_id: publishId }), { 'content-type': 'application/json; charset=UTF-8' });
    const d = data.data ?? {};
    return { state: String(d.status ?? ''), reason: String(d.fail_reason ?? ''), postIds: (Array.isArray(d.publicaly_available_post_id) ? d.publicaly_available_post_id : []).map(String) };
  }
}
