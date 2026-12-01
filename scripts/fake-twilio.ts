// A pretend Twilio on this computer, for tests and for trying texting without sending anything.
// It copies only the parts Shoutfetti uses, from Twilio's documentation. Passing against it does
// not prove that the real service behaves the same way.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { signature } from '../src/server/texting/twilio.ts';

export const FAKE = { accountSid: `AC${'0'.repeat(32)}`, authToken: 'fake-token-for-tests', number: '+12025550199' };

export interface FakeMessage {
  sid: string; from: string; to: string; body: string; status: string; direction: string;
  error_code: number | null; num_media: string; date_created: string; date_sent: string;
}

/** What to do with the next send. */
export type Fault =
  | { kind: 'reject'; status: number; code?: number }
  /** Accepts the message, then fails to say so: the dangerous case. */
  | { kind: 'accept-then-fail' }
  /** Fails without accepting. */
  | { kind: 'fail' };

export async function startFakeTwilio() {
  const messages: FakeMessage[] = [];
  const sends: Array<{ to: string; body: string; media: string[]; statusCallback: string }> = [];
  const faults: Fault[] = [];
  const state = {
    down: false, requests: 0, pageSize: 2, media: new Map<string, Buffer>(), authorizationsSeen: [] as string[],
    numbers: [
      { sid: `PN${'1'.repeat(32)}`, phone_number: FAKE.number, friendly_name: 'Studio line', capabilities: { sms: true, mms: true }, sms_url: '', sms_method: 'POST', sms_application_sid: null as string | null },
      { sid: `PN${'2'.repeat(32)}`, phone_number: '+12025550198', friendly_name: 'Old line', capabilities: { sms: true, mms: false }, sms_url: 'https://other.example/incoming', sms_method: 'POST', sms_application_sid: null as string | null },
    ],
    webhookChanges: [] as Array<{ sid: string; form: Record<string, string> }>,
  };
  let counter = 0;

  const add = (m: Partial<FakeMessage> & Pick<FakeMessage, 'from' | 'to' | 'body' | 'direction'>, at = Date.now()) => {
    const message: FakeMessage = {
      // Ordered within a run and never repeated across runs, as saved data outlives the simulator.
      sid: `SM${String(++counter).padStart(8, '0')}${randomBytes(12).toString('hex')}`, status: m.direction === 'inbound' ? 'received' : 'queued',
      error_code: null, num_media: '0', date_created: new Date(at).toUTCString(), date_sent: new Date(at).toUTCString(), ...m,
    };
    messages.push(message);
    return message;
  };

  const read = (request: IncomingMessage) =>
    new Promise<string>((done) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', () => done(text));
    });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const text = await read(request);
    state.requests++;
    state.authorizationsSeen.push(request.headers.authorization ?? '');
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (state.down) return json(503, { message: 'down' });
    if (request.headers.authorization !== `Basic ${Buffer.from(`${FAKE.accountSid}:${FAKE.authToken}`).toString('base64')}`) {
      return json(401, { code: 20003, message: 'Authenticate' });
    }
    const media = state.media.get(url.pathname);
    if (media) {
      response.writeHead(200, { 'content-type': 'image/png' });
      return response.end(media);
    }
    const account = `/2010-04-01/Accounts/${FAKE.accountSid}`;
    if (url.pathname === `${account}.json`) return json(200, { sid: FAKE.accountSid });
    if (url.pathname === `${account}/IncomingPhoneNumbers.json`) return json(200, { incoming_phone_numbers: state.numbers, next_page_uri: null });
    const owned = state.numbers.find((n) => url.pathname === `${account}/IncomingPhoneNumbers/${n.sid}.json`);
    if (owned && request.method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(text));
      state.webhookChanges.push({ sid: owned.sid, form });
      owned.sms_url = form.SmsUrl ?? owned.sms_url;
      owned.sms_method = form.SmsMethod ?? owned.sms_method;
      return json(200, owned);
    }
    if (url.pathname !== `${account}/Messages.json`) return json(404, { code: 20404 });
    if (request.method === 'GET') {
      const matching = messages
        .filter((m) => (!url.searchParams.get('To') || m.to === url.searchParams.get('To')))
        .sort((a, b) => Date.parse(b.date_sent) - Date.parse(a.date_sent) || b.sid.localeCompare(a.sid));
      const page = Number(url.searchParams.get('Page') ?? 0);
      const next = new URLSearchParams(url.searchParams);
      next.set('Page', String(page + 1));
      return json(200, {
        messages: matching.slice(page * state.pageSize, (page + 1) * state.pageSize),
        next_page_uri: (page + 1) * state.pageSize < matching.length ? `${url.pathname}?${next}` : null,
      });
    }
    const form = new URLSearchParams(text);
    const fault = faults.shift();
    if (fault?.kind === 'reject') return json(fault.status, { code: fault.code, message: 'Rejected by the simulator' });
    if (fault?.kind === 'fail') return json(500, { message: 'boom' });
    const to = form.get('To')!;
    const body = form.get('Body')!;
    sends.push({ to, body, media: form.getAll('MediaUrl'), statusCallback: form.get('StatusCallback') ?? '' });
    const created = add({ from: FAKE.number, to, body, direction: 'outbound-api' });
    if (fault?.kind === 'accept-then-fail') return json(500, { message: 'boom' });
    return json(201, { sid: created.sid, status: 'queued' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  /** Builds a signed webhook the way Twilio documents it. */
  const webhook = (publicUrl: string, params: Record<string, string>, token = FAKE.authToken) => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature(token, publicUrl, params) },
    body: new URLSearchParams(params).toString(),
  });

  return {
    origin, messages, sends, faults, state, webhook,
    /** A text from a customer. It is listed by the API whether or not a webhook is delivered. */
    inbound: (from: string, body: string, at = Date.now()) => add({ from, to: FAKE.number, body, direction: 'inbound' }, at),
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

if (import.meta.main) {
  const fake = await startFakeTwilio();
  console.log(`Pretend Twilio at ${fake.origin}. Nothing reaches a real phone.`);
  console.log(`Start Shoutfetti with:  SHOUTFETTI_TWILIO_API=${fake.origin} SHOUTFETTI_DATA=~/.shoutfetti-demo npm run serve`);
  console.log(`Account SID ${FAKE.accountSid}\nAuth Token  ${FAKE.authToken}\nNumber      ${FAKE.number}`);
  let shown = 0;
  setInterval(() => {
    for (; shown < fake.sends.length; shown++) console.log(`\n→ would text ${fake.sends[shown]!.to}:\n${fake.sends[shown]!.body}`);
  }, 500);
}
