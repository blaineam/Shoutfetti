import type { CloudStatus } from './texting.ts';

/** An address the Worker will accept for sending: the computer checks with the same rule before handing one over. */
export const MAILBOX = /^[^\s@<>"(),;:\\]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$/;

export type MailSecurity = 'tls' | 'starttls' | 'none';

export interface EmailSettings {
  fromName: string;
  fromAddress: string;
  replyTo: string;
  /** Required in every commercial email. */
  postalAddress: string;
  /** An address whose mail Shoutfetti can read, offered to mail apps for unsubscribing. */
  unsubscribeAddress: string;
  dailyCap: number;
  secondsBetween: number;
  signupOpen: boolean;
  /** Amazon SES: the only SNS topic whose bounce and complaint reports are accepted. */
  sesTopicArn: string;
  /** SendGrid: the signed event webhook's verification key. */
  sendgridKey: string;
  /** Send approved email from the Cloudflare Worker, so this computer can be off. */
  cloudSending: boolean;
}

export interface MailServer {
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
}

export interface EmailNotice {
  id: number;
  address: string;
  contactId: number | null;
  name: string;
  kind: 'unsubscribed' | 'bounced' | 'complaint' | 'review' | 'problem';
  detail: string;
  held: boolean;
  read: boolean;
  at: number;
}

export interface EmailStatus {
  settings: EmailSettings;
  cloud: CloudStatus;
  smtp: (MailServer & { hasPassword: boolean }) | null;
  imap: (MailServer & { hasPassword: boolean; folder: string }) | null;
  live: boolean;
  simulated: boolean;
  blockers: string[];
  warnings: string[];
  problem: string;
  mailboxCheckedAt: number | null;
  sesWebhookUrl: string;
  sendgridWebhookUrl: string;
  unread: number;
}
