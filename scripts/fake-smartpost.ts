// A pretend SmartPost on this computer, for tests and for trying social posting without
// posting anything. It follows SmartPost's published API description. Passing against it does
// not prove that the real service behaves the same way.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export const FAKE_SMARTPOST_TOKEN = 'fake-smartpost-token';

export const FAKE_ACCOUNTS = [
  { id: 11, name: 'Sunny Side Studio', accountType: 'InstagramBusiness' },
  { id: 12, name: 'Sunny Side Studio', accountType: 'FacebookPage' },
  { id: 13, name: 'Sunny Side TV', accountType: 'YouTube' },
  { id: 14, name: '@sunnyside', accountType: 'TikTok' },
  { id: 15, name: '@sunnyside', accountType: 'Bluesky' },
].map((a) => ({ ...a, needsReactivation: false, canPublish: true }));

export type PostFault =
  /** Saves the post, then drops the connection without answering: the dangerous case. */
  | 'accept-then-hang-up'
  /** Drops the connection and saves nothing. */
  | 'hang-up'
  | 'reject'
  | 'busy';

interface Stored {
  id: number;
  content: string;
  postTime: string;
  media: string[];
  mediaUrls: string[];
  destinations: Array<{ connectedAccountId: number; accountType: string; name: string; status: string; publishedUrl: string | null; error: string | null }>;
  mediaProcessing: Array<{ url: string; status: string }>;
  sent: Record<string, any>;
}

export async function startFakeSmartPost(port = 0) {
  const state = {
    token: FAKE_SMARTPOST_TOKEN,
    accounts: structuredClone(FAKE_ACCOUNTS),
    posts: new Map<number, Stored>(),
    uploads: new Map<string, { filename: string; contentType: string; size: number; bytes: Buffer | null }>(),
    postFaults: [] as PostFault[],
    putFaults: [] as PostFault[],
    /** When on, a changed post gets a new number. */
    renumberOnChange: false,
    /** Refuses this many file reads, as an expired address would be. */
    expiredReads: 0,
    /** Runs while an upload or a new post is being handled, for testing changes made mid-send. */
    during: null as null | ((step: 'upload' | 'create') => void),
    uploadFaults: [] as number[],
    listDown: false,
    requests: [] as Array<{ method: string; path: string; authorized: boolean }>,
    creates: 0,
    next: 100,
  };
  let origin = '';

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, origin);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const authorized = request.headers.authorization === `Bearer ${state.token}`;
    state.requests.push({ method: request.method!, path: url.pathname, authorized: Boolean(request.headers.authorization) });
    const send = (status: number, data?: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(data === undefined ? '' : JSON.stringify(data));
    };

    if (url.pathname.startsWith('/upload/') && request.method === 'PUT') {
      const upload = state.uploads.get(url.pathname.slice(8));
      state.during?.('upload');
      const fault = state.uploadFaults.shift();
      if (fault) return send(fault, {});
      // The real upload address is signed storage: it refuses unexpected sign-ins and wrong sizes.
      if (request.headers.authorization) return send(400, { title: 'Unexpected Authorization header' });
      // A grant that carries its own length must not make the sender repeat it.
      if (!/^\d+$/.test(String(request.headers['content-length']))) return send(400, { title: 'Bad length' });
      if (!upload || raw.length !== upload.size || request.headers['x-upload-check'] !== 'yes') return send(400, { title: 'Bad upload' });
      if (upload.bytes) return send(412, {});
      upload.bytes = raw;
      return send(200, {});
    }
    if (url.pathname.startsWith('/upload/') && request.method === 'GET') {
      if (request.headers.authorization) return send(400, { title: 'Unexpected Authorization header' });
      if (state.expiredReads > 0) {
        state.expiredReads--;
        return send(403, {});
      }
      const stored = state.uploads.get(url.pathname.slice(8).replace(/\.\w+$/, ''));
      if (!stored?.bytes) return send(404, {});
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), stored.bytes.length - 1) : stored.bytes.length - 1;
      response.writeHead(range ? 206 : 200, {
        'content-type': stored.contentType, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
        ...(range ? { 'content-range': `bytes ${start}-${end}/${stored.bytes.length}` } : {}),
      });
      return void response.end(stored.bytes.subarray(start, end + 1));
    }
    if (!authorized) return send(401, { title: 'Unauthorized' });

    if (url.pathname === '/v1/public/usage') {
      return send(200, { plan: 'Pro', requestsUsed: state.requests.length, requestsLimit: 10_000, requestsRemaining: 10_000 - state.requests.length, resetsAt: '2030-01-01T00:00:00Z', requestsPerMinute: 60 });
    }
    if (url.pathname === '/v1/public/social-accounts') return send(200, state.accounts);
    if (url.pathname === '/v1/public/media/uploads' && request.method === 'POST') {
      const input = JSON.parse(raw.toString());
      const reference = `media-${state.next++}`;
      state.uploads.set(reference, { ...input, bytes: null });
      return send(200, { url: `${origin}/upload/${reference}`, headers: { 'Content-Type': input.contentType, 'Content-Length': String(input.size), 'If-None-Match': '*', 'x-upload-check': 'yes' }, mediaReference: reference, expiresAt: new Date(Date.now() + 900_000).toISOString() });
    }

    const one = url.pathname.match(/^\/v1\/public\/posts\/(\d+)$/);
    const check = (input: Record<string, any>) => {
      if (input.state !== 'scheduled' || !Array.isArray(input.destinations) || !input.destinations.length) return 'Invalid post';
      if ((input.media ?? []).some((m: string) => !state.uploads.get(m)?.bytes)) return 'Media was not uploaded';
      if (input.destinations.some((d: any) => !state.accounts.some((a) => a.id === d.userAccountId))) return 'Unknown account';
      return '';
    };
    const build = (id: number, input: Record<string, any>): Stored => ({
      id, content: input.content, postTime: input.scheduledAt, media: input.media ?? [], sent: input,
      // Real addresses end in the file's type.
      mediaUrls: (input.media ?? []).map((m: string) => `${origin}/upload/${m}${/\.\w+$/.exec(state.uploads.get(m)?.filename ?? '')?.[0] ?? ''}`),
      destinations: input.destinations.map((d: any) => {
        const account = state.accounts.find((a) => a.id === d.userAccountId)!;
        return { connectedAccountId: account.id, accountType: account.accountType, name: account.name, status: 'scheduled', publishedUrl: null, error: null };
      }),
      mediaProcessing: (input.media ?? []).map((m: string) => ({ url: `${origin}/upload/${m}`, status: 'ready' })),
    });
    if (url.pathname === '/v1/public/posts' && request.method === 'POST') {
      state.creates++;
      state.during?.('create');
      const fault = state.postFaults.shift();
      if (fault === 'hang-up') return void request.socket.destroy();
      if (fault === 'reject') return send(400, { title: 'Invalid', detail: 'The simulator refused this post.' });
      if (fault === 'busy') return send(429, { title: 'Too many requests' }, { 'retry-after': '600' });
      const input = JSON.parse(raw.toString());
      const problem = check(input);
      if (problem) return send(400, { detail: problem });
      const id = state.next++;
      state.posts.set(id, build(id, input));
      if (fault === 'accept-then-hang-up') return void request.socket.destroy();
      return send(201, { postIds: [id] });
    }
    if (url.pathname === '/v1/public/posts' && request.method === 'GET') {
      if (state.listDown) return send(503, {});
      const status = url.searchParams.get('status');
      const done = (p: Stored) => p.destinations.every((d) => d.status === 'published' || d.status === 'failed');
      const wanted = [...state.posts.values()].filter((p) => !status || (status === 'complete') === done(p));
      const page = Number(url.searchParams.get('page') ?? 1);
      const pageSize = Number(url.searchParams.get('page_size') ?? 20);
      return send(200, { items: wanted.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalCount: wanted.length });
    }
    if (one) {
      const post = state.posts.get(Number(one[1]));
      if (!post) return send(404, { title: 'Not found' });
      if (request.method === 'GET') return send(200, post);
      if (request.method === 'DELETE') {
        state.posts.delete(post.id);
        return send(204);
      }
      if (request.method === 'PUT') {
        const fault = state.putFaults.shift();
        if (fault === 'hang-up') return void request.socket.destroy();
        if (fault === 'reject') return send(409, { title: 'Conflict', detail: 'The simulator refused this change.' });
        if (fault === 'busy') return send(429, { title: 'Too many requests' }, { 'retry-after': '600' });
        const input = JSON.parse(raw.toString());
        const problem = check(input);
        if (problem) return send(400, { detail: problem });
        const id = state.renumberOnChange ? state.next++ : post.id;
        state.posts.delete(post.id);
        state.posts.set(id, build(id, input));
        if (fault === 'accept-then-hang-up') return void request.socket.destroy();
        return send(200, { postIds: [id] });
      }
    }
    return send(404, { title: 'Not found' });
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  return {
    state,
    url: origin,
    /** A post made in SmartPost itself, not through Shoutfetti. */
    addOutside(content: string, postTime: string, accountIds: number[], files: Array<{ type: string; extension: string; bytes: Buffer }> = []): number {
      const id = state.next++;
      const mediaUrls = files.map((file) => {
        const reference = `media-${state.next++}`;
        state.uploads.set(reference, { filename: `a.${file.extension}`, contentType: file.type, size: file.bytes.length, bytes: file.bytes });
        return `${origin}/upload/${reference}.${file.extension}`;
      });
      state.posts.set(id, {
        id, content, postTime, media: [], mediaUrls, mediaProcessing: [], sent: {},
        destinations: accountIds.map((accountId) => {
          const account = state.accounts.find((a) => a.id === accountId)!;
          return { connectedAccountId: account.id, accountType: account.accountType, name: account.name, status: 'scheduled', publishedUrl: null, error: null };
        }),
      });
      return id;
    },
    /** What the real service does when a post's time comes. */
    publish(id: number, failed: number[] = []) {
      for (const d of state.posts.get(id)!.destinations) {
        const bad = failed.includes(d.connectedAccountId);
        d.status = bad ? 'failed' : 'published';
        d.publishedUrl = bad ? null : `https://example.com/p/${id}-${d.connectedAccountId}`;
        d.error = bad ? 'The network refused it.' : null;
      }
    },
    close: () => new Promise<void>((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}

if (import.meta.main) {
  const fake = await startFakeSmartPost(8790);
  console.log(`Pretend SmartPost at ${fake.url}  (nothing is posted anywhere)`);
  console.log('First make the demo folder, once:  npm run demo');
  // Always the demo folder, so the pretend token never lands in real data.
  console.log(`Then start Shoutfetti with:  SHOUTFETTI_DATA="$HOME/.shoutfetti-demo" SHOUTFETTI_SMARTPOST_API=${fake.url} npm run serve`);
  console.log(`Then enter this token under Social:  ${FAKE_SMARTPOST_TOKEN}`);
  // Posts "publish" when their time comes.
  setInterval(() => {
    for (const post of fake.state.posts.values()) {
      if (Date.parse(post.postTime) <= Date.now() && post.destinations.some((d) => d.status === 'scheduled')) fake.publish(post.id);
    }
  }, 5000);
}
