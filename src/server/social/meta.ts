// The parts of Meta's Graph API that Shoutfetti uses to post straight to Facebook Pages and Instagram.
// Written from Meta's documentation, and tried only against a stand-in so far.
//   https://developers.facebook.com/docs/pages-api/posts
//   https://developers.facebook.com/docs/instagram-platform/content-publishing
//   https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
import { openAsBlob } from 'node:fs';
import { msg } from '../../shared/i18n/core.ts';
import { SocialError } from './smartpost.ts';

/** Meta retires old versions about two years after release; bump this when one is retired. */
export const GRAPH_VERSION = 'v23.0';

type Json = Record<string, any>;

export interface MetaPage {
  id: string;
  name: string;
  /** A Page's own token. It does not expire when it came from a long-lived sign-in. */
  token: string;
  instagram: { id: string; username: string } | null;
}

/** An Instagram account signed in to directly ("Instagram Login"): no Facebook Page is involved. */
export interface InstagramLogin {
  id: string;
  username: string;
  token: string;
  /** When the token stops working unless it is refreshed, in milliseconds. */
  expiresAt: number;
}

/** What Meta's error numbers mean: refused, busy for now, a sign-in problem, or unclear. */
function outcomeOf(status: number, error: Json | undefined): { outcome: SocialError['outcome']; message: string } {
  const code = Number(error?.code ?? 0);
  const detail = String(error?.error_user_msg ?? error?.message ?? '').slice(0, 300);
  const answered = detail
    ? msg('Meta answered {status}. {detail}', { status, detail })
    : msg('Meta answered {status}.', { status });
  // 190: the token is no longer valid. 102: the session ended. 200 to 299: a permission is missing.
  if (code === 190 || code === 102 || (code >= 200 && code < 300) || status === 401) {
    return { outcome: 'auth', message: msg('Meta no longer accepts this sign-in. Connect Facebook and Instagram again.') };
  }
  // 4, 17, 32, 613: too many requests. 368: Meta has paused this account's posting for now.
  if ([4, 17, 32, 613].includes(code) || status === 429) return { outcome: 'busy', message: msg('Meta’s limit is reached. Shoutfetti will wait.') };
  // Instagram fetches the picture itself, and sometimes cannot reach it for a moment (a restart, a slow link). Nothing was posted, so asking again later is safe.
  const subcode = Number(error?.error_subcode ?? 0);
  if (code === 9004 || subcode === 2207052 || subcode === 2207003 || /could not be fetched|timed out/i.test(detail)) {
    return { outcome: 'unknown', message: msg('Instagram could not fetch the picture just now. Shoutfetti will try again.') };
  }
  if (code === 2 || code === 1 || status >= 500) return { outcome: 'unknown', message: answered };
  if (status >= 400) return { outcome: 'rejected', message: answered };
  return { outcome: 'unknown', message: answered };
}

export class Meta {
  base: string;
  /** Video is uploaded to its own address. */
  videoBase: string;
  /** Instagram's resumable upload address, used for Reels. */
  uploadBase: string;

  /** Where people say yes to Instagram Login, and where its first code is exchanged. */
  loginBase: string;
  tokenBase: string;

  constructor(
    base = 'https://graph.facebook.com', videoBase = 'https://graph-video.facebook.com', uploadBase = 'https://rupload.facebook.com',
    loginBase = 'https://www.instagram.com', tokenBase = 'https://api.instagram.com',
  ) {
    this.base = base;
    this.videoBase = videoBase;
    this.uploadBase = uploadBase;
    this.loginBase = loginBase;
    this.tokenBase = tokenBase;
  }

  async #call(method: string, url: URL, token: string | null, body?: URLSearchParams | FormData | Blob, timeout = 30_000, headers: Record<string, string> = {}): Promise<Json> {
    // The token goes where Meta expects it: in the address for a read, or in the form for a write.
    if (token) {
      if (body instanceof FormData || body instanceof URLSearchParams) body.set('access_token', token);
      else if (!body) url.searchParams.set('access_token', token);
    }
    let response: Response;
    let data: Json | null;
    try {
      // A redirect would carry the token somewhere else, so none are followed.
      response = await fetch(url, { method, body, headers, redirect: 'error', signal: AbortSignal.timeout(timeout) });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('Meta could not be reached.'), 'unknown');
    }
    if (response.ok && data && !data.error) return data;
    // The code exchange at Instagram answers with a flat error rather than an error object.
    const flat = typeof data?.error_message === 'string' ? { message: data.error_message, code: Number(data.code ?? 0) } : undefined;
    const found = outcomeOf(response.status, data?.error ?? flat);
    throw new SocialError(found.message, found.outcome, response.status);
  }

  #url(path: string, params: Record<string, string> = {}, base = this.base): URL {
    const url = new URL(`/${GRAPH_VERSION}/${path.replace(/^\//, '')}`, base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  #form(fields: Record<string, string | undefined>): URLSearchParams {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== '') form.set(key, value);
    return form;
  }

  // ---- Signing in -----------------------------------------------------------------------------

  /** The address people are sent to, to say yes. */
  loginUrl(appId: string, redirectUri: string, state: string): string {
    const url = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
    if (this.base !== 'https://graph.facebook.com') url.href = `${this.base}/${GRAPH_VERSION}/dialog/oauth`;
    url.search = new URLSearchParams({
      client_id: appId, redirect_uri: redirectUri, state, response_type: 'code',
      scope: 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management',
    }).toString();
    return url.toString();
  }

  /** The code from the sign-in becomes a long-lived sign-in, and that gives each Page a token of its own. */
  async signIn(appId: string, secret: string, redirectUri: string, code: string): Promise<string> {
    const short = await this.#call('GET', this.#url('oauth/access_token', { client_id: appId, client_secret: secret, redirect_uri: redirectUri, code }), null);
    if (typeof short.access_token !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    const long = await this.#call('GET', this.#url('oauth/access_token', {
      grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: short.access_token,
    }), null);
    if (typeof long.access_token !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return long.access_token;
  }

  async pages(userToken: string): Promise<MetaPage[]> {
    const found: MetaPage[] = [];
    let url: URL | null = this.#url('me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100' });
    for (let page = 0; url && page < 5; page++) {
      const data: Json = await this.#call('GET', url, userToken);
      for (const p of Array.isArray(data.data) ? (data.data as Json[]) : []) {
        if (typeof p.id !== 'string' || typeof p.access_token !== 'string') continue;
        const ig = p.instagram_business_account;
        found.push({
          id: p.id, name: String(p.name ?? p.id), token: p.access_token,
          instagram: ig && typeof ig.id === 'string' ? { id: ig.id, username: String(ig.username ?? ig.id) } : null,
        });
      }
      // Only follows an address on the same server: the token is never sent anywhere else.
      const next = data.paging?.next;
      url = typeof next === 'string' && new URL(next).origin === new URL(this.base).origin ? new URL(next) : null;
    }
    return found;
  }

  // ---- Signing in as an Instagram account, with no Facebook Page ---------------------------------

  /** The address people are sent to, to say yes. Only an Instagram professional account can. */
  instagramLoginUrl(appId: string, redirectUri: string, state: string): string {
    const url = new URL('/oauth/authorize', this.loginBase);
    url.search = new URLSearchParams({
      client_id: appId, redirect_uri: redirectUri, state, response_type: 'code',
      scope: 'instagram_business_basic,instagram_business_content_publish',
    }).toString();
    return url.toString();
  }

  /** The code becomes a short sign-in, then one that lasts 60 days, then the account's name is read. */
  async instagramSignIn(appId: string, secret: string, redirectUri: string, code: string, now: number): Promise<InstagramLogin> {
    const first = await this.#call('POST', new URL('/oauth/access_token', this.tokenBase), null, new URLSearchParams({
      client_id: appId, client_secret: secret, grant_type: 'authorization_code', redirect_uri: redirectUri, code,
    }));
    // Instagram has answered both with the fields at the top and with them inside a list.
    const grant: Json = Array.isArray(first.data) ? (first.data[0] ?? {}) : first;
    if (typeof grant.access_token !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    const long = await this.#call('GET', this.#plain('access_token', { grant_type: 'ig_exchange_token', client_secret: secret }), grant.access_token);
    return this.#instagramAccount(long, now);
  }

  /** Keeps a token that lasts 60 days going for another 60. */
  async instagramRefresh(token: string, now: number): Promise<{ token: string; expiresAt: number }> {
    const data = await this.#call('GET', this.#plain('refresh_access_token', { grant_type: 'ig_refresh_token' }), token);
    if (typeof data.access_token !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return { token: data.access_token, expiresAt: now + (Number(data.expires_in) || 60 * 86_400) * 1000 };
  }

  /** Who a sign-in belongs to; also a cheap look that it still works. */
  async instagramMe(token: string): Promise<{ id: string; username: string }> {
    const data = await this.#call('GET', this.#url('me', { fields: 'user_id,username' }), token);
    const id = String(data.user_id ?? data.id ?? '');
    if (!/^\d+$/.test(id)) throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return { id, username: String(data.username ?? id) };
  }

  async #instagramAccount(long: Json, now: number): Promise<InstagramLogin> {
    if (typeof long.access_token !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    const who = await this.instagramMe(long.access_token);
    return { ...who, token: long.access_token, expiresAt: now + (Number(long.expires_in) || 60 * 86_400) * 1000 };
  }

  /** An address with no version in it, which is how Instagram's sign-in calls are made. */
  #plain(path: string, params: Record<string, string> = {}): URL {
    const url = new URL(`/${path}`, this.base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  /** A cheap look that the Page token still works. */
  async checkPage(pageId: string, token: string): Promise<void> {
    await this.#call('GET', this.#url(pageId, { fields: 'id' }), token);
  }

  // ---- Facebook Pages ---------------------------------------------------------------------------

  async #file(path: string, name: string, mime: string): Promise<Blob> {
    const blob = await openAsBlob(path, { type: mime });
    return Object.assign(blob, { name });
  }

  /** One picture, uploaded without being shown yet. Returns its number. */
  async facebookPhoto(pageId: string, token: string, file: { path: string; name: string; mime: string }, options: { caption?: string; hidden?: boolean; story?: boolean; scheduledAt?: number }): Promise<{ id: string; postId: string }> {
    const form = new FormData();
    form.set('source', await this.#file(file.path, file.name, file.mime), file.name);
    if (options.caption) form.set('caption', options.caption);
    if (options.hidden) {
      form.set('published', 'false');
      form.set('temporary', 'true');
    } else if (options.story) {
      // A Story's picture is put up unseen first, and the Story then makes it visible.
      form.set('published', 'false');
    } else if (options.scheduledAt) {
      form.set('published', 'false');
      form.set('scheduled_publish_time', String(Math.floor(options.scheduledAt / 1000)));
    }
    const data = await this.#call('POST', this.#url(`${pageId}/photos`), token, form, 120_000);
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return { id: data.id, postId: typeof data.post_id === 'string' ? data.post_id : data.id };
  }

  /** Words, with any pictures already uploaded, and optionally held by Facebook until its time. */
  async facebookFeed(pageId: string, token: string, options: { message: string; photoIds?: string[]; scheduledAt?: number }): Promise<string> {
    const form = this.#form({ message: options.message });
    (options.photoIds ?? []).forEach((id, i) => form.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
    if (options.scheduledAt) {
      form.set('published', 'false');
      form.set('scheduled_publish_time', String(Math.floor(options.scheduledAt / 1000)));
    }
    const data = await this.#call('POST', this.#url(`${pageId}/feed`), token, form);
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  async facebookVideo(pageId: string, token: string, file: { path: string; name: string; mime: string }, options: { description: string; scheduledAt?: number }): Promise<string> {
    const form = new FormData();
    form.set('source', await this.#file(file.path, file.name, file.mime), file.name);
    form.set('description', options.description);
    if (options.scheduledAt) {
      form.set('published', 'false');
      form.set('scheduled_publish_time', String(Math.floor(options.scheduledAt / 1000)));
    }
    const data = await this.#call('POST', this.#url(`${pageId}/videos`, {}, this.videoBase), token, form, 15 * 60_000);
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  async facebookStatus(id: string, token: string): Promise<{ published: boolean; url: string }> {
    const data = await this.#call('GET', this.#url(id, { fields: 'is_published,permalink_url' }), token);
    const link = String(data.permalink_url ?? '');
    return { published: data.is_published !== false, url: /^https:\/\//.test(link) ? link : link.startsWith('/') ? `https://www.facebook.com${link}` : '' };
  }

  async facebookDelete(id: string, token: string): Promise<void> {
    await this.#call('DELETE', this.#url(id), token);
  }

  /** Makes a picture put up with `story: true` into a Story. Not safe to repeat. */
  async facebookPhotoStory(pageId: string, token: string, photoId: string): Promise<string> {
    const data = await this.#call('POST', this.#url(`${pageId}/photo_stories`), token, this.#form({ photo_id: photoId }));
    return typeof data.post_id === 'string' ? data.post_id : String(data.id ?? photoId);
  }

  /** A video Story: Meta gives a place to send the file, then is told it has all arrived. Not safe to repeat once finished. */
  async facebookVideoStory(pageId: string, token: string, file: { path: string; size: number }): Promise<string> {
    const start = await this.#call('POST', this.#url(`${pageId}/video_stories`), token, this.#form({ upload_phase: 'start' }));
    if (typeof start.video_id !== 'string' || typeof start.upload_url !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    // The file, and the token, only ever go to Meta's own upload host.
    const target = new URL(start.upload_url);
    if (target.origin !== new URL(this.uploadBase).origin) throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    await this.#call('POST', target, null, await openAsBlob(file.path), 15 * 60_000, {
      authorization: `OAuth ${token}`, offset: '0', file_size: String(file.size), 'content-type': 'application/octet-stream',
    });
    return start.video_id;
  }

  async facebookVideoStoryFinish(pageId: string, token: string, videoId: string): Promise<string> {
    const data = await this.#call('POST', this.#url(`${pageId}/video_stories`), token, this.#form({ upload_phase: 'finish', video_id: videoId }));
    return typeof data.post_id === 'string' ? data.post_id : videoId;
  }

  // ---- Instagram --------------------------------------------------------------------------------

  async instagramImage(igId: string, token: string, options: { imageUrl: string; caption?: string; carouselItem?: boolean }): Promise<string> {
    const form = this.#form({ image_url: options.imageUrl, caption: options.carouselItem ? undefined : options.caption, is_carousel_item: options.carouselItem ? 'true' : undefined });
    const data = await this.#call('POST', this.#url(`${igId}/media`), token, form);
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  /** A Story is a container like any other, of the kind STORIES. A picture is fetched by Instagram; a video is sent in one piece. */
  async instagramStory(igId: string, token: string, source: { imageUrl: string } | { path: string; size: number }): Promise<string> {
    if ('imageUrl' in source) {
      const data = await this.#call('POST', this.#url(`${igId}/media`), token, this.#form({ media_type: 'STORIES', image_url: source.imageUrl }));
      if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
      return data.id;
    }
    return this.#resumable(igId, token, source, { media_type: 'STORIES' });
  }

  async instagramCarousel(igId: string, token: string, children: string[], caption: string): Promise<string> {
    const data = await this.#call('POST', this.#url(`${igId}/media`), token, this.#form({ media_type: 'CAROUSEL', children: children.join(','), caption }));
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  /** A video inside a carousel. It must finish processing before the carousel is made. */
  async instagramVideoItem(igId: string, token: string, file: { path: string; size: number }): Promise<string> {
    return this.#resumable(igId, token, file, { media_type: 'VIDEO', is_carousel_item: 'true' });
  }

  /** A Reel: Meta makes a place for it, and the file is sent there in one piece. */
  async instagramReel(igId: string, token: string, file: { path: string; size: number }, caption: string): Promise<string> {
    return this.#resumable(igId, token, file, { media_type: 'REELS', caption });
  }

  async #resumable(igId: string, token: string, file: { path: string; size: number }, fields: Record<string, string>): Promise<string> {
    const made = await this.#call('POST', this.#url(`${igId}/media`), token, this.#form({ ...fields, upload_type: 'resumable' }));
    if (typeof made.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    // Only an address on Meta's own upload host ever receives the file.
    const target = new URL(`/ig-api-upload/${GRAPH_VERSION}/${made.id}`, this.uploadBase);
    await this.#call('POST', target, null, await openAsBlob(file.path), 15 * 60_000, {
      authorization: `OAuth ${token}`, offset: '0', file_size: String(file.size), 'content-type': 'application/octet-stream',
    });
    return made.id;
  }

  async instagramStatus(containerId: string, token: string): Promise<'ready' | 'working' | 'failed'> {
    const data = await this.#call('GET', this.#url(containerId, { fields: 'status_code' }), token);
    const code = String(data.status_code ?? '');
    return code === 'FINISHED' || code === 'PUBLISHED' ? 'ready' : code === 'ERROR' || code === 'EXPIRED' ? 'failed' : 'working';
  }

  /** Not safe to repeat: a second call may post it again. */
  async instagramPublish(igId: string, token: string, containerId: string): Promise<string> {
    const data = await this.#call('POST', this.#url(`${igId}/media_publish`), token, this.#form({ creation_id: containerId }));
    if (typeof data.id !== 'string') throw new SocialError(msg('Meta sent an unexpected answer.'), 'unknown');
    return data.id;
  }

  async instagramLink(mediaId: string, token: string): Promise<string> {
    const data = await this.#call('GET', this.#url(mediaId, { fields: 'permalink' }), token);
    return /^https:\/\//.test(String(data.permalink ?? '')) ? String(data.permalink) : '';
  }
}
