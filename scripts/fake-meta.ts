// A pretend Meta Graph API on this computer, for tests. It copies only the parts Shoutfetti uses, from
// Meta's documentation. Passing against it does not prove that the real service behaves the same way.
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_META = { appId: '1234567890', appSecret: 'a'.repeat(32), code: 'good-code', user: 'USER-LONG-TOKEN' };
export const PAGE = { id: '1001', name: 'Fern Bakery', token: 'PAGE-TOKEN-1001', ig: { id: '17841400000001', username: 'fernbakery' } };

/** An Instagram professional account signed in to directly, with no Facebook Page. Its app is separate from the Meta app. */
export const FAKE_INSTAGRAM = { appId: '9876543210', appSecret: 'b'.repeat(32), code: 'ig-good-code', short: 'IG-SHORT', long: 'IG-LONG-TOKEN', renewed: 'IG-RENEWED-TOKEN' };
export const IG_USER = { id: '17841400000002', username: 'appsbyblaine' };

export type MetaFault = { on: string; status: number; code?: number; message?: string } | { on: string; drop: true };

export async function startFakeMeta() {
  const calls: Array<{ method: string; path: string; fields: Record<string, string>; files: Array<{ name: string; size: number }>; auth: string }> = [];
  const faults: MetaFault[] = [];
  let counter = 0;
  const state = {
    now: Date.now(),
    /** posts made on Facebook */
    posts: new Map<string, { scheduledFor: number; published: boolean; caption: string; fields: Record<string, string> }>(),
    containers: new Map<string, { fields: Record<string, string>; bytes: number; polls: number }>(),
    published: [] as Array<{ ig: string; container: string; id: string }>,
    deleted: [] as string[],
    /** How many times a container says "in progress" before it is ready. */
    processingPolls: 0,
    photoIds: new Set<string>(),
    stories: [] as Array<{ kind: 'photo' | 'video'; id: string; bytes: number }>,
    videoUploads: new Map<string, number>(),
    /** Answers a video Story's start with an upload address that is not Meta's. */
    foreignUpload: false,
    /** The token the directly signed-in Instagram account accepts now. Renewing swaps it. */
    igToken: FAKE_INSTAGRAM.long,
    /** The number of days Instagram says the long sign-in lasts. */
    igExpiresIn: 5_184_000,
    pages: [PAGE] as Array<typeof PAGE | { id: string; name: string; token: string; ig: null }>,
  };

  const read = (request: IncomingMessage) => new Promise<Buffer>((done) => {
    const chunks: Buffer[] = [];
    request.on('data', (c) => chunks.push(c));
    request.on('end', () => done(Buffer.concat(chunks)));
  });

  let origin = '';
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const raw = await read(request);
    const type = String(request.headers['content-type'] ?? '');
    const fields: Record<string, string> = Object.fromEntries(url.searchParams);
    const files: Array<{ name: string; size: number }> = [];
    if (type.startsWith('multipart/')) {
      const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
      for (const [key, value] of form) {
        if (typeof value === 'string') fields[key] = value;
        else files.push({ name: key, size: value.size });
      }
    } else if (type.startsWith('application/x-www-form-urlencoded')) {
      for (const [key, value] of new URLSearchParams(raw.toString())) fields[key] = value;
    }
    const auth = fields.access_token ?? String(request.headers.authorization ?? '').replace(/^OAuth /, '');
    const path = url.pathname.replace(/^\/v[\d.]+/, '');
    calls.push({ method: request.method!, path, fields, files, auth });
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const fail = (status: number, code: number, message = 'Problem') => json(status, { error: { message, type: 'OAuthException', code } });

    const faultIndex = faults.findIndex((f) => path.includes(f.on));
    if (faultIndex >= 0) {
      const fault = faults.splice(faultIndex, 1)[0]!;
      if ('drop' in fault) return request.socket.destroy();
      return fail(fault.status, fault.code ?? 1, fault.message);
    }

    // The page a person would see at Facebook: they say yes, and are sent back with a code.
    if (path.endsWith('/dialog/oauth')) {
      response.writeHead(302, { location: `${fields.redirect_uri}?code=${FAKE_META.code}&state=${fields.state}` });
      return response.end();
    }
    // Instagram Login: its own sign-in page, its own code exchange, its own long sign-in and its own renewal.
    if (path === '/oauth/authorize') {
      if (fields.client_id !== FAKE_INSTAGRAM.appId) return fail(400, 100, 'Invalid app');
      response.writeHead(302, { location: `${fields.redirect_uri}?code=${FAKE_INSTAGRAM.code}%23_&state=${fields.state}` });
      return response.end();
    }
    if (path === '/oauth/access_token' && fields.client_id === FAKE_INSTAGRAM.appId) {
      if (fields.client_secret !== FAKE_INSTAGRAM.appSecret) return json(400, { error_type: 'OAuthException', code: 400, error_message: 'Invalid client_secret' });
      if (fields.code !== FAKE_INSTAGRAM.code) return json(400, { error_type: 'OAuthException', code: 400, error_message: 'Invalid authorization code' });
      return json(200, { access_token: FAKE_INSTAGRAM.short, user_id: Number(IG_USER.id), permissions: 'instagram_business_basic,instagram_business_content_publish' });
    }
    if (path === '/access_token' && fields.grant_type === 'ig_exchange_token') {
      if (fields.client_secret !== FAKE_INSTAGRAM.appSecret || auth !== FAKE_INSTAGRAM.short) return fail(400, 190);
      return json(200, { access_token: FAKE_INSTAGRAM.long, token_type: 'bearer', expires_in: state.igExpiresIn });
    }
    if (path === '/refresh_access_token') {
      if (auth !== state.igToken) return fail(400, 190);
      state.igToken = FAKE_INSTAGRAM.renewed;
      return json(200, { access_token: FAKE_INSTAGRAM.renewed, token_type: 'bearer', expires_in: 5_184_000 });
    }
    if (path === '/me') {
      if (auth !== state.igToken) return fail(401, 190);
      return json(200, { user_id: IG_USER.id, username: IG_USER.username, id: IG_USER.id });
    }
    if (path === '/oauth/access_token') {
      if (fields.client_id !== FAKE_META.appId || fields.client_secret !== FAKE_META.appSecret) return fail(400, 101, 'Invalid app');
      if (fields.grant_type === 'fb_exchange_token') return fields.fb_exchange_token === 'SHORT' ? json(200, { access_token: FAKE_META.user }) : fail(400, 190);
      return fields.code === FAKE_META.code ? json(200, { access_token: 'SHORT' }) : fail(400, 100, 'Invalid code');
    }
    if (path === '/me/accounts') {
      if (auth !== FAKE_META.user) return fail(401, 190);
      return json(200, { data: state.pages.map((p) => ({ id: p.id, name: p.name, access_token: p.token, ...(p.ig ? { instagram_business_account: p.ig } : {}) })) });
    }
    const page = state.pages.find((p) => path.startsWith(`/${p.id}/`) || path === `/${p.id}`);
    if (page) {
      if (auth !== page.token) return fail(401, 190);
      const rest = path.slice(`/${page.id}`.length);
      if (!rest) return json(200, { id: page.id });
      const made = (kind: string) => `${page.id}_${kind}${++counter}`;
      const record = (id: string, caption = '') => {
        const scheduledFor = fields.scheduled_publish_time ? Number(fields.scheduled_publish_time) * 1000 : 0;
        state.posts.set(id, { scheduledFor, published: !scheduledFor && fields.published !== 'false', caption, fields });
      };
      if (rest === '/photos') {
        const id = `${++counter}0${counter}`;
        const post = `${page.id}_${id}`;
        if (fields.temporary === 'true') {
          state.posts.set(id, { scheduledFor: 0, published: false, caption: '', fields });
          return json(200, { id });
        }
        record(post, fields.caption);
        state.photoIds.add(id);
        return json(200, { id, post_id: post });
      }
      if (rest === '/photo_stories') {
        if (!state.photoIds.has(fields.photo_id ?? '')) return fail(400, 100, 'No such photo');
        const id = made('s');
        state.stories.push({ kind: 'photo', id, bytes: 0 });
        return json(200, { success: true, post_id: id });
      }
      if (rest === '/video_stories') {
        if (fields.upload_phase === 'start') {
          const video = `v${++counter}`;
          state.videoUploads.set(video, 0);
          return json(200, { video_id: video, upload_url: state.foreignUpload ? 'https://evil.example/upload' : `${origin}/video-upload/v23.0/${video}` });
        }
        if (fields.upload_phase === 'finish') {
          const bytes = state.videoUploads.get(fields.video_id ?? '');
          if (!bytes) return fail(400, 100, 'Nothing was uploaded');
          const id = made('s');
          state.stories.push({ kind: 'video', id, bytes });
          return json(200, { success: true, post_id: id });
        }
      }
      if (rest === '/feed') {
        const id = made('p');
        record(id, fields.message);
        return json(200, { id });
      }
      if (rest === '/videos') {
        const id = `${++counter}9${counter}`;
        record(id, fields.description);
        return json(200, { id });
      }
    }
    const owners = [
      ...state.pages.flatMap((p) => (p.ig ? [{ id: p.ig.id, token: p.token }] : [])),
      { id: IG_USER.id, token: state.igToken },
    ];
    const ig = owners.find((o) => path.startsWith(`/${o.id}/`));
    if (ig) {
      if (auth !== ig.token) return fail(401, 190);
      if (path.endsWith('/media')) {
        const id = `c${++counter}`;
        state.containers.set(id, { fields, bytes: 0, polls: 0 });
        return json(200, { id });
      }
      if (path.endsWith('/media_publish')) {
        const container = state.containers.get(fields.creation_id ?? '');
        if (!container) return fail(400, 100, 'No such container');
        const id = `m${++counter}`;
        state.published.push({ ig: ig.id, container: fields.creation_id!, id });
        return json(200, { id });
      }
    }
    if (path.startsWith('/video-upload/')) {
      const video = path.split('/').pop()!;
      if (!state.videoUploads.has(video)) return fail(404, 100);
      if (auth !== PAGE.token) return fail(401, 190);
      state.videoUploads.set(video, raw.length);
      return json(200, { success: true });
    }
    if (path.startsWith('/ig-api-upload/')) {
      const container = state.containers.get(path.split('/').pop()!);
      if (!container) return fail(404, 100);
      container.bytes = raw.length;
      return json(200, { success: true });
    }
    // Reading a post, a container, or a published item.
    const id = path.slice(1);
    if (request.method === 'DELETE') {
      if (!state.posts.delete(id)) return fail(404, 100, 'No such post');
      state.deleted.push(id);
      return json(200, { success: true });
    }
    const post = state.posts.get(id);
    if (post) {
      const live = post.published || (post.scheduledFor > 0 && post.scheduledFor <= state.now);
      return json(200, { id, is_published: live, permalink_url: `/${id.replace('_', '/posts/')}` });
    }
    const container = state.containers.get(id);
    if (container) {
      container.polls++;
      return json(200, { id, status_code: container.polls <= state.processingPolls ? 'IN_PROGRESS' : 'FINISHED' });
    }
    if (id.startsWith('m')) return json(200, { id, permalink: `https://www.instagram.com/p/${id}/` });
    return fail(404, 100, 'Unknown');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, calls, faults, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
