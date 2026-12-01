// A pretend mail server on this computer, for tests and for trying email without sending any.
// It speaks real SMTP but delivers nothing. Passing against it does not prove that a real
// provider or mailbox behaves the same way.
import { simpleParser, type ParsedMail } from 'mailparser';
import { SMTPServer } from 'smtp-server';

export const FAKE_MAIL = { username: 'shoutfetti', password: 'fake-password-for-tests' };

/** What to do with the next message. */
export type MailFault =
  | { kind: 'reject'; code: number; at: 'recipient' | 'data' }
  /** Takes the whole message, then drops the connection without answering: the dangerous case. */
  | { kind: 'accept-then-hang-up' };

export interface Received {
  to: string[];
  raw: string;
  mail: ParsedMail;
  header: (name: string) => string;
}

export async function startFakeSmtp(port = 0) {
  const received: Received[] = [];
  const faults: MailFault[] = [];
  const state = { logins: 0 };
  const failure = (code: number) => Object.assign(new Error('Refused by the simulator'), { responseCode: code });
  const sockets = new Set<import('node:net').Socket>();
  let current: import('node:net').Socket | undefined;

  const server = new SMTPServer({
    secure: false,
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    authMethods: ['PLAIN', 'LOGIN'],
    logger: false,
    onAuth(auth, _session, done) {
      state.logins++;
      if (auth.username === FAKE_MAIL.username && auth.password === FAKE_MAIL.password) done(null, { user: auth.username });
      else done(Object.assign(new Error('Bad sign-in'), { responseCode: 535 }));
    },
    onRcptTo(_address, _session, done) {
      const fault = faults[0];
      if (fault?.kind === 'reject' && fault.at === 'recipient') {
        faults.shift();
        done(failure(fault.code));
      } else done();
    },
    onData(stream, session, done) {
      const chunks: Buffer[] = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => {
        const fault = faults.shift();
        if (fault?.kind === 'reject') return done(failure(fault.code));
        const raw = Buffer.concat(chunks).toString('utf8');
        const mail = await simpleParser(raw);
        const head = raw.slice(0, raw.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
        received.push({
          to: session.envelope.rcptTo.map((r) => r.address), raw, mail,
          header: (name) => head.match(new RegExp(`^${name}: (.*)$`, 'im'))?.[1] ?? '',
        });
        if (fault?.kind === 'accept-then-hang-up') return current?.destroy();
        done();
      });
    },
  });
  server.server.on('connection', (socket) => {
    sockets.add(socket);
    current = socket;
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('error', () => {});
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    port: (server.server.address() as { port: number }).port,
    received, faults, state,
    close: () => new Promise<void>((done) => {
      for (const s of sockets) s.destroy();
      server.close(() => done());
    }),
  };
}

if (import.meta.main) {
  const fake = await startFakeSmtp(2525);
  console.log('Pretend mail server running. Nothing is delivered to anyone.');
  console.log(`In Inbox > Email setup use:  server localhost, port ${fake.port}, security None`);
  console.log(`User name ${FAKE_MAIL.username}   Password ${FAKE_MAIL.password}`);
  let shown = 0;
  setInterval(() => {
    for (; shown < fake.received.length; shown++) {
      const m = fake.received[shown]!;
      console.log(`\n→ would email ${m.to.join(', ')}: ${m.mail.subject}\n${m.mail.text}`);
    }
  }, 500);
}
