// A pretend TikTok on this computer, for tests. It copies only the parts Shoutfetti uses, from TikTok's
// documentation. Passing against it does not prove that the real service behaves the same way.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_TT = { clientKey: 'fake_client_key_1', clientSecret: 'fake_client_secret_1', code: 'good-code', user: { open_id: 'open-id-4242', display_name: 'Fern Bakery' } };

export type TtFault = { on: string; status: number; code?: string; message?: string } | { on: string; drop: true };

export async function startFakeTikTok() {
  const calls: Array<{ method: string; path: string; json: any; fields: Record<string, string>; headers: Record<string, string>; bytes: number }> = [];
  const faults: TtFault[] = [];
  const state = {
    codes: new Set<string>(['good-code']),
    access: new Set<string>(),
    refresh: new Set<string>(),
    scope: 'user.info.basic,video.publish,video.upload',
    expiresIn: 86_400,
    refreshes: 0,
    visibilities: ['SELF_ONLY'] as string[],
    maxSeconds: 600,
    /** An app TikTok has not audited, trying to post to an account that is not private. */
    unaudited: false,
    uploads: new Map<string, { size: number; received: number; mode: 'direct' | 'draft'; post: any; pieces: number; done: boolean; polls: number }>(),
    /** How many times status says "processing" before it is done. */
    processingPolls: 0,
    failReason: '',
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
    calls.push({ method: request.method!, path: url.pathname, json, fields, headers: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k, String(v)])), bytes: raw.length });
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const ok = (data: unknown) => send(200, { data, error: { code: 'ok', message: '', log_id: randomUUID() } });
    const fail = (status: number, code: string, message = 'Problem') => send(status, { data: {}, error: { code, message, log_id: randomUUID() } });

    const faultIndex = faults.findIndex((f) => url.pathname.includes(f.on));
    if (faultIndex >= 0) {
      const fault = faults.splice(faultIndex, 1)[0]!;
      if ('drop' in fault) return request.socket.destroy();
      return fail(fault.status, fault.code ?? 'internal_error', fault.message);
    }

    if (url.pathname === '/v2/auth/authorize/') {
      state.codes.add('good-code');
      response.writeHead(302, { location: `${fields.redirect_uri}?code=good-code&state=${fields.state}` });
      return response.end();
    }
    if (url.pathname === '/v2/oauth/token/') {
      if (fields.client_key !== FAKE_TT.clientKey || fields.client_secret !== FAKE_TT.clientSecret) return send(401, { error: 'invalid_client' });
      const issue = () => {
        const access = `access-${randomUUID()}`;
        const refresh = `refresh-${randomUUID()}`;
        state.access.add(access);
        state.refresh.add(refresh);
        return send(200, { access_token: access, refresh_token: refresh, expires_in: state.expiresIn, refresh_expires_in: 31_536_000, open_id: FAKE_TT.user.open_id, scope: state.scope, token_type: 'Bearer' });
      };
      if (fields.grant_type === 'authorization_code') {
        if (!state.codes.delete(fields.code ?? '')) return send(400, { error: 'invalid_grant', error_description: 'Authorization code is expired or invalid' });
        return issue();
      }
      if (fields.grant_type === 'refresh_token') {
        // The old refresh token stops working once a new one is given.
        if (!state.refresh.delete(fields.refresh_token ?? '')) return send(400, { error: 'invalid_grant' });
        state.refreshes++;
        return issue();
      }
      return send(400, { error: 'unsupported_grant_type' });
    }

    // The upload address is a pre-signed place of its own, with no sign-in.
    const piece = url.pathname.match(/^\/upload\/(.+)$/);
    if (piece && request.method === 'PUT') {
      const upload = state.uploads.get(piece[1]!);
      if (!upload) return fail(404, 'not_found');
      const range = String(request.headers['content-range'] ?? '').match(/^bytes (\d+)-(\d+)\/(\d+)$/);
      if (!range || Number(range[1]) !== upload.received) return fail(416, 'range_mismatch');
      upload.received += raw.length;
      upload.pieces++;
      if (upload.received >= upload.size) {
        upload.done = true;
        return send(201, {});
      }
      return send(206, {});
    }

    const auth = String(request.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ') || !state.access.has(auth.slice(7))) return fail(401, 'access_token_invalid');
    if (url.pathname === '/v2/user/info/') return ok({ user: FAKE_TT.user });
    if (url.pathname === '/v2/post/publish/creator_info/query/') {
      return ok({ creator_nickname: FAKE_TT.user.display_name, privacy_level_options: state.visibilities, max_video_post_duration_sec: state.maxSeconds, comment_disabled: false, duet_disabled: false, stitch_disabled: false });
    }
    const init = url.pathname.match(/^\/v2\/post\/publish\/(video|inbox\/video)\/init\/$/);
    if (init) {
      const mode = init[1] === 'video' ? 'direct' : 'draft';
      if (mode === 'direct') {
        if (!state.scope.includes('video.publish')) return fail(403, 'scope_not_authorized');
        if (state.unaudited && json?.post_info?.privacy_level !== 'SELF_ONLY') return fail(403, 'unaudited_client_can_only_post_to_private_accounts');
        if (!state.visibilities.includes(json?.post_info?.privacy_level)) return fail(400, 'privacy_level_option_mismatch');
      } else if (!state.scope.includes('video.upload')) return fail(403, 'scope_not_authorized');
      const id = `p${++counter}`;
      state.uploads.set(id, { size: json.source_info.video_size, received: 0, mode, post: json.post_info ?? null, pieces: 0, done: false, polls: 0 });
      return ok({ publish_id: id, upload_url: `${origin}/upload/${id}` });
    }
    if (url.pathname === '/v2/post/publish/status/fetch/') {
      const upload = state.uploads.get(json?.publish_id);
      if (!upload) return fail(400, 'invalid_publish_id');
      upload.polls++;
      if (state.failReason) return ok({ status: 'FAILED', fail_reason: state.failReason });
      if (!upload.done) return ok({ status: 'PROCESSING_UPLOAD' });
      if (upload.polls <= state.processingPolls) return ok({ status: 'PROCESSING_DOWNLOAD' });
      return ok(upload.mode === 'draft' ? { status: 'SEND_TO_USER_INBOX' } : { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7000000000000000001'] });
    }
    return fail(404, 'not_found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, calls, faults, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
