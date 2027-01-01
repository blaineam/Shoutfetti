// Reads a mailbox over IMAP for unsubscribe messages, bounces, spam reports and replies.
// It opens the mailbox read-only: nothing is changed, moved or marked as read.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { type DB, transaction } from '../db.ts';
import { mailServerProblem, mailTarget, publicAddressesOnly } from '../outbound.ts';
import { soundsLikeStop } from '../texting/keywords.ts';
import { bounce, firstTime, notice, unsubscribe } from './events.ts';
import { emailSettings, isLocalHost, type ServerLogin } from './settings.ts';
import { openToken } from './tokens.ts';
import { msg } from '../../shared/i18n/core.ts';

const MAX_MESSAGE_BYTES = 300_000;
const MAX_PER_CHECK = 200;
const FIRST_LOOKBACK_MS = 30 * 24 * 3600 * 1000;

export interface MailCursor {
  validity: string;
  uid: number;
}

export interface Fetched {
  messages: Array<{ key: string; raw: Buffer; at: number }>;
  cursor: MailCursor;
  /** True if there is more to read. */
  more: boolean;
}

export interface MailSource {
  fetch(cursor: MailCursor | null, now: number): Promise<Fetched>;
}

export const imapSource = (login: ServerLogin): MailSource => ({
  fetch: (cursor, now) => overImap(login).fetch(cursor, now).catch((error: Error) => { throw publicAddressesOnly() ? new Error(mailServerProblem()) : error; }),
});

const overImap = (login: ServerLogin): MailSource => ({
  async fetch(cursor, now) {
    const client = new ImapFlow({
      ...(await mailTarget('imap', login)), port: login.port, secure: login.security === 'tls',
      doSTARTTLS: login.security === 'starttls' ? true : login.security === 'none' && isLocalHost(login.host) ? false : undefined,
      auth: { user: login.username, pass: login.password }, logger: false,
      socketTimeout: 30_000, greetingTimeout: 15_000, connectionTimeout: 15_000,
    });
    client.on('error', () => {});
    await client.connect();
    try {
      const mailbox = await client.mailboxOpen(login.folder, { readOnly: true });
      const validity = String(mailbox.uidValidity);
      const after = cursor?.validity === validity ? cursor.uid : 0;
      const found = await client.search(after ? { uid: `${after + 1}:*` } : { since: new Date(now - FIRST_LOOKBACK_MS) }, { uid: true });
      const uids = (found || []).filter((uid) => uid > after).sort((a, b) => a - b);
      const batch = uids.slice(0, MAX_PER_CHECK);
      const messages: Fetched['messages'] = [];
      if (batch.length) {
        for await (const m of client.fetch(batch, { uid: true, internalDate: true, source: { maxLength: MAX_MESSAGE_BYTES } }, { uid: true })) {
          if (m.source) messages.push({ key: `${validity}:${m.uid}`, raw: m.source, at: new Date(m.internalDate ?? now).getTime() });
        }
      }
      const last = batch.at(-1) ?? (after || Math.max(0, Number(mailbox.uidNext) - 1));
      return { messages: messages.sort((a, b) => a.at - b.at), cursor: { validity, uid: last }, more: uids.length > batch.length };
    } finally {
      await client.logout().catch(() => client.close());
    }
  },
});

/** The words the person wrote, without the quoted message under them. */
export function ownWords(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*>/.test(line) || /^\s*(On .{0,200}wrote:|-{2,}\s*Original Message|-- ?$|From: |_{8,}|Sent from my )/i.test(line)) break;
    lines.push(line);
  }
  return lines.join('\n').trim();
}

const PLAIN_REQUEST = /^\W*(unsubscribe( me)?|stop|remove( me)?|opt[ -]?out|take me off)( please)?\W*$/i;

export async function processMail(db: DB, key: string, raw: Buffer, at: number): Promise<void> {
  const mail = await simpleParser(raw, { skipHtmlToText: false, skipImageLinks: true });
  transaction(db, () => {
    if (!firstTime(db, `imap:${key}`, at)) return;
    const settings = emailSettings(db);
    const from = mail.from?.value[0]?.address?.toLowerCase() ?? '';
    const header = (name: string) => String(mail.headerLines.find((h) => h.key === name)?.line ?? '').toLowerCase();

    if (header('content-type').includes('multipart/report')) {
      // Anyone can send something that looks like a report. It counts only if it quotes a
      // tracking id from a message that really went to the address concerned.
      const everything = [raw.toString('utf8'), ...mail.attachments.map((a) => a.content.toString('utf8'))].join('\n');
      const ref = everything.match(/^X-Shoutfetti-Id:[ \t]*([a-f0-9]{24})/im)?.[1];
      const sent = ref && db.prepare("SELECT to_email FROM email_outbox WHERE ref = ? AND status IN ('sent','bounced','unknown','sending')").get(ref);
      if (!sent) return;
      const address = sent.to_email as string;
      if (header('content-type').includes('feedback-report')) {
        unsubscribe(db, address, msg('reported as spam'), at, 'complaint');
      } else if (/^Action:[ \t]*failed/im.test(everything)) {
        const status = everything.match(/^Status:[ \t]*([245]\.\d+\.\d+)/im)?.[1] ?? '';
        bounce(db, address, status.startsWith('5'), msg('Returned as undeliverable {status}', { status: status }), at);
      }
      return;
    }

    const recipients = [mail.to, mail.cc].flat().flatMap((r) => r?.value ?? []).map((r) => r.address?.toLowerCase());
    recipients.push(header('delivered-to').replace('delivered-to:', '').trim());
    const subject = mail.subject ?? '';
    const token = subject.match(/unsubscribe[ :]+([A-Za-z0-9_-]{40,})/i)?.[1];
    const opened = token ? openToken(db, token, 'unsubscribe') : null;
    if (opened) {
      unsubscribe(db, opened.address, msg('unsubscribed from their mail app'), at);
      return;
    }
    if (!from) return;
    // If the unsubscribe address is used for nothing else, any mail to it means "stop".
    const dedicated = settings.unsubscribeAddress &&
      ![settings.fromAddress, settings.replyTo].includes(settings.unsubscribeAddress);
    if (dedicated && recipients.includes(settings.unsubscribeAddress)) {
      unsubscribe(db, from, msg('emailed the unsubscribe address'), at);
      return;
    }
    // Out-of-office and other automatic replies say nothing about what the person wants.
    const auto = header('auto-submitted');
    if ((auto && !auto.endsWith(' no')) || header('precedence').includes('bulk')) return;
    const contacts = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND email = ?').all(db.workspace, from);
    if (!contacts.length) return;
    const words = ownWords(mail.text ?? '');
    const first = words.split('\n').find((l) => l.trim()) ?? '';
    if (PLAIN_REQUEST.test(first) || PLAIN_REQUEST.test(subject.replace(/^\s*(re|fwd?):\s*/gi, ''))) {
      unsubscribe(db, from, msg('replied asking to unsubscribe'), at);
    } else if (soundsLikeStop(words.slice(0, 600))) {
      db.prepare("UPDATE contacts SET email_hold = 'Their reply may be asking you to stop' WHERE workspace_id = ? AND email = ?")
        .run(db.workspace, from);
      notice(db, from, 'review', words.slice(0, 280), at);
    }
  });
}
