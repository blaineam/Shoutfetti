// LinkedIn, Pinterest and Threads: the parts of each network's published API that Shoutfetti uses to post straight to it.
// BETA. Written from each network's documentation and tried only against a pretend server, never a real account.
//   LinkedIn Posts API:   https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api
//   Pinterest API v5:     https://developers.pinterest.com/docs/api/v5/
//   Threads API:          https://developers.facebook.com/docs/threads/
import { openAsBlob, readFileSync } from 'node:fs';
import sharp from 'sharp';
import { msg } from '../../shared/i18n/core.ts';
import type { Config } from '../config.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;
export type NetworkKey = 'linkedin' | 'pinterest' | 'threads';
export type Sleep = (ms: number) => Promise<void>;

export const NETWORK_NAMES: Record<NetworkKey, string> = { linkedin: 'LinkedIn', pinterest: 'Pinterest', threads: 'Threads' };

/** Where each network lives. With a pretend server for tests, all three are paths on it. */
export function hosts(config: Config, key: NetworkKey): { api: string; auth: string; upload: string[] } {
  const test = config.networksApi;
  if (key === 'linkedin') return test ? { api: `${test}/linkedin`, auth: `${test}/linkedin`, upload: [new URL(test).host] } : { api: 'https://api.linkedin.com', auth: 'https://www.linkedin.com', upload: ['.linkedin.com', '.licdn.com'] };
  if (key === 'pinterest') return test ? { api: `${test}/pinterest`, auth: `${test}/pinterest`, upload: [new URL(test).host] } : { api: 'https://api.pinterest.com', auth: 'https://www.pinterest.com', upload: ['.amazonaws.com', '.pinterest.com', '.pinimg.com'] };
  return test ? { api: `${test}/threads`, auth: `${test}/threads`, upload: [] } : { api: 'https://graph.threads.net', auth: 'https://threads.net', upload: [] };
}

/** A file's address must be on the network's own upload host, or the file is never sent. */
function safeUpload(address: unknown, allowed: string[]): URL {
  let url: URL;
  try { url = new URL(String(address)); } catch { throw new SocialError(msg('The network sent an unexpected answer.'), 'unknown'); }
  const test = allowed.length === 1 && !allowed[0]!.startsWith('.');
  const ok = test ? url.host === allowed[0] : url.protocol === 'https:' && allowed.some((h) => url.hostname.endsWith(h));
  if (!ok) throw new SocialError(msg('The network sent an unexpected answer.'), 'unknown');
  return url;
}

export interface Tokens { access: string; refresh: string; expiresAt: number }

function outcomeOf(name: string, status: number, data: Json | null) {
  const detail = String(data?.message ?? data?.error_description ?? data?.error?.message ?? (typeof data?.error === 'string' ? data.error : '') ?? '').slice(0, 300);
  const answered = detail ? msg('{network} answered {status}. {detail}', { network: name, status, detail }) : msg('{network} answered {status}.', { network: name, status });
  if (status === 401) return { outcome: 'auth' as const, message: msg('{network} no longer accepts this sign-in. Connect {network} again.', { network: name }) };
  if (status === 429) return { outcome: 'busy' as const, message: msg('{network}’s limit is reached. Shoutfetti will wait.', { network: name }) };
  if (status >= 500) return { outcome: 'unknown' as const, message: answered };
  return { outcome: 'rejected' as const, message: answered };
}

/** One request, with errors in the network's name. Returns the answer and its headers. */
async function call(name: string, method: string, url: string | URL, token: string | null, body?: BodyInit, headers: Record<string, string> = {}, timeout = 60_000): Promise<{ data: Json; headers: Headers }> {
  let response: Response;
  let data: Json | null;
  try {
    // A redirect would carry the token somewhere else, so none are followed.
    response = await fetch(url, { method, body, redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    data = (await response.json().catch(() => null)) as Json | null;
  } catch {
    throw new SocialError(msg('{network} could not be reached.', { network: name }), 'unknown');
  }
  if (response.ok) return { data: data ?? {}, headers: response.headers };
  const found = outcomeOf(name, response.status, data);
  const wait = Number(response.headers.get('retry-after'));
  throw new SocialError(found.message, found.outcome, response.status, (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000);
}

const unexpected = (name: string) => new SocialError(msg('{network} sent an unexpected answer.', { network: name }), 'unknown');
const form = (v: Record<string, string>) => new URLSearchParams(v);
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const JSON_HEADERS = { 'content-type': 'application/json' };

// ---- LinkedIn -----------------------------------------------------------------------------------

export const LINKEDIN_LIMIT = 3000;
const LI = { 'linkedin-version': '202511', 'x-restli-protocol-version': '2.0.0' };

/** LinkedIn reads some characters in a post as formatting, so each is escaped to stay as typed. */
export const linkedinText = (text: string) => text.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);

export class LinkedIn {
  config: Config;
  constructor(config: Config) { this.config = config; }
  get #h() { return hosts(this.config, 'linkedin'); }

  authorizeUrl(clientId: string, redirect: string, state: string, pages: boolean): string {
    const scope = ['openid', 'profile', 'w_member_social', ...(pages ? ['w_organization_social', 'r_organization_admin'] : [])].join(' ');
    return `${this.#h.auth}/oauth/v2/authorization?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, state, scope })}`;
  }

  async token(clientId: string, secret: string, fields: Record<string, string>, at: number): Promise<Tokens> {
    const { data } = await call('LinkedIn', 'POST', `${this.#h.auth}/oauth/v2/accessToken`, null, form({ ...fields, client_id: clientId, client_secret: secret }), FORM);
    if (typeof data.access_token !== 'string') throw unexpected('LinkedIn');
    return { access: data.access_token, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : '', expiresAt: at + (Number(data.expires_in) || 5_184_000) * 1000 };
  }

  async me(token: string): Promise<{ id: string; name: string }> {
    const { data } = await call('LinkedIn', 'GET', `${this.#h.api}/v2/userinfo`, token);
    if (typeof data.sub !== 'string') throw unexpected('LinkedIn');
    return { id: data.sub, name: String(data.name ?? data.sub) };
  }

  /** Pages the person administers. Only works when LinkedIn approved the page scopes for this app. */
  async pages(token: string): Promise<Array<{ id: string; name: string }>> {
    const list = await call('LinkedIn', 'GET', `${this.#h.api}/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`, token, undefined, LI);
    const out: Array<{ id: string; name: string }> = [];
    for (const e of (list.data.elements as Json[] | undefined) ?? []) {
      const id = String(e.organization ?? '').split(':').pop() ?? '';
      if (!/^\d+$/.test(id)) continue;
      const org = await call('LinkedIn', 'GET', `${this.#h.api}/rest/organizations/${id}`, token, undefined, LI).catch(() => null);
      out.push({ id, name: String(org?.data.localizedName ?? `Page ${id}`) });
    }
    return out;
  }

  async #image(token: string, owner: string, path: string): Promise<string> {
    const init = await call('LinkedIn', 'POST', `${this.#h.api}/rest/images?action=initializeUpload`, token, JSON.stringify({ initializeUploadRequest: { owner } }), { ...LI, ...JSON_HEADERS });
    const value = init.data.value;
    if (!value?.uploadUrl || !value.image) throw unexpected('LinkedIn');
    await call('LinkedIn', 'PUT', safeUpload(value.uploadUrl, this.#h.upload), token, new Uint8Array(readFileSync(path)), {}, 5 * 60_000);
    return String(value.image);
  }

  async #video(token: string, owner: string, file: { path: string; size: number }, sleep: Sleep): Promise<string> {
    const init = await call('LinkedIn', 'POST', `${this.#h.api}/rest/videos?action=initializeUpload`, token,
      JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: file.size, uploadCaptions: false, uploadThumbnail: false } }), { ...LI, ...JSON_HEADERS });
    const value = init.data.value;
    if (!value?.video || !Array.isArray(value.uploadInstructions)) throw unexpected('LinkedIn');
    const bytes = readFileSync(file.path);
    const parts: string[] = [];
    for (const part of value.uploadInstructions as Json[]) {
      const sent = await call('LinkedIn', 'PUT', safeUpload(part.uploadUrl, this.#h.upload), token, new Uint8Array(bytes.subarray(Number(part.firstByte), Number(part.lastByte) + 1)), { 'content-type': 'application/octet-stream' }, 10 * 60_000);
      parts.push(sent.headers.get('etag') ?? '');
    }
    await call('LinkedIn', 'POST', `${this.#h.api}/rest/videos?action=finalizeUpload`, token,
      JSON.stringify({ finalizeUploadRequest: { video: value.video, uploadToken: value.uploadToken ?? '', uploadedPartIds: parts } }), { ...LI, ...JSON_HEADERS });
    for (let tries = 0; tries < 30; tries++) {
      const state = await call('LinkedIn', 'GET', `${this.#h.api}/rest/videos/${encodeURIComponent(value.video)}`, token, undefined, LI);
      if (state.data.status === 'AVAILABLE') return String(value.video);
      if (state.data.status === 'PROCESSING_FAILED') throw new SocialError(msg('LinkedIn could not process the video.'), 'rejected');
      await sleep(5000);
    }
    throw new SocialError(msg('LinkedIn is taking too long to process the video.'), 'unknown');
  }

  /** Uploads what is attached. Only files waiting at LinkedIn, so doing it again after a crash does no harm. */
  async upload(token: string, owner: string, files: Array<{ path: string; kind: string; size: number }>, sleep: Sleep): Promise<{ kind: 'video' | 'images'; ids: string[] }> {
    if (files[0]?.kind === 'video') return { kind: 'video', ids: [await this.#video(token, owner, files[0], sleep)] };
    const ids: string[] = [];
    for (const f of files) ids.push(await this.#image(token, owner, f.path));
    return { kind: 'images', ids };
  }

  /** Not safe to repeat: a second call posts it again. Returns the post's number. */
  async post(token: string, author: string, text: string, media: { kind: 'video' | 'images'; ids: string[] } | null): Promise<string> {
    const body: Json = {
      author, commentary: linkedinText(text), visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    };
    if (media?.kind === 'video') body.content = { media: { id: media.ids[0] } };
    else if (media && media.ids.length === 1) body.content = { media: { id: media.ids[0] } };
    else if (media) body.content = { multiImage: { images: media.ids.map((id) => ({ id, altText: '' })) } };
    const { headers } = await call('LinkedIn', 'POST', `${this.#h.api}/rest/posts`, token, JSON.stringify(body), { ...LI, ...JSON_HEADERS });
    const id = headers.get('x-restli-id');
    if (!id) throw unexpected('LinkedIn');
    return id;
  }
}

// ---- Pinterest ----------------------------------------------------------------------------------

export const PINTEREST_LIMIT = 800;

export class Pinterest {
  config: Config;
  constructor(config: Config) { this.config = config; }
  get #h() { return hosts(this.config, 'pinterest'); }

  authorizeUrl(clientId: string, redirect: string, state: string): string {
    return `${this.#h.auth}/oauth/?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'boards:read,pins:read,pins:write', state })}`;
  }

  async token(clientId: string, secret: string, fields: Record<string, string>, at: number): Promise<Tokens> {
    const { data } = await call('Pinterest', 'POST', `${this.#h.api}/v5/oauth/token`, null, form(fields),
      { ...FORM, authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}` });
    if (typeof data.access_token !== 'string') throw unexpected('Pinterest');
    return { access: data.access_token, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : '', expiresAt: at + (Number(data.expires_in) || 2_592_000) * 1000 };
  }

  async me(token: string): Promise<{ id: string; name: string }> {
    const { data } = await call('Pinterest', 'GET', `${this.#h.api}/v5/user_account`, token);
    if (typeof data.username !== 'string') throw unexpected('Pinterest');
    return { id: data.username, name: data.username };
  }

  async boards(token: string): Promise<Array<{ id: string; name: string }>> {
    const { data } = await call('Pinterest', 'GET', `${this.#h.api}/v5/boards?page_size=100`, token);
    return ((data.items as Json[] | undefined) ?? []).map((b) => ({ id: String(b.id), name: String(b.name ?? b.id) }));
  }

  async #cover(path: string): Promise<{ content_type: string; data: string }> {
    const out = await sharp(readFileSync(path)).rotate().flatten({ background: '#ffffff' }).resize({ width: 2000, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    return { content_type: 'image/jpeg', data: out.toString('base64') };
  }

  async #video(token: string, file: { path: string; name: string; mime: string }, sleep: Sleep): Promise<string> {
    const { data } = await call('Pinterest', 'POST', `${this.#h.api}/v5/media`, token, JSON.stringify({ media_type: 'video' }), JSON_HEADERS);
    if (!data.media_id || !data.upload_url) throw unexpected('Pinterest');
    const body = new FormData();
    for (const [k, v] of Object.entries((data.upload_parameters as Json | undefined) ?? {})) body.set(k, String(v));
    body.set('file', await openAsBlob(file.path, { type: file.mime }), file.name);
    await call('Pinterest', 'POST', safeUpload(data.upload_url, this.#h.upload), null, body, {}, 10 * 60_000);
    for (let tries = 0; tries < 40; tries++) {
      const state = await call('Pinterest', 'GET', `${this.#h.api}/v5/media/${encodeURIComponent(String(data.media_id))}`, token);
      if (state.data.status === 'succeeded') return String(data.media_id);
      if (state.data.status === 'failed') throw new SocialError(msg('Pinterest could not process the video.'), 'rejected');
      await sleep(5000);
    }
    throw new SocialError(msg('Pinterest is taking too long to process the video.'), 'unknown');
  }

  /** Not safe to repeat: a second call makes another pin. Returns the pin's number. */
  async pin(token: string, input: { board: string; title: string; description: string; link?: string; files: Array<{ path: string; name: string; mime: string; kind: string }> }, sleep: Sleep): Promise<string> {
    const body: Json = { board_id: input.board, title: input.title, description: input.description };
    if (input.link) body.link = input.link;
    const first = input.files[0]!;
    if (first.kind === 'video') body.media_source = { source_type: 'video_id', media_id: await this.#video(token, first, sleep), cover_image_key_frame_time: 0 };
    else if (input.files.length === 1) body.media_source = { source_type: 'image_base64', ...(await this.#cover(first.path)) };
    else body.media_source = { source_type: 'multiple_image_base64', items: await Promise.all(input.files.map(async (f) => ({ ...(await this.#cover(f.path)), title: input.title }))) };
    return this.#send(token, body);
  }

  async #send(token: string, body: Json): Promise<string> {
    const { data } = await call('Pinterest', 'POST', `${this.#h.api}/v5/pins`, token, JSON.stringify(body), JSON_HEADERS, 5 * 60_000);
    if (!data.id) throw unexpected('Pinterest');
    return String(data.id);
  }
}

// ---- Threads ------------------------------------------------------------------------------------

export const THREADS_LIMIT = 500;

export class Threads {
  config: Config;
  constructor(config: Config) { this.config = config; }
  get #h() { return hosts(this.config, 'threads'); }

  authorizeUrl(clientId: string, redirect: string, state: string): string {
    return `${this.#h.auth}/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope: 'threads_basic,threads_content_publish', response_type: 'code', state })}`;
  }

  /** Trades the code for a short-lived token, and that for one that lasts 60 days. */
  async token(clientId: string, secret: string, code: string, redirect: string, at: number): Promise<Tokens & { userId: string }> {
    const short = await call('Threads', 'POST', `${this.#h.api}/oauth/access_token`, null, form({ client_id: clientId, client_secret: secret, grant_type: 'authorization_code', redirect_uri: redirect, code }), FORM);
    if (typeof short.data.access_token !== 'string') throw unexpected('Threads');
    const long = await call('Threads', 'GET', `${this.#h.api}/access_token?${new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: secret, access_token: short.data.access_token })}`, null);
    if (typeof long.data.access_token !== 'string') throw unexpected('Threads');
    return { access: long.data.access_token, refresh: '', expiresAt: at + (Number(long.data.expires_in) || 5_184_000) * 1000, userId: String(short.data.user_id ?? '') };
  }

  async renew(access: string, at: number): Promise<Tokens> {
    const { data } = await call('Threads', 'GET', `${this.#h.api}/refresh_access_token?${new URLSearchParams({ grant_type: 'th_refresh_token', access_token: access })}`, null);
    if (typeof data.access_token !== 'string') throw unexpected('Threads');
    return { access: data.access_token, refresh: '', expiresAt: at + (Number(data.expires_in) || 5_184_000) * 1000 };
  }

  async me(token: string): Promise<{ id: string; name: string }> {
    const { data } = await call('Threads', 'GET', `${this.#h.api}/v1.0/me?${new URLSearchParams({ fields: 'id,username', access_token: token })}`, null);
    if (typeof data.id !== 'string') throw unexpected('Threads');
    return { id: data.id, name: `@${data.username ?? data.id}` };
  }

  async #container(user: string, token: string, fields: Record<string, string>): Promise<string> {
    const { data } = await call('Threads', 'POST', `${this.#h.api}/v1.0/${encodeURIComponent(user)}/threads`, null, form({ ...fields, access_token: token }), FORM);
    if (typeof data.id !== 'string') throw unexpected('Threads');
    return data.id;
  }

  async #wait(id: string, token: string, sleep: Sleep): Promise<void> {
    for (let tries = 0; tries < 36; tries++) {
      const { data } = await call('Threads', 'GET', `${this.#h.api}/v1.0/${encodeURIComponent(id)}?${new URLSearchParams({ fields: 'status,error_message', access_token: token })}`, null);
      if (data.status === 'FINISHED') return;
      if (data.status === 'ERROR' || data.status === 'EXPIRED') throw new SocialError(msg('Threads could not process the picture or video.'), 'rejected');
      await sleep(5000);
    }
    throw new SocialError(msg('Threads is still processing a video. Shoutfetti will try again.'), 'busy');
  }

  /** Makes the container(s) for a post and waits until Threads has them ready. Safe to repeat: nothing is shown yet. */
  async prepare(user: string, token: string, text: string, media: Array<{ kind: 'image' | 'video'; url: string }>, sleep: Sleep): Promise<string> {
    const one = (m: { kind: string; url: string }, extra: Record<string, string>) => m.kind === 'video' ? { media_type: 'VIDEO', video_url: m.url, ...extra } : { media_type: 'IMAGE', image_url: m.url, ...extra };
    let id: string;
    if (!media.length) id = await this.#container(user, token, { media_type: 'TEXT', text });
    else if (media.length === 1) id = await this.#container(user, token, { ...one(media[0]!, {}), text });
    else {
      const children: string[] = [];
      for (const m of media) {
        const child = await this.#container(user, token, one(m, { is_carousel_item: 'true' }));
        await this.#wait(child, token, sleep);
        children.push(child);
      }
      id = await this.#container(user, token, { media_type: 'CAROUSEL', children: children.join(','), text });
    }
    await this.#wait(id, token, sleep);
    return id;
  }

  /** Not safe to repeat: a second call posts it again. Returns the link to the post. */
  async publish(user: string, token: string, container: string): Promise<string> {
    const { data } = await call('Threads', 'POST', `${this.#h.api}/v1.0/${encodeURIComponent(user)}/threads_publish`, null, form({ creation_id: container, access_token: token }), FORM);
    if (typeof data.id !== 'string') throw unexpected('Threads');
    const link = await call('Threads', 'GET', `${this.#h.api}/v1.0/${encodeURIComponent(data.id)}?${new URLSearchParams({ fields: 'permalink', access_token: token })}`, null).catch(() => null);
    return String(link?.data.permalink ?? `https://www.threads.net/t/${data.id}`);
  }
}
