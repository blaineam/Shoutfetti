// A pretend Haven agent on this computer, for tests. It follows docs/HAVEN-AGENT.md. Passing against it does not
// prove that the real agent behaves the same way.
import { createServer } from 'node:http';

export const FAKE_HAVEN = { token: 'haven-agent-token-0123456789', circles: [{ id: 'default', name: 'Family', members: 5 }, { id: 'c-7f3a', name: 'Shop regulars', members: 41 }] };

export type HavenFault = { on: string; status: number; error?: string; message?: string; retryAfter?: number } | { on: string; drop: true } | { on: string; lose: true };

export async function startFakeHaven() {
  const calls: Array<{ method: string; path: string; key: string; text: string; media: number; auth: string }> = [];
  const faults: HavenFault[] = [];
  const state = { token: FAKE_HAVEN.token, circles: [...FAKE_HAVEN.circles], api: 1, posts: [] as Array<{ circle: string; text: string; media: number; key: string }>, keys: new Map<string, string>() };
  let counter = 0;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(request.url!, 'http://localhost');
    const type = String(request.headers['content-type'] ?? '');
    const key = String(request.headers['idempotency-key'] ?? '');
    let text = '';
    let media = 0;
    if (type.startsWith('application/json') && raw.length) text = JSON.parse(raw.toString()).text ?? '';
    else if (type.startsWith('multipart/form-data')) {
      const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
      text = String(form.get('text') ?? '');
      const file = form.get('media');
      media = file instanceof File ? file.size : 0;
    }
    calls.push({ method: request.method!, path: url.pathname, key, text, media, auth: String(request.headers.authorization ?? '') });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(body));
    };
    const faultIndex = faults.findIndex((f) => url.pathname.includes(f.on));
    let lose = false;
    if (faultIndex >= 0) {
      const fault = faults.splice(faultIndex, 1)[0]!;
      if ('drop' in fault) return request.socket.destroy();
      if ('lose' in fault) lose = true;
      else return send(fault.status, { error: fault.error ?? 'error', message: fault.message ?? 'Problem' }, fault.retryAfter ? { 'retry-after': String(fault.retryAfter) } : {});
    }
    if (request.headers.authorization !== `Bearer ${state.token}`) return send(401, { error: 'token', message: 'Wrong token.' });
    if (url.pathname === '/v1/hello') return send(200, { agent: 'haven-agent', api: state.api, device: 'Fake agent', account: 'ab12cd34' });
    if (url.pathname === '/v1/circles') return send(200, { circles: state.circles });
    const match = /^\/v1\/circles\/([^/]+)\/posts$/.exec(url.pathname);
    if (match && request.method === 'POST') {
      const circle = decodeURIComponent(match[1]!);
      if (!key) return send(400, { error: 'key', message: 'An Idempotency-Key is required.' });
      if (!state.circles.some((c) => c.id === circle)) return send(404, { error: 'no_circle', message: 'No such circle.' });
      const seen = state.keys.get(key);
      if (seen) return send(200, { id: seen, created: false });
      const id = `m-${++counter}`;
      state.keys.set(key, id);
      state.posts.push({ circle, text, media, key });
      // The post was made, but the answer never arrives.
      if (lose) return request.socket.destroy();
      return send(201, { id, created: true });
    }
    return send(404, { error: 'not_found', message: 'Not found.' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, calls, faults, state, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}
