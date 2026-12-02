// A pretend Telnyx on this computer, for tests. It copies only the parts Shoutfetti uses, from Telnyx's
// documentation. Passing against it does not prove that the real service behaves the same way.
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const FAKE_TELNYX = { apiKey: `KEY${'0'.repeat(30)}`, number: '+12025550177' };

export type TelnyxFault = { kind: 'reject'; status: number; code?: number } | { kind: 'fail' };

export async function startFakeTelnyx() {
  const sends: Array<{ from: string; to: string; text: string; media: string[]; webhook: string; authorization: string }> = [];
  const faults: TelnyxFault[] = [];
  const state = { requests: 0, ownedNumbers: [FAKE_TELNYX.number] };
  const pair = generateKeyPairSync('ed25519');
  // The 32 raw bytes Telnyx shows in its portal, as base64.
  const publicKey = (pair.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
  const privateKey = createPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));

  const read = (request: IncomingMessage) => new Promise<string>((done) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => done(text));
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const text = await read(request);
    state.requests++;
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${FAKE_TELNYX.apiKey}`) return json(401, { errors: [{ code: '10009', title: 'Authentication failed' }] });
    if (url.pathname === '/v2/phone_numbers' && request.method === 'GET') {
      const wanted = url.searchParams.get('filter[phone_number]');
      return json(200, { data: state.ownedNumbers.filter((n) => !wanted || n === wanted).map((n) => ({ phone_number: n })) });
    }
    if (url.pathname === '/v2/messages' && request.method === 'POST') {
      const fault = faults.shift();
      if (fault?.kind === 'fail') return request.socket.destroy();
      if (fault?.kind === 'reject') return json(fault.status, { errors: [{ code: String(fault.code ?? 40001), title: 'Rejected', detail: 'Not allowed' }] });
      const body = JSON.parse(text);
      sends.push({
        from: body.from, to: body.to, text: body.text, media: body.media_urls ?? [], webhook: body.webhook_url ?? '',
        authorization: String(request.headers.authorization),
      });
      return json(200, { data: { id: randomUUID(), record_type: 'message' } });
    }
    return json(404, { errors: [{ code: '10005', title: 'Not found' }] });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  /** A webhook as Telnyx would deliver it: the body, and the two signature headers. */
  const webhook = (event: Record<string, unknown>, at = Date.now()) => {
    const body = JSON.stringify({ data: event });
    const timestamp = String(Math.floor(at / 1000));
    const signature = sign(null, Buffer.from(`${timestamp}|${body}`), privateKey).toString('base64');
    return { body, headers: { 'content-type': 'application/json', 'telnyx-timestamp': timestamp, 'telnyx-signature-ed25519': signature } };
  };
  const received = (from: string, text: string, id: string = randomUUID(), to = FAKE_TELNYX.number) =>
    webhook({ event_type: 'message.received', id: randomUUID(), payload: { id, direction: 'inbound', from: { phone_number: from }, to: [{ phone_number: to }], text, media: [] } });
  const finalized = (id: string, status: string, code?: number) =>
    webhook({ event_type: 'message.finalized', id: randomUUID(), payload: { id, to: [{ phone_number: '+10000000000', status }], errors: code ? [{ code: String(code) }] : [] } });

  return {
    origin, publicKey, sends, faults, state, webhook, received, finalized,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}
