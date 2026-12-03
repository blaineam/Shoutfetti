import { msg } from './i18n/core.ts';

export const TIME_ZONES: Record<string, string> = {
  'America/New_York': msg('Eastern'),
  'America/Chicago': msg('Central'),
  'America/Denver': msg('Mountain'),
  'America/Phoenix': msg('Arizona'),
  'America/Los_Angeles': msg('Pacific'),
  'America/Anchorage': msg('Alaska'),
  'Pacific/Honolulu': msg('Hawaii'),
};

/** Campaigns can never be set to send outside these hours. Some states are stricter. */
export const EARLIEST_HOUR = 8;
export const LATEST_HOUR = 21;

export interface TextingSettings {
  contactEmail: string;
  /** The owner's own cell: customer replies are forwarded here. */
  forwardTo: string;
  /** A number customers may be told to use directly. Often the same cell. */
  directNumber: string;
  autoReply: boolean;
  messagesPerMonth: number;
  /** Who answers STOP, START and HELP. Twilio does by default. */
  keywordReplies: 'twilio' | 'app';
  timeZones: string[];
  startHour: number;
  endHour: number;
  dailyCap: number;
  secondsBetween: number;
  signupOpen: boolean;
  /** Send approved texts from the Cloudflare Worker, so this computer can be off. */
  cloudSending: boolean;
  /** Who carries the texts: Twilio, Telnyx, or the owner's own iPhone running the Shoutfetti shortcut. */
  sendVia: 'twilio' | 'telnyx' | 'phone';
}

/** The owner's iPhone, when texts are sent from it. */
export interface PhoneStatus {
  /** A key has been made for a phone. */
  paired: boolean;
  /** When the phone last asked for texts, or 0. */
  lastSeen: number;
  /** When the phone last passed on a reply, or 0. Replies and STOPs only count once this has happened. */
  heardAt: number;
  /** The keywords (stop, join, yes, help, start) the phone's message automations have passed on, each proof that one is set up. */
  heardWords: string[];
  /** Texts waiting for the phone to pick them up. */
  waiting: number;
  /** Waking the iPhone by email when texts are waiting. */
  wake: { address: string; ready: boolean; from: string; lastAt: number; problem: string; answeredAt: number; byWorker: boolean };
  /** Texts the phone has taken and not yet reported on. */
  withPhone: number;
  /** Where the phone sends its requests. */
  address: string;
}

/** Sending from the Cloudflare Worker. */
export interface CloudStatus {
  /** A Worker is set up and is new enough to send. */
  available: boolean;
  /** Its sender has the sign-in and rules, so a new send can be handed over. */
  ready: boolean;
  problem: string;
  /** Sends the Worker is looking after right now. */
  runs: number;
}

export interface TextingStatus {
  settings: TextingSettings;
  cloud: CloudStatus;
  phone: PhoneStatus;
  telnyx: { hasKey: boolean; number: string; publicKey: boolean; webhookUrl: string };
  accountSid: string;
  sender: string;
  number: string;
  /** The number customers text, whichever way texts are sent. */
  businessNumber: string;
  hasToken: boolean;
  live: boolean;
  /** True when pointed at a pretend carrier for testing. */
  simulated: boolean;
  /** What still has to be done before real texting can be switched on. */
  blockers: string[];
  warnings: string[];
  lastChecked: number | null;
  problem: string;
  webhookUrl: string;
  statusUrl: string;
  joinUrl: string;
  waitingForYes: Array<{ phone: string; source: string; at: number }>;
  unread: number;
}

export interface InboxMessage {
  id: number;
  fromPhone: string;
  contactId: number | null;
  name: string;
  body: string;
  pictures: number;
  mediaIds: number[];
  keyword: string;
  flagged: boolean;
  held: boolean;
  read: boolean;
  at: number;
}

export interface SendOptions {
  /** Milliseconds since 1970; 0 or absent means now. */
  sendAt?: number;
  /** 0 means no waves. */
  waveSize?: number;
  waveGapMinutes?: number;
}
