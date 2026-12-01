import type { Config } from '../config.ts';
import type { DB } from '../db.ts';
import type { SecretBox } from '../secrets.ts';
import type { MailSource } from './mailbox.ts';
import type { ServerLogin } from './settings.ts';

export interface EmailContext {
  db: DB;
  config: Config;
  box: SecretBox;
  clock: () => number;
  /** Opens the mailbox that bounces and unsubscribe messages arrive in. */
  mailSource: (login: ServerLogin) => MailSource;
  /** Fetches the certificate Amazon SNS names in a report. */
  fetchText: (url: string) => Promise<string>;
}
