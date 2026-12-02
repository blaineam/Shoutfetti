import { EARLIEST_HOUR, LATEST_HOUR, type TextingSettings, TIME_ZONES } from '../../shared/texting.ts';
import { audit, type DB } from '../db.ts';
import { normalizeEmail, normalizePhone, UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import type { Credentials } from './twilio.ts';
import { hoursOverlap } from './window.ts';
import { msg } from '../../shared/i18n/core.ts';

export function read<T>(db: DB, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM texting WHERE key = ?').get(key);
  return row ? (JSON.parse(row.value as string) as T) : fallback;
}

export function write(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO texting (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

function defaults(): TextingSettings {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    contactEmail: '', forwardTo: '', directNumber: '', autoReply: true, messagesPerMonth: 4,
    keywordReplies: 'twilio', timeZones: [Object.hasOwn(TIME_ZONES, here) ? here : 'America/New_York'],
    startHour: 10, endHour: 19, dailyCap: 250, secondsBetween: 2, signupOpen: false, cloudSending: false, sendVia: 'twilio',
  };
}

export const textingSettings = (db: DB): TextingSettings => ({ ...defaults(), ...read(db, 'settings', {}) });

const whole = (value: unknown, low: number, high: number, what: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < low || n > high) throw new UserError(msg('{what} must be from {low} to {high}.', { what: what, low: low, high: high }));
  return n;
};

export function saveTextingSettings(db: DB, input: Partial<TextingSettings>, actor: string): TextingSettings {
  const next = { ...textingSettings(db) };
  if (input.contactEmail !== undefined) next.contactEmail = normalizeEmail(String(input.contactEmail)) ?? '';
  for (const key of ['forwardTo', 'directNumber'] as const) {
    if (input[key] !== undefined) next[key] = normalizePhone(String(input[key])) ?? '';
  }
  if (input.autoReply !== undefined) next.autoReply = Boolean(input.autoReply);
  if (input.signupOpen !== undefined) next.signupOpen = Boolean(input.signupOpen);
  if (input.cloudSending !== undefined) next.cloudSending = Boolean(input.cloudSending);
  if (input.sendVia !== undefined) next.sendVia = input.sendVia === 'phone' ? 'phone' : 'twilio';
  // From an iPhone nobody else answers STOP, and the Worker has no phone to send from.
  if (next.sendVia === 'phone') {
    next.keywordReplies = 'app';
    next.cloudSending = false;
    next.autoReply = false;
  }
  if (input.keywordReplies !== undefined && next.sendVia !== 'phone') next.keywordReplies = input.keywordReplies === 'app' ? 'app' : 'twilio';
  if (input.messagesPerMonth !== undefined) next.messagesPerMonth = whole(input.messagesPerMonth, 1, 30, msg('Messages per month'));
  if (input.dailyCap !== undefined) next.dailyCap = whole(input.dailyCap, 1, 2000, msg('The daily limit'));
  if (input.secondsBetween !== undefined) next.secondsBetween = whole(input.secondsBetween, 1, 60, msg('Seconds between texts'));
  if (input.startHour !== undefined) next.startHour = whole(input.startHour, EARLIEST_HOUR, LATEST_HOUR - 1, msg('The first hour'));
  if (input.endHour !== undefined) next.endHour = whole(input.endHour, EARLIEST_HOUR + 1, LATEST_HOUR, msg('The last hour'));
  if (input.timeZones !== undefined) {
    next.timeZones = [...new Set(input.timeZones)].filter((z) => Object.hasOwn(TIME_ZONES, z));
    if (!next.timeZones.length) throw new UserError(msg('Choose at least one time zone.'));
  }
  if (next.startHour >= next.endHour) throw new UserError(msg('The first hour must be before the last.'));
  if (!hoursOverlap(next)) throw new UserError(msg('Those hours never fall in every chosen time zone at once. Widen them.'));
  write(db, 'settings', next);
  audit(db, actor, 'texting.settings');
  return next;
}

interface Saved {
  accountSid: string;
  sealedToken: string;
  sender: string;
  number: string;
}

export const savedCredentials = (db: DB) => read<Saved | null>(db, 'twilio', null);

export function credentials(db: DB, box: SecretBox): Credentials | null {
  const saved = savedCredentials(db);
  return saved && { accountSid: saved.accountSid, sender: saved.sender, number: saved.number, authToken: box.open(saved.sealedToken) };
}

export function saveCredentials(
  db: DB, box: SecretBox, input: { accountSid?: string; authToken?: string; sender?: string; number?: string }, actor: string,
): void {
  const before = savedCredentials(db);
  const accountSid = String(input.accountSid ?? '').trim();
  const token = String(input.authToken ?? '').trim();
  const number = normalizePhone(String(input.number ?? '')) ?? '';
  const sender = String(input.sender ?? '').trim() || number;
  if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) throw new UserError(msg('The Account SID starts with AC and has 34 characters.'));
  if (!number) throw new UserError(msg('Enter your Twilio phone number.'));
  if (sender !== number && !/^MG[0-9a-fA-F]{32}$/.test(sender)) {
    throw new UserError(msg('Leave the sender empty, or enter a Messaging Service SID starting with MG.'));
  }
  // A blank token keeps the saved one, but never for a different account.
  const sealedToken = token ? box.seal(token) : before?.accountSid === accountSid ? before.sealedToken : '';
  if (!sealedToken) throw new UserError(msg('Enter the Auth Token.'));
  write(db, 'twilio', { accountSid, sealedToken, sender, number } satisfies Saved);
  write(db, 'verified', false);
  audit(db, actor, 'texting.credentials');
}
