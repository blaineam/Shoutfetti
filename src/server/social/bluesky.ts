// Bluesky's API (the AT Protocol) for posting straight to a Bluesky account, signed in with an app password.
//   https://docs.bsky.app/docs/api/com-atproto-server-create-session
//   https://docs.bsky.app/docs/api/com-atproto-repo-upload-blob
//   https://docs.bsky.app/docs/api/com-atproto-repo-create-record
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { msg } from '../../shared/i18n/core.ts';
import { SocialError } from './smartpost.ts';

type Json = Record<string, any>;

/** A Bluesky post can be this many characters (graphemes). */
export const BLUESKY_LIMIT = 300;
/** Bluesky refuses a picture bigger than this. */
const MAX_PICTURE = 950_000;

export interface BlueskySession { jwt: string; did: string; handle: string }

function outcomeOf(status: number, data: Json | null) {
  const detail = String(data?.message ?? data?.error ?? '').slice(0, 300);
  const answered = detail ? msg('Bluesky answered {status}. {detail}', { status, detail }) : msg('Bluesky answered {status}.', { status });
  if (status === 401 || data?.error === 'AuthenticationRequired' || data?.error === 'ExpiredToken') {
    return { outcome: 'auth' as const, message: msg('Bluesky no longer accepts this sign-in. Connect Bluesky again with a new app password.') };
  }
  if (status === 429) return { outcome: 'busy' as const, message: msg('Bluesky’s limit is reached. Shoutfetti will wait.') };
  if (status >= 500) return { outcome: 'unknown' as const, message: answered };
  return { outcome: 'rejected' as const, message: answered };
}

/** Where each link is in the text, in bytes, so Bluesky makes it a link. */
export function linkFacets(text: string): Array<Json> {
  const out: Array<Json> = [];
  const encoder = new TextEncoder();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g)) {
    const start = encoder.encode(text.slice(0, match.index)).length;
    out.push({
      index: { byteStart: start, byteEnd: start + encoder.encode(match[0]).length },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: match[0] }],
    });
  }
  return out;
}

/** A picture as a JPEG small enough for Bluesky. */
export async function forBluesky(path: string): Promise<Buffer> {
  let width = 2000;
  let out = await sharp(readFileSync(path)).rotate().flatten({ background: '#ffffff' }).resize({ width, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  for (let i = 0; out.length > MAX_PICTURE && i < 6; i++) {
    width = Math.round(width * 0.8);
    out = await sharp(out).resize({ width, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  }
  if (out.length > MAX_PICTURE) throw new SocialError(msg('This picture is too big for Bluesky.'), 'rejected');
  return out;
}

export class Bluesky {
  base: string;

  constructor(base = 'https://bsky.social') {
    this.base = base;
  }

  async #call(method: string, path: string, token: string | null, body?: BodyInit, headers: Record<string, string> = {}): Promise<Json> {
    let response: Response;
    let data: Json | null;
    try {
      response = await fetch(new URL(path, this.base), {
        method, body, redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      });
      data = (await response.json().catch(() => null)) as Json | null;
    } catch {
      throw new SocialError(msg('Bluesky could not be reached.'), 'unknown');
    }
    if (response.ok && data) return data;
    const found = outcomeOf(response.status, data);
    throw new SocialError(found.message, found.outcome, response.status);
  }

  async login(handle: string, appPassword: string): Promise<BlueskySession> {
    const data = await this.#call('POST', '/xrpc/com.atproto.server.createSession', null, JSON.stringify({ identifier: handle, password: appPassword }), { 'content-type': 'application/json' });
    if (typeof data.accessJwt !== 'string' || typeof data.did !== 'string') throw new SocialError(msg('Bluesky sent an unexpected answer.'), 'unknown');
    return { jwt: data.accessJwt, did: data.did, handle: String(data.handle ?? handle) };
  }

  async uploadPicture(session: BlueskySession, data: Buffer): Promise<Json> {
    const answer = await this.#call('POST', '/xrpc/com.atproto.repo.uploadBlob', session.jwt, new Uint8Array(data), { 'content-type': 'image/jpeg' });
    if (!answer.blob) throw new SocialError(msg('Bluesky sent an unexpected answer.'), 'unknown');
    return answer.blob;
  }

  /** Not safe to repeat: a second call posts it again. Returns the link to the post. */
  async post(session: BlueskySession, text: string, blobs: Json[]): Promise<string> {
    const record: Json = { $type: 'app.bsky.feed.post', text, createdAt: new Date().toISOString() };
    const facets = linkFacets(text);
    if (facets.length) record.facets = facets;
    if (blobs.length) record.embed = { $type: 'app.bsky.embed.images', images: blobs.map((image) => ({ image, alt: '' })) };
    const data = await this.#call('POST', '/xrpc/com.atproto.repo.createRecord', session.jwt,
      JSON.stringify({ repo: session.did, collection: 'app.bsky.feed.post', record }), { 'content-type': 'application/json' });
    const key = String(data.uri ?? '').split('/').pop();
    if (!key) throw new SocialError(msg('Bluesky sent an unexpected answer.'), 'unknown');
    return `https://bsky.app/profile/${session.handle}/post/${key}`;
  }
}
