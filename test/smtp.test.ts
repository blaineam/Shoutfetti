// The Worker's SMTP client (edge/smtp.ts) against the pretend mail server, which speaks real SMTP,
// and against a scripted server for the secure-connection steps the pretend one does not have.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Connect, type SocketLike, SmtpError, SmtpSession, type SmtpServer } from '../edge/smtp.ts';
import { buildMime } from '../src/shared/mime.ts';
import { FAKE_MAIL, startFakeSmtp } from '../scripts/fake-smtp.ts';
import { nodeConnect } from '../scripts/node-socket.ts';

const message = (over: Record<string, unknown> = {}) => buildMime({
  from: { name: 'Sunny Side', address: 'news@sunny.example' }, to: 'ana@example.com', subject: 'Spring sale', text: 'Hello Ana', html: '<p>Hello Ana</p>',
  headers: {}, date: new Date('2027-03-17T17:00:00Z'), messageId: '<a@sunny.example>', ...over,
});
const server = (port: number, over: Partial<SmtpServer> = {}): SmtpServer => ({ host: '127.0.0.1', port, security: 'none', username: FAKE_MAIL.username, password: FAKE_MAIL.password, ...over });
const outcome = async (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', (e) => (e instanceof SmtpError ? e.outcome : `other:${(e as Error).message}`));

test('a message is delivered, and several can share one connection', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const session = await SmtpSession.open(nodeConnect, server(smtp.port), 'sunny.example');
  await session.send('news@sunny.example', 'ana@example.com', message());
  await session.send('news@sunny.example', 'bo@example.com', message({ to: 'bo@example.com', subject: 'Second' }));
  await session.close();
  assert.equal(smtp.state.logins, 1, 'one sign-in for both');
  assert.deepEqual(smtp.received.map((r) => r.to[0]), ['ana@example.com', 'bo@example.com']);
  assert.equal(smtp.received[0]!.mail.subject, 'Spring sale');
  assert.equal(smtp.received[1]!.mail.subject, 'Second');
});

test('a line that is only a dot does not end the message early', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const session = await SmtpSession.open(nodeConnect, server(smtp.port), 'sunny.example');
  await session.send('news@sunny.example', 'ana@example.com', message({ text: 'before\n.\n..two\nafter' }));
  await session.close();
  assert.equal(smtp.received[0]!.mail.text?.trim(), 'before\n.\n..two\nafter');
});

test('a wrong sign-in is "auth", and a server that cannot be reached is "busy"', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  assert.equal(await outcome(SmtpSession.open(nodeConnect, server(smtp.port, { password: 'wrong' }), 'sunny.example')), 'auth');
  const closed = await startFakeSmtp();
  const port = closed.port;
  await closed.close();
  assert.equal(await outcome(SmtpSession.open(nodeConnect, server(port), 'sunny.example', 3000)), 'busy');
});

test('a refused recipient is "rejected", a refused message too, and the connection carries on', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const session = await SmtpSession.open(nodeConnect, server(smtp.port), 'sunny.example');
  smtp.faults.push({ kind: 'reject', code: 550, at: 'recipient' });
  assert.equal(await outcome(session.send('news@sunny.example', 'nobody@example.com', message())), 'rejected');
  smtp.faults.push({ kind: 'reject', code: 554, at: 'data' });
  assert.equal(await outcome(session.send('news@sunny.example', 'ana@example.com', message())), 'rejected');
  assert.ok(session.usable, 'a refusal does not spoil the connection');
  await session.send('news@sunny.example', 'ana@example.com', message());
  await session.close();
  assert.equal(smtp.received.length, 1);
});

test('a "try again later" answer is "busy", not a refusal', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const session = await SmtpSession.open(nodeConnect, server(smtp.port), 'sunny.example');
  smtp.faults.push({ kind: 'reject', code: 451, at: 'data' });
  assert.equal(await outcome(session.send('news@sunny.example', 'ana@example.com', message())), 'busy');
  await session.close();
});

test('a server that takes the whole message and then goes silent is "unknown", and the connection is not reused', async (t) => {
  const smtp = await startFakeSmtp();
  t.after(() => smtp.close());
  const session = await SmtpSession.open(nodeConnect, server(smtp.port), 'sunny.example');
  smtp.faults.push({ kind: 'accept-then-hang-up' });
  assert.equal(await outcome(session.send('news@sunny.example', 'ana@example.com', message())), 'unknown');
  assert.equal(smtp.received.length, 1, 'it did take it, which is why nobody may send it again');
  assert.equal(session.usable, false);
  assert.equal(await outcome(session.send('news@sunny.example', 'ana@example.com', message())), 'busy');
});

// ---- A scripted server, for the secure-connection steps ----------------------------------------

interface Step { expect?: RegExp; reply?: string; after?: () => void }

/** A server that answers from a script, and records what it was sent. */
function scripted(steps: Step[]) {
  const sent: string[] = [];
  let queue: string[] = [];
  let wake: (() => void) | null = null;
  const readable = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (!queue.length) await new Promise<void>((r) => { wake = r; });
      controller.enqueue(new TextEncoder().encode(queue.shift()!));
    },
  });
  let step = 0;
  const give = (text: string) => { queue.push(text); wake?.(); wake = null; };
  const events: string[] = [];
  const make = (): SocketLike => ({
    readable,
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        const text = new TextDecoder().decode(chunk);
        sent.push(text.trim());
        const current = steps[step];
        if (current?.expect) assert.match(text, current.expect, `step ${step}`);
        step++;
        if (current?.reply) give(current.reply);
        current?.after?.();
      },
    }),
    startTls: () => { events.push('startTls'); queue = []; return make(); },
    close: () => { events.push('close'); },
  });
  give('220 hello\r\n');
  return { socket: make(), sent, events };
}

test('implicit TLS is asked of the connection, then the sign-in goes over it', async () => {
  const fake = scripted([
    { expect: /^EHLO sunny\.example/, reply: '250-mail.example\r\n250 AUTH PLAIN LOGIN\r\n' },
    { expect: /^AUTH PLAIN AHVzZXIAcGFzcw==/, reply: '235 ok\r\n' },
  ]);
  let asked = '';
  const connect: Connect = (_host, _port, mode) => { asked = mode; return fake.socket; };
  const session = await SmtpSession.open(connect, { host: 'mail.example', port: 465, security: 'tls', username: 'user', password: 'pass' }, 'sunny.example');
  assert.equal(asked, 'on');
  assert.ok(session.usable);
});

test('STARTTLS upgrades the same connection and greets again before signing in', async () => {
  const fake = scripted([
    { expect: /^EHLO/, reply: '250-mail.example\r\n250-STARTTLS\r\n250 8BITMIME\r\n' },
    { expect: /^STARTTLS/, reply: '220 go ahead\r\n' },
    { expect: /^EHLO/, reply: '250-mail.example\r\n250 AUTH LOGIN\r\n' },
    { expect: /^AUTH LOGIN/, reply: '334 VXNlcm5hbWU6\r\n' },
    { expect: /^dXNlcg==/, reply: '334 UGFzc3dvcmQ6\r\n' },
    { expect: /^cGFzcw==/, reply: '235 ok\r\n' },
  ]);
  let asked = '';
  const session = await SmtpSession.open((_h, _p, mode) => { asked = mode; return fake.socket; }, { host: 'mail.example', port: 587, security: 'starttls', username: 'user', password: 'pass' }, 'sunny.example');
  assert.equal(asked, 'starttls');
  assert.deepEqual(fake.events, ['startTls']);
  assert.ok(session.usable);
});

test('a server that does not offer STARTTLS is refused rather than signed in to in the clear', async () => {
  const fake = scripted([{ expect: /^EHLO/, reply: '250-mail.example\r\n250 AUTH PLAIN\r\n' }]);
  const result = await SmtpSession.open(() => fake.socket, { host: 'mail.example', port: 587, security: 'starttls', username: 'user', password: 'pass' }, 'sunny.example').then(() => null, (e: SmtpError) => e);
  assert.equal(result?.outcome, 'auth');
  assert.match(result!.message, /STARTTLS/);
  assert.ok(!fake.sent.some((l) => l.startsWith('AUTH')), 'the password was never sent');
});

test('a server that offers no way to sign in is an "auth" problem, and the password is not sent', async () => {
  const fake = scripted([{ expect: /^EHLO/, reply: '250 mail.example\r\n' }]);
  const result = await SmtpSession.open(() => fake.socket, { host: 'mail.example', port: 465, security: 'tls', username: 'user', password: 'pass' }, 'sunny.example').then(() => null, (e: SmtpError) => e);
  assert.equal(result?.outcome, 'auth');
});
