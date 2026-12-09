// A pretend X API on this computer, for tests. It copies only the parts Shoutfetti uses, from X's
// documentation. Passing against it does not prove that the real service behaves the same way.
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_X = { clientId: 'client-id-for-tests', clientSecret: 'client-secret-for-tests', code: 'good-code', user: { id: '4242', username: 'fernbakery', name: 'Fern Bakery' } };

export type XFault = { on: string; status: number; detail?: string } | { on: string; drop: true };

export async function startFakeX() {
  const calls: Array<{ method: string; path: string; fields: Record<string, string>; json: any; files: Array<{ name: string; size: number }>; auth: string }> = [];
  const faults: XFault[] = [];
  const state = {
    /** Who the next sign-in is: the default user, or another account. */
    user: FAKE_X.user as { id: string; username: string; name: string },
    /** The challenge each code was issued with, so the verifier can be checked. */
    codes: new Map<string, string>(),
    /** The access tokens that work, and the refresh tokens that work. */
    access: new Set<string>(),
    refresh: new Set<string>(),
    expiresIn: 7200,
    tweets: [] as Array<{ id: string; text: string; media: string[] }>,
    media: new Map<string, { bytes: number; appended: number; category: string; processing: number }>(),
    /** How many times processing says "in progress" before it is done. */
    processingPolls: 0,
    refreshes: 0,
  };
  let counter = 0;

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
    const files: Array<{ name: string; size: number }> = [];
    let json: any = null;
    if (type.startsWith('multipart/')) {
      const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
      for (const [key, value] of form) {
        if (typeof value === 'string') fields[key] = value;
        else files.push({ name: key, size: value.size });
      }
    } else if (type.startsWith('application/x-www-form-urlencoded')) {
      for (const [key, value] of new URLSearchParams(raw.toString())) fields[key] = value;
    } else if (type.startsWith('application/json') && raw.length) {
      json = JSON.parse(raw.toString());
    }
    const auth = String(request.headers.authorization ?? '');
    calls.push({ method: request.method!, path: url.pathname, fields, json, files, auth });
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    const faultIndex = faults.findIndex((f) => url.pathname.includes(f.on));
    if (faultIndex >= 0) {
      const fault = faults.splice(faultIndex, 1)[0]!;
      if ('drop' in fault) return request.socket.destroy();
      return send(fault.status, { title: 'Problem', detail: fault.detail ?? 'Problem' });
    }

    if (url.pathname === '/i/oauth2/authorize') {
      state.codes.set(FAKE_X.code, fields.code_challenge ?? '');
      response.writeHead(302, { location: `${fields.redirect_uri}?code=${FAKE_X.code}&state=${fields.state}` });
      return response.end();
    }
    if (url.pathname === '/2/oauth2/token') {
      const basic = `Basic ${Buffer.from(`${FAKE_X.clientId}:${FAKE_X.clientSecret}`).toString('base64')}`;
      if (auth !== basic) return send(401, { error: 'invalid_client' });
      const issue = () => {
        const access = `access-${randomUUID()}`;
        const refresh = `refresh-${randomUUID()}`;
        state.access.add(access);
        state.refresh.add(refresh);
        return send(200, { token_type: 'bearer', access_token: access, refresh_token: refresh, expires_in: state.expiresIn, scope: 'tweet.read tweet.write' });
      };
      if (fields.grant_type === 'authorization_code') {
        const challenge = state.codes.get(fields.code ?? '');
        // PKCE: the verifier must be the secret behind the challenge the login started with.
        if (!challenge || createHash('sha256').update(fields.code_verifier ?? '').digest('base64url') !== challenge) return send(400, { error: 'invalid_grant' });
        state.codes.delete(fields.code!);
        return issue();
      }
      if (fields.grant_type === 'refresh_token') {
        // A refresh token works once: the new one replaces it.
        if (!state.refresh.delete(fields.refresh_token ?? '')) return send(400, { error: 'invalid_grant' });
        state.refreshes++;
        return issue();
      }
      return send(400, { error: 'unsupported_grant_type' });
    }

    if (!auth.startsWith('Bearer ') || !state.access.has(auth.slice(7))) return send(401, { title: 'Unauthorized' });
    if (url.pathname === '/2/users/me') return send(200, { data: state.user });
    if (url.pathname === '/2/media/upload' && request.method === 'POST') {
      const id = `m${++counter}`;
      state.media.set(id, { bytes: files[0]?.size ?? 0, appended: 0, category: fields.media_category ?? '', processing: 0 });
      return send(200, { data: { id, media_key: `3_${id}` } });
    }
    if (url.pathname === '/2/media/upload/initialize') {
      const id = `v${++counter}`;
      state.media.set(id, { bytes: Number(json?.total_bytes ?? 0), appended: 0, category: json?.media_category ?? '', processing: 0 });
      return send(200, { data: { id } });
    }
    const piece = url.pathname.match(/^\/2\/media\/upload\/([^/]+)\/(append|finalize)$/);
    if (piece) {
      const media = state.media.get(piece[1]!);
      if (!media) return send(404, { title: 'Not found' });
      if (piece[2] === 'append') {
        media.appended += files[0]?.size ?? 0;
        return send(204, {});
      }
      if (media.appended !== media.bytes) return send(400, { detail: 'Wrong size' });
      return send(200, { data: { id: piece[1], processing_info: { state: state.processingPolls ? 'pending' : 'succeeded', check_after_secs: 1 } } });
    }
    if (url.pathname === '/2/media/upload' && request.method === 'GET') {
      const media = state.media.get(fields.media_id ?? '');
      if (!media) return send(404, { title: 'Not found' });
      media.processing++;
      return send(200, { data: { id: fields.media_id, processing_info: { state: media.processing > state.processingPolls ? 'succeeded' : 'in_progress', check_after_secs: 1 } } });
    }
    if (url.pathname === '/2/tweets') {
      const id = `19${++counter}000${counter}`;
      state.tweets.push({ id, text: json.text, media: json.media?.media_ids ?? [] });
      return send(201, { data: { id, text: json.text } });
    }
    return send(404, { title: 'Not found' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, calls, faults, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
