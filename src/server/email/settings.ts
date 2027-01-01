import { createPublicKey } from 'node:crypto';
import type { EmailSettings, MailSecurity, MailServer } from '../../shared/email.ts';
import { findLeftover } from '../../shared/template.ts';
import { audit, type DB } from '../db.ts';
import { normalizeEmail, UserError } from '../normalize.ts';
import { isPublicName, MAIL_PORTS, publicAddressesOnly } from '../outbound.ts';
import type { SecretBox } from '../secrets.ts';
import { msg } from '../../shared/i18n/core.ts';

export function read<T>(db: DB, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM email WHERE key = ?').get(key);
  return row ? (JSON.parse(row.value as string) as T) : fallback;
}

export function write(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO email (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

const DEFAULTS: EmailSettings = {
  fromName: '', fromAddress: '', replyTo: '', postalAddress: '', unsubscribeAddress: '', dailyCap: 200,
  secondsBetween: 2, signupOpen: false, sesTopicArn: '', sendgridKey: '', cloudSending: false,
};

export const emailSettings = (db: DB): EmailSettings => ({ ...DEFAULTS, ...read(db, 'settings', {}) });

const line = (value: unknown, max: number) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

export function sendgridPublicKey(text: string) {
  const body = text.replace(/-----[A-Z ]+-----|\s/g, '');
  return createPublicKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'spki' });
}

export function saveEmailSettings(db: DB, input: Partial<EmailSettings>, actor: string): EmailSettings {
  const next = { ...emailSettings(db) };
  if (input.fromName !== undefined) next.fromName = line(input.fromName, 80);
  if (input.postalAddress !== undefined) next.postalAddress = line(input.postalAddress, 250);
  for (const key of ['fromAddress', 'replyTo', 'unsubscribeAddress'] as const) {
    if (input[key] !== undefined) next[key] = normalizeEmail(String(input[key])) ?? '';
  }
  for (const [key, low, high] of [['dailyCap', 1, 5000], ['secondsBetween', 1, 600]] as const) {
    if (input[key] === undefined) continue;
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < low || n > high) throw new UserError(msg('{value} must be from {low} to {high}.', { value: key === 'dailyCap' ? msg('The daily limit') : msg('Seconds between emails'), low: low, high: high }));
    next[key] = n;
  }
  if (input.signupOpen !== undefined) next.signupOpen = Boolean(input.signupOpen);
  if (input.cloudSending !== undefined) next.cloudSending = Boolean(input.cloudSending);
  if (input.sesTopicArn !== undefined) {
    next.sesTopicArn = line(input.sesTopicArn, 250);
    if (next.sesTopicArn && !/^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_.-]+$/.test(next.sesTopicArn)) {
      throw new UserError(msg('An SNS topic ARN looks like arn:aws:sns:us-east-1:123456789012:name'));
    }
  }
  if (input.sendgridKey !== undefined) {
    next.sendgridKey = String(input.sendgridKey).trim().slice(0, 1000);
    if (next.sendgridKey) {
      try {
        sendgridPublicKey(next.sendgridKey);
      } catch {
        throw new UserError(msg('That is not a SendGrid verification key.'));
      }
    }
  }
  if ([next.fromName, next.postalAddress].some((v) => findLeftover(v))) {
    throw new UserError(msg('Your name or address looks like it contains a placeholder.'));
  }
  write(db, 'settings', next);
  audit(db, actor, 'email.settings');
  return next;
}

export const isLocalHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '::1';

export interface SavedServer extends MailServer {
  sealedPassword: string;
  folder?: string;
}

export const savedServer = (db: DB, which: 'smtp' | 'imap') => read<SavedServer | null>(db, which, null);

export interface ServerLogin extends MailServer {
  password: string;
  folder: string;
}

export function serverLogin(db: DB, box: SecretBox, which: 'smtp' | 'imap'): ServerLogin | null {
  const saved = savedServer(db, which);
  if (!saved) return null;
  const { sealedPassword, ...rest } = saved;
  return { folder: 'INBOX', ...rest, password: sealedPassword ? box.open(sealedPassword) : '' };
}

export function saveServer(
  db: DB, box: SecretBox, which: 'smtp' | 'imap',
  input: Partial<MailServer> & { password?: string; folder?: string; remove?: boolean }, actor: string,
): void {
  if (input.remove) {
    db.prepare('DELETE FROM email WHERE key = ?').run(which);
  } else {
    const host = line(input.host, 200).toLowerCase();
    const port = Number(input.port);
    const security = input.security as MailSecurity;
    const username = line(input.username, 200);
    if (!/^[a-z0-9.:-]+$/.test(host)) throw new UserError(msg('Enter the server name.'));
    if (publicAddressesOnly() && !isPublicName(host)) throw new UserError(msg('Enter the server name.'));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError(msg('Enter the port number.'));
    if (publicAddressesOnly() && !MAIL_PORTS[which].includes(port)) throw new UserError(msg('Use one of the usual mail ports: {ports}.', { ports: MAIL_PORTS[which].join(' · ') }));
    if (!['tls', 'starttls', 'none'].includes(security)) throw new UserError(msg('Choose how the connection is secured.'));
    if (security === 'none' && !isLocalHost(host)) throw new UserError(msg('An unencrypted connection is only allowed to this computer.'));
    const before = savedServer(db, which);
    const password = String(input.password ?? '');
    // A saved password is never sent to a different server or account.
    const sameAccount = before && before.host === host && before.username === username && before.port === port && before.security === security;
    const sealedPassword = password ? box.seal(password) : sameAccount ? before.sealedPassword : '';
    if (username && !sealedPassword) throw new UserError(msg('Enter the password.'));
    const folder = which === 'imap' ? line(input.folder, 100) || 'INBOX' : undefined;
    write(db, which, { host, port, security, username, sealedPassword, folder } satisfies SavedServer);
    if (which === 'imap' && !sameAccount) db.prepare("DELETE FROM email WHERE key = 'mailboxCursor'").run();
  }
  write(db, 'verified', false);
  audit(db, actor, `email.server.${which}`);
}
