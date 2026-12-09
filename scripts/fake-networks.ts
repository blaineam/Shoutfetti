// A pretend LinkedIn, Pinterest and Threads on this computer, for tests. All three are paths on one server (/linkedin, /pinterest, /threads).
// They copy only the parts Shoutfetti uses, from each network's documentation. Passing against them does not prove the real services behave the same way.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_NETWORKS = {
  clientId: 'client-id-for-tests', clientSecret: 'client-secret-for-tests', code: 'good-code',
  linkedin: { sub: 'abc123', name: 'Fern Bakery' }, pinterest: { username: 'fernbakery', boards: [{ id: 'b1', name: 'Bread' }, { id: 'b2', name: 'Cakes' }] }, threads: { id: '777', username: 'fernbakery' },
};

export async function startFakeNetworks() {
  const state = {
    /** Tokens that work. */
    tokens: new Set<string>(),
    expiresIn: 5_184_000,
    /** LinkedIn gives refresh tokens only to some apps. */
    linkedinRefresh: false,
    pages: [] as Array<{ id: string; name: string }>,
    linkedinPosts: [] as Array<Record<string, any>>,
    linkedinUploads: [] as number[],
    pins: [] as Array<Record<string, any>>,
    pinMedia: [] as number[],
    threadsCalls: [] as Array<Record<string, string>>,
    threadsPosts: [] as string[],
    /** Answers the next call whose path contains `on` with this status. */
    faults: [] as Array<{ on: string; status: number }>,
    calls: [] as string[],
    scopes: [] as string[],
  };
  let origin = '';
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(request.url!, 'http://x');
    const path = url.pathname;
    state.calls.push(`${request.method} ${path}`);
    const send = (status: number, data: unknown, headers: Record<string, string> = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...headers }); response.end(JSON.stringify(data)); };
    const fault = state.faults.findIndex((f) => path.includes(f.on));
    if (fault >= 0) return send(state.faults.splice(fault, 1)[0]!.status, { message: 'A planned problem.' });
    const text = raw.toString('utf8');
    const fields = (): Record<string, string> => request.headers['content-type']?.includes('json') ? JSON.parse(text || '{}') : Object.fromEntries(new URLSearchParams(text));
    const bearer = (request.headers.authorization ?? '').replace('Bearer ', '');
    const issue = (extra: Record<string, unknown> = {}) => { const access = randomUUID(); state.tokens.add(access); return { access_token: access, expires_in: state.expiresIn, ...extra }; };
    const authed = (token: string) => state.tokens.has(token);

    // ---- LinkedIn ----
    if (path === '/linkedin/oauth/v2/accessToken') {
      const f = fields();
      if (f.client_secret !== FAKE_NETWORKS.clientSecret || (f.grant_type === 'authorization_code' && f.code !== FAKE_NETWORKS.code)) return send(400, { error_description: 'Bad credentials' });
      return send(200, issue(state.linkedinRefresh ? { refresh_token: 'li-refresh' } : {}));
    }
    if (path.startsWith('/linkedin/') && !authed(bearer)) return send(401, { message: 'Invalid access token' });
    if (path === '/linkedin/v2/userinfo') return send(200, { sub: FAKE_NETWORKS.linkedin.sub, name: FAKE_NETWORKS.linkedin.name });
    if (path === '/linkedin/rest/organizationAcls') return send(200, { elements: state.pages.map((p) => ({ organization: `urn:li:organization:${p.id}` })) });
    if (path.startsWith('/linkedin/rest/organizations/')) return send(200, { localizedName: state.pages.find((p) => p.id === path.split('/').pop())?.name });
    if (path === '/linkedin/rest/images' || path === '/linkedin/rest/videos') {
      const action = url.searchParams.get('action');
      const kind = path.endsWith('images') ? 'image' : 'video';
      if (action === 'initializeUpload') {
        const urn = `urn:li:${kind}:${randomUUID().slice(0, 8)}`;
        const size = Number((fields() as any).initializeUploadRequest?.fileSizeBytes ?? 1);
        return send(200, { value: kind === 'image' ? { uploadUrl: `${origin}/linkedin/upload/${urn}`, image: urn } : { video: urn, uploadToken: '', uploadInstructions: [{ uploadUrl: `${origin}/linkedin/upload/${urn}`, firstByte: 0, lastByte: size - 1 }] } });
      }
      return send(200, {});
    }
    if (path.startsWith('/linkedin/upload/')) { state.linkedinUploads.push(raw.length); return send(200, {}, { etag: `"etag${state.linkedinUploads.length}"` }); }
    if (path.startsWith('/linkedin/rest/videos/')) return send(200, { status: 'AVAILABLE' });
    if (path === '/linkedin/rest/posts') {
      const body = fields() as Record<string, any>;
      state.linkedinPosts.push(body);
      return send(201, {}, { 'x-restli-id': `urn:li:share:${state.linkedinPosts.length}` });
    }

    // ---- Pinterest ----
    if (path === '/pinterest/v5/oauth/token') {
      const f = fields();
      const basic = Buffer.from((request.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString();
      if (basic !== `${FAKE_NETWORKS.clientId}:${FAKE_NETWORKS.clientSecret}`) return send(401, { message: 'Bad client' });
      if (f.grant_type === 'authorization_code' && f.code !== FAKE_NETWORKS.code) return send(400, { message: 'Bad code' });
      if (f.grant_type === 'refresh_token' && f.refresh_token !== 'pin-refresh') return send(400, { message: 'Bad refresh' });
      return send(200, issue({ refresh_token: 'pin-refresh' }));
    }
    if (path === '/pinterest/upload') { state.pinMedia.push(raw.length); return send(204, {}); }
    if (path.startsWith('/pinterest/') && !authed(bearer)) return send(401, { message: 'Authentication failed' });
    if (path === '/pinterest/v5/user_account') return send(200, { username: FAKE_NETWORKS.pinterest.username });
    if (path === '/pinterest/v5/boards') return send(200, { items: FAKE_NETWORKS.pinterest.boards });
    if (path === '/pinterest/v5/media' && request.method === 'POST') return send(201, { media_id: 'm1', upload_url: `${origin}/pinterest/upload`, upload_parameters: { key: 'k' } });
    if (path.startsWith('/pinterest/v5/media/')) return send(200, { status: 'succeeded' });
    if (path === '/pinterest/v5/pins') { state.pins.push(JSON.parse(text)); return send(201, { id: `pin${state.pins.length}` }); }

    // ---- Threads ----
    if (path === '/threads/oauth/access_token') {
      const f = fields();
      if (f.client_secret !== FAKE_NETWORKS.clientSecret || f.code !== FAKE_NETWORKS.code) return send(400, { error: { message: 'Bad code' } });
      return send(200, { access_token: issue().access_token, user_id: FAKE_NETWORKS.threads.id });
    }
    if (path === '/threads/access_token') return send(200, issue());
    const token = url.searchParams.get('access_token') ?? fields().access_token ?? '';
    if (path === '/threads/refresh_access_token') return authed(token) ? send(200, issue()) : send(401, { error: { message: 'Expired' } });
    if (path.startsWith('/threads/') && !authed(token)) return send(401, { error: { message: 'Invalid token' } });
    if (path === '/threads/v1.0/me') return send(200, { id: FAKE_NETWORKS.threads.id, username: FAKE_NETWORKS.threads.username });
    if (path.endsWith('/threads_publish')) { state.threadsPosts.push(fields().creation_id!); return send(200, { id: `t${state.threadsPosts.length}` }); }
    if (path.endsWith('/threads')) { state.threadsCalls.push(fields()); return send(200, { id: `c${state.threadsCalls.length}` }); }
    if (/^\/threads\/v1\.0\/c\d+$/.test(path)) return send(200, { status: 'FINISHED' });
    if (/^\/threads\/v1\.0\/t\d+$/.test(path)) return send(200, { permalink: `https://www.threads.net/@fernbakery/post/${path.split('/').pop()}` });
    return send(404, { message: 'Not found' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: origin, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
