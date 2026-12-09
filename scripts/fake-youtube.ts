// A pretend Google sign-in and YouTube Data API on this computer, for tests. It copies only the parts Shoutfetti
// uses, from Google's documentation. Passing against it does not prove that the real service behaves the same way.
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_YT = { clientId: 'fake-client.apps.googleusercontent.com', clientSecret: 'fake-secret-for-tests', channel: { id: 'UCfernbakery01', title: 'Fern Bakery' } };

export type YtFault = { on: string; status: number; reason?: string; message?: string } | { on: string; drop: true };

export async function startFakeYoutube() {
  const calls: Array<{ method: string; path: string; fields: Record<string, string>; json: any; headers: Record<string, string> }> = [];
  const faults: YtFault[] = [];
  const state = {
    /** Which channel the sign-in belongs to. */
    channel: FAKE_YT.channel as { id: string; title: string },
    now: Date.now(),
    codes: new Map<string, string>(),
    access: new Set<string>(),
    refresh: new Set<string>(),
    /** Makes every refresh token stop working, as a Google app left in Testing does after 7 days. */
    revoked: false,
    /** A project Google has not audited: every video stays private. */
    locked: false,
    videos: new Map<string, { meta: any; bytes: number }>(),
    sessions: new Map<string, { size: number; received: number; meta: any; videoId: string }>(),
    deleted: [] as string[],
    /** Break the connection partway through the first upload. */
    dropFirstUpload: false,
    /** Finish the upload but lose the answer. */
    dropAnswer: false,
    foreignSession: false,
    refreshes: 0,
  };
  let counter = 0;
  let origin = '';

  const read = (request: IncomingMessage) => new Promise<Buffer>((done) => {
    const chunks: Buffer[] = [];
    request.on('data', (c) => chunks.push(c));
    request.on('end', () => done(Buffer.concat(chunks)));
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const raw = await read(request);
    const type = String(request.headers['content-type'] ?? '');
    const fields: Record<string, string> = Object.fromEntries(url.searchParams);
    let json: any = null;
    if (type.startsWith('application/x-www-form-urlencoded')) for (const [k, v] of new URLSearchParams(raw.toString())) fields[k] = v;
    else if (type.startsWith('application/json') && raw.length) json = JSON.parse(raw.toString());
    calls.push({ method: request.method!, path: url.pathname, fields, json, headers: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k, String(v)])) });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const fail = (status: number, reason = 'error', message = 'Problem') => send(status, { error: { code: status, message, errors: [{ reason }] } });

    const faultIndex = faults.findIndex((f) => url.pathname.includes(f.on));
    if (faultIndex >= 0) {
      const fault = faults.splice(faultIndex, 1)[0]!;
      if ('drop' in fault) return request.socket.destroy();
      return fail(fault.status, fault.reason, fault.message);
    }

    if (url.pathname === '/o/oauth2/v2/auth') {
      state.codes.set('good-code', fields.code_challenge ?? '');
      response.writeHead(302, { location: `${fields.redirect_uri}?code=good-code&state=${fields.state}` });
      return response.end();
    }
    if (url.pathname === '/token') {
      if (fields.client_id !== FAKE_YT.clientId || fields.client_secret !== FAKE_YT.clientSecret) return send(401, { error: 'invalid_client' });
      const access = `access-${randomUUID()}`;
      state.access.add(access);
      if (fields.grant_type === 'authorization_code') {
        const challenge = state.codes.get(fields.code ?? '');
        if (!challenge || createHash('sha256').update(fields.code_verifier ?? '').digest('base64url') !== challenge) return send(400, { error: 'invalid_grant' });
        state.codes.delete(fields.code!);
        const refresh = `refresh-${randomUUID()}`;
        state.refresh.add(refresh);
        return send(200, { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer' });
      }
      if (fields.grant_type === 'refresh_token') {
        if (state.revoked || !state.refresh.has(fields.refresh_token ?? '')) return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        state.refreshes++;
        // Google keeps the refresh token working and does not send it again.
        return send(200, { access_token: access, expires_in: 3600, token_type: 'Bearer' });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }

    const auth = String(request.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ') || !state.access.has(auth.slice(7))) return fail(401, 'authError', 'Invalid Credentials');
    if (url.pathname === '/youtube/v3/channels') return send(200, { items: [{ id: state.channel.id, snippet: { title: state.channel.title } }] });

    if (url.pathname === '/upload/youtube/v3/videos' && request.method === 'POST') {
      const session = `s${++counter}`;
      state.sessions.set(session, { size: Number(request.headers['x-upload-content-length']), received: 0, meta: json, videoId: `vid${counter}` });
      return send(200, {}, { location: state.foreignSession ? 'https://evil.example/upload' : `${origin}/upload/session/${session}` });
    }
    const upload = url.pathname.match(/^\/upload\/session\/(.+)$/);
    if (upload && request.method === 'PUT') {
      const session = state.sessions.get(upload[1]!);
      if (!session) return fail(404);
      const range = String(request.headers['content-range'] ?? '');
      const complete = () => {
        state.videos.set(session.videoId, { meta: session.meta, bytes: session.received });
        return { id: session.videoId, status: session.meta.status };
      };
      // "How much arrived?"
      if (range.startsWith('bytes */')) {
        if (session.received >= session.size) return send(200, complete());
        return session.received ? send(308, undefined, { range: `bytes=0-${session.received - 1}` }) : send(308, undefined);
      }
      const start = Number(range.match(/^bytes (\d+)-/)?.[1] ?? 0);
      if (state.dropFirstUpload) {
        state.dropFirstUpload = false;
        session.received = Math.floor(raw.length / 2) + start;
        return request.socket.destroy();
      }
      session.received = start + raw.length;
      const answer = complete();
      if (state.dropAnswer) {
        state.dropAnswer = false;
        return request.socket.destroy();
      }
      return send(200, answer);
    }
    if (url.pathname === '/youtube/v3/videos' && request.method === 'GET') {
      const video = state.videos.get(fields.id ?? '');
      if (!video) return send(200, { items: [] });
      const live = !state.locked && video.meta.status.privacyStatus === 'public';
      return send(200, { items: [{ id: fields.id, status: { privacyStatus: live ? 'public' : 'private', uploadStatus: 'processed' } }] });
    }
    if (url.pathname === '/youtube/v3/videos' && request.method === 'DELETE') {
      if (!state.videos.delete(fields.id ?? '')) return fail(404);
      state.deleted.push(fields.id!);
      return send(204, undefined);
    }
    return fail(404);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, calls, faults, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
