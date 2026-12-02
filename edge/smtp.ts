// A small SMTP client for the Cloudflare Worker, over a plain TCP socket (cloudflare:sockets).
// There is no nodemailer on a Worker, and this is all the sending side needs: greet, secure the
// line, sign in, and hand over messages one after another on the same connection.
//
// It says honestly what it knows. A refusal is "rejected" (not sent). A busy answer, or a failure
// before the message was handed over, is "busy" (not sent, try later). A wrong sign-in is "auth".
// Only a connection that goes quiet AFTER the whole message was sent is "unknown": the server may
// or may not have taken it, so it is never sent again for the owner.
import { msg } from '../src/shared/i18n/core.ts';

export interface SocketLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Upgrades the same connection to TLS after STARTTLS. */
  startTls?(): SocketLike;
  close(): Promise<void> | void;
}
export type Connect = (host: string, port: number, mode: 'on' | 'starttls' | 'off') => SocketLike;

export interface SmtpServer {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  username: string;
  password: string;
}

export type MailOutcome = 'rejected' | 'busy' | 'auth' | 'unknown';

export class SmtpError extends Error {
  outcome: MailOutcome;
  constructor(message: string, outcome: MailOutcome) {
    super(message);
    this.outcome = outcome;
  }
}

interface Reply {
  code: number;
  lines: string[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const detailOf = (reply: Reply) => reply.lines.join(' ').replace(/[^\s<>]+@[^\s<>]+/g, '(address)').slice(0, 200);

/** What a numbered reply to a step before the message body means. */
function refused(reply: Reply): SmtpError {
  const detail = detailOf(reply);
  return new SmtpError(detail, reply.code >= 500 ? 'rejected' : 'busy');
}

export class SmtpSession {
  #socket: SocketLike;
  #reader!: ReadableStreamDefaultReader<Uint8Array>;
  #writer!: WritableStreamDefaultWriter<Uint8Array>;
  #buffer = '';
  #timeout: number;
  #usable = true;

  private constructor(socket: SocketLike, timeout: number) {
    this.#socket = socket;
    this.#timeout = timeout;
    this.#attach();
  }

  #attach(): void {
    this.#reader = this.#socket.readable.getReader();
    this.#writer = this.#socket.writable.getWriter();
    this.#buffer = '';
  }

  get usable(): boolean {
    return this.#usable;
  }

  /** Connects, greets, secures the line if asked, and signs in. Throws a SmtpError that says what to do next. */
  static async open(connect: Connect, server: SmtpServer, ehlo: string, timeout = 30_000): Promise<SmtpSession> {
    let socket: SocketLike;
    try {
      socket = connect(server.host, server.port, server.security === 'tls' ? 'on' : server.security === 'starttls' ? 'starttls' : 'off');
    } catch (error) {
      throw new SmtpError(msg('The mail server could not be reached. {detail}', { detail: String((error as Error).message).slice(0, 200) }), 'busy');
    }
    const session = new SmtpSession(socket, timeout);
    try {
      await session.#greet(server, ehlo);
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  async #greet(server: SmtpServer, ehlo: string): Promise<void> {
    const unreachable = (error: unknown) => new SmtpError(msg('The mail server could not be reached. {detail}', { detail: String((error as Error).message ?? error).slice(0, 200) }), 'busy');
    let hello: Reply;
    try {
      const greeting = await this.#read();
      if (greeting.code !== 220) throw new SmtpError(detailOf(greeting), 'busy');
      hello = await this.#say(`EHLO ${ehlo}`);
      if (hello.code !== 250) throw new SmtpError(detailOf(hello), 'busy');
      if (server.security === 'starttls') {
        if (!hello.lines.some((l) => /^STARTTLS\b/i.test(l))) {
          throw new SmtpError(msg('The mail server does not offer a secure connection (STARTTLS). Check the security setting.'), 'auth');
        }
        const ready = await this.#say('STARTTLS');
        if (ready.code !== 220) throw new SmtpError(detailOf(ready), 'busy');
        if (!this.#socket.startTls) throw new SmtpError(msg('The mail server does not offer a secure connection (STARTTLS). Check the security setting.'), 'auth');
        // The streams must be let go before the same connection is upgraded.
        this.#reader.releaseLock();
        this.#writer.releaseLock();
        this.#socket = this.#socket.startTls();
        this.#attach();
        hello = await this.#say(`EHLO ${ehlo}`);
        if (hello.code !== 250) throw new SmtpError(detailOf(hello), 'busy');
      }
    } catch (error) {
      throw error instanceof SmtpError ? error : unreachable(error);
    }
    if (!server.username) return;
    await this.#signIn(server, hello);
  }

  async #signIn(server: SmtpServer, hello: Reply): Promise<void> {
    const offered = hello.lines.map((l) => l.toUpperCase()).find((l) => l.startsWith('AUTH')) ?? '';
    const refusedSignIn = (reply: Reply) => new SmtpError(msg('The mail server refused the sign-in. {detail}', { detail: detailOf(reply) }), 'auth');
    try {
      let reply: Reply;
      if (/\bPLAIN\b/.test(offered)) {
        reply = await this.#say(`AUTH PLAIN ${btoa(`\0${server.username}\0${server.password}`)}`);
      } else if (/\bLOGIN\b/.test(offered)) {
        reply = await this.#say('AUTH LOGIN');
        if (reply.code === 334) reply = await this.#say(btoa(server.username));
        if (reply.code === 334) reply = await this.#say(btoa(server.password));
      } else {
        throw new SmtpError(msg('The mail server refused the sign-in. {detail}', { detail: msg('It does not offer a way to sign in.') }), 'auth');
      }
      if (reply.code !== 235) throw reply.code >= 500 || reply.code === 454 ? refusedSignIn(reply) : refused(reply);
    } catch (error) {
      if (error instanceof SmtpError) throw error;
      throw new SmtpError(msg('The mail server could not be reached. {detail}', { detail: String((error as Error).message ?? error).slice(0, 200) }), 'busy');
    }
  }

  /** Hands over one message. Resolves only when the server has said it accepted it. */
  async send(from: string, to: string, data: string): Promise<void> {
    if (!this.#usable) throw new SmtpError(msg('The mail server could not be reached. {detail}', { detail: msg('The connection was closed.') }), 'busy');
    let handedOver = false;
    try {
      const mail = await this.#say(`MAIL FROM:<${from}>`);
      if (mail.code !== 250) throw refused(mail);
      const rcpt = await this.#say(`RCPT TO:<${to}>`);
      if (rcpt.code !== 250 && rcpt.code !== 251) throw refused(rcpt);
      const go = await this.#say('DATA');
      if (go.code !== 354) throw refused(go);
      // A line that starts with a dot would end the message early, so every such dot is doubled.
      const body = data.replace(/(^|\r\n)\./g, '$1..');
      handedOver = true;
      await this.#write(`${body}${body.endsWith('\r\n') ? '' : '\r\n'}.\r\n`);
      const done = await this.#read();
      if (done.code >= 200 && done.code < 300) return;
      handedOver = false;
      throw refused(done);
    } catch (error) {
      if (error instanceof SmtpError) {
        // A numbered refusal leaves the line usable: start over for the next message.
        try { await this.#say('RSET'); } catch { this.#usable = false; }
        throw error;
      }
      this.#usable = false;
      const detail = String((error as Error).message ?? error).slice(0, 200);
      // Before the last dot the server had nothing complete, so nothing can have been sent. After it, nobody knows.
      throw handedOver
        ? new SmtpError(msg('The mail server did not answer after the message was sent. {detail}', { detail }), 'unknown')
        : new SmtpError(msg('The mail server could not be reached. {detail}', { detail }), 'busy');
    }
  }

  async close(): Promise<void> {
    this.#usable = false;
    try { await this.#writer.write(encoder.encode('QUIT\r\n')); } catch { /* already gone */ }
    try { this.#reader.releaseLock(); this.#writer.releaseLock(); } catch { /* already released */ }
    try { await this.#socket.close(); } catch { /* already closed */ }
  }

  async #write(text: string): Promise<void> {
    await this.#within(this.#writer.write(encoder.encode(text)), 'writing');
  }

  async #say(line: string): Promise<Reply> {
    await this.#write(`${line}\r\n`);
    return this.#read();
  }

  /** The answer, or a failure if it takes too long. The timer is always cleared. */
  async #within<T>(work: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out while ${what}.`)), this.#timeout); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One whole reply: lines "250-..." continue, and the line "250 ..." ends it. */
  async #read(): Promise<Reply> {
    const lines: string[] = [];
    for (;;) {
      let end: number;
      while ((end = this.#buffer.indexOf('\r\n')) === -1 && (end = this.#buffer.indexOf('\n')) === -1) {
        const chunk = await this.#within(this.#reader.read(), 'waiting for the mail server');
        if (chunk.done) throw new Error('The connection closed.');
        this.#buffer += decoder.decode(chunk.value, { stream: true });
      }
      const line = this.#buffer.slice(0, end).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(this.#buffer.startsWith('\r\n', end) ? end + 2 : end + 1);
      const m = /^(\d{3})([ -])?(.*)$/.exec(line);
      if (!m) continue;
      lines.push(m[3] ?? '');
      if (m[2] !== '-') return { code: Number(m[1]), lines };
    }
  }
}
