// Hands one message to an SMTP server and says, honestly, what is known about what happened.
import nodemailer from 'nodemailer';
import { mailServerProblem, mailTarget, NotReachable, publicAddressesOnly } from '../outbound.ts';
import type { ServerLogin } from './settings.ts';
import { msg } from '../../shared/i18n/core.ts';

export class MailError extends Error {
  /**
   * rejected: refused, so not sent. busy: not sent, try later. auth: the sign-in is wrong.
   * unknown: the server may or may not have accepted it.
   */
  outcome: 'rejected' | 'busy' | 'auth' | 'unknown';
  constructor(message: string, outcome: MailError['outcome']) {
    super(message);
    this.outcome = outcome;
  }
}

const transportFor = async (server: ServerLogin) => {
  const { host, servername } = await mailTarget('smtp', server);
  return nodemailer.createTransport({
    host,
    port: server.port,
    secure: server.security === 'tls',
    requireTLS: server.security === 'starttls',
    ignoreTLS: server.security === 'none',
    auth: server.username ? { user: server.username, pass: server.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    ...(servername ? { tls: { servername } } : {}),
  });
};

export function classify(error: unknown): MailError {
  const e = error as { code?: string; responseCode?: number; message?: string; command?: string };
  const hosted = publicAddressesOnly();
  const detail = String(e.message ?? msg('Unknown problem')).replace(/[^\s<>]+@[^\s<>]+/g, '(address)').slice(0, 200);
  if (e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 530) {
    return new MailError(hosted ? mailServerProblem() : msg('The mail server refused the sign-in. {detail}', { detail: detail }), 'auth');
  }
  // A numbered reply is a definite answer: the message was not accepted.
  if (e.responseCode) return new MailError(detail, e.responseCode >= 500 ? 'rejected' : 'busy');
  if (error instanceof NotReachable) return new MailError(mailServerProblem(), 'busy');
  // Only failures that can happen solely before the message is handed over count as "not sent".
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|Greeting never received|Connection timeout/.test(`${e.code} ${e.message}`) &&
      (!e.command || e.command === 'CONN')) {
    return new MailError(hosted ? mailServerProblem() : msg('The mail server could not be reached. {detail}', { detail: detail }), 'busy');
  }
  return new MailError(hosted ? mailServerProblem() : detail, 'unknown');
}

export interface Outgoing {
  from: { name: string; address: string };
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  inline?: { cid: string; data: Buffer };
}

export async function sendMail(server: ServerLogin, message: Outgoing): Promise<void> {
  const transport = await transportFor(server).catch((error) => { throw classify(error); });
  const { headers, inline, ...rest } = message;
  try {
    await transport.sendMail({
      ...rest,
      // "prepared" keeps long unsubscribe headers exactly as written.
      headers: Object.fromEntries(Object.entries(headers).map(([k, value]) => [k, { prepared: true, value }])),
      attachments: inline ? [{ cid: inline.cid, content: inline.data, contentType: 'image/jpeg', filename: 'flyer.jpg', contentDisposition: 'inline' as const }] : [],
    });
  } catch (error) {
    throw classify(error);
  } finally {
    transport.close();
  }
}

export async function checkServer(server: ServerLogin): Promise<void> {
  const transport = await transportFor(server).catch((error) => { throw classify(error); });
  try {
    await transport.verify();
  } catch (error) {
    const problem = classify(error);
    throw publicAddressesOnly() ? new MailError(mailServerProblem(), problem.outcome) : problem;
  } finally {
    transport.close();
  }
}
