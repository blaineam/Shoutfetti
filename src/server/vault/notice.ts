// Telling the owner that Shoutfetti is waiting to be unlocked. A locked app cannot read its own settings, so this uses only what the
// owner's orchestrator puts in the environment (never on disk):
//   SHOUTFETTI_NOTICE_URL    an address that is sent a plain-text message (ntfy, Pushover relay, Home Assistant, a webhook ...)
//   SHOUTFETTI_NOTICE_SMTP   smtps://user:password@mail.example.com:465 , with SHOUTFETTI_NOTICE_TO (and optionally _FROM)
import { createTransport } from 'nodemailer';

export type Notice = (subject: string, text: string) => Promise<void>;

export function noticeFromEnv(env: NodeJS.ProcessEnv = process.env): Notice | null {
  const url = env.SHOUTFETTI_NOTICE_URL;
  const smtp = env.SHOUTFETTI_NOTICE_SMTP;
  const to = env.SHOUTFETTI_NOTICE_TO;
  if (!url && !(smtp && to)) return null;
  return async (subject, text) => {
    const jobs: Array<Promise<unknown>> = [];
    if (url) {
      jobs.push(fetch(url, { method: 'POST', headers: { Title: subject, 'Content-Type': 'text/plain; charset=utf-8' }, body: text, signal: AbortSignal.timeout(15_000) }));
    }
    if (smtp && to) {
      const transport = createTransport(smtp);
      jobs.push(transport.sendMail({ from: env.SHOUTFETTI_NOTICE_FROM || to, to, subject, text }).finally(() => transport.close()));
    }
    await Promise.allSettled(jobs);
  };
}
