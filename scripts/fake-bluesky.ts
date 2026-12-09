// A pretend Bluesky (AT Protocol) server on this computer, for tests. It copies only the parts Shoutfetti uses.
// Passing against it does not prove that the real service behaves the same way.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_BSKY = { handle: 'fern.bsky.social', did: 'did:plc:fernbakery', password: 'abcd-efgh-ijkl-mnop' };

export async function startFakeBluesky() {
  const state = {
    password: FAKE_BSKY.password,
    jwts: new Set<string>(),
    posts: [] as Array<{ text: string; facets: any[]; images: number; repo: string }>,
    blobs: [] as number[],
    /** Answers the next call to this path with this status. */
    faults: [] as Array<{ on: string; status: number }>,
    calls: [] as string[],
  };
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const path = new URL(request.url!, 'http://x').pathname;
    state.calls.push(path);
    const send = (status: number, data: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(data)); };
    const fault = state.faults.findIndex((f) => path.includes(f.on));
    if (fault >= 0) return send(state.faults.splice(fault, 1)[0]!.status, { error: 'Fault', message: 'A planned problem.' });
    if (path === '/xrpc/com.atproto.server.createSession') {
      const input = JSON.parse(body.toString());
      if (input.identifier !== FAKE_BSKY.handle || input.password !== state.password) return send(401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' });
      const jwt = randomUUID();
      state.jwts.add(jwt);
      return send(200, { accessJwt: jwt, did: FAKE_BSKY.did, handle: FAKE_BSKY.handle });
    }
    if (!state.jwts.has((request.headers.authorization ?? '').replace('Bearer ', ''))) return send(401, { error: 'ExpiredToken', message: 'Token has expired' });
    if (path === '/xrpc/com.atproto.repo.uploadBlob') {
      if (body.length > 1_000_000) return send(400, { error: 'BlobTooLarge', message: 'Blob too large' });
      state.blobs.push(body.length);
      return send(200, { blob: { $type: 'blob', ref: { $link: `bafk${state.blobs.length}` }, mimeType: 'image/jpeg', size: body.length } });
    }
    if (path === '/xrpc/com.atproto.repo.createRecord') {
      const input = JSON.parse(body.toString());
      state.posts.push({ text: input.record.text, facets: input.record.facets ?? [], images: input.record.embed?.images?.length ?? 0, repo: input.repo });
      return send(200, { uri: `at://${input.repo}/app.bsky.feed.post/3k${state.posts.length}`, cid: 'bafy' });
    }
    return send(404, { error: 'NotFound' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, state, close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }) };
}
