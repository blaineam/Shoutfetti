// How the control plane sends its own email (sign-in links). It uses the operator's configured sender, never a customer's.
import { sendMail } from '../../email/transport.ts';
import type { CpConfig } from './config.ts';

export interface Mailer {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

export class SmtpMailer implements Mailer {
  readonly #smtp: NonNullable<CpConfig['smtp']>;
  constructor(smtp: NonNullable<CpConfig['smtp']>) {
    this.#smtp = smtp;
  }
  async send({ to, subject, text }: { to: string; subject: string; text: string }): Promise<void> {
    const s = this.#smtp;
    await sendMail(
      { host: s.host, port: s.port, security: s.security, username: s.username, password: s.password, folder: 'INBOX' } as Parameters<typeof sendMail>[0],
      {
        from: { name: 'Shoutfetti', address: s.from }, to, subject, text,
        html: `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap">${text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)}</pre>`,
        headers: { 'Auto-Submitted': 'auto-generated' },
      },
    );
  }
}

/** With no SMTP configured, nothing can be sent. Signing in then is impossible, which is better than printing links into a log. */
export class NoMailer implements Mailer {
  async send(): Promise<void> {
    console.error('CONTROL PLANE: no SMTP sender is configured (SHOUTFETTI_CP_SMTP_HOST), so no sign-in link was sent.');
  }
}

/**
 * A stand-in until the operator's sender is set. A link is printed only for an operator address (so the owner can sign in to set
 * things up). For anyone else it records that a mail was due, without the address or the link, so a log never lets anyone sign in as a customer.
 */
export class LogMailer implements Mailer {
  readonly #operators: string[];
  constructor(operators: string[]) {
    this.#operators = operators;
  }
  async send({ to, subject, text }: { to: string; subject: string; text: string }): Promise<void> {
    if (this.#operators.includes(to)) console.log(`CONTROL PLANE (mail stub) to an operator: ${subject}\n${text}`);
    else console.log('CONTROL PLANE (mail stub): a sign-in mail was due for a customer; set the SMTP sender to deliver it.');
  }
}
