// Rules that the computer's sender and the Cloudflare Worker's sender must agree on, so there
// is one copy of them: when texts may go out, and what Twilio's answers mean.
import { msg } from './i18n/core.ts';

// "Quiet hours": campaigns go out only when it is daytime in every time zone customers are in.
export interface Hours {
  timeZones: string[];
  startHour: number;
  endHour: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function hourIn(zone: string, at: number): number {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
    formats.set(zone, format);
  }
  return Number(format.format(at));
}

export const isOpen = (hours: Hours, at: number): boolean =>
  hours.timeZones.every((zone) => {
    const hour = hourIn(zone, at);
    return hour >= hours.startHour && hour < hours.endHour;
  });

/** The next time sending is allowed, to the quarter hour, or null if never within two days. */
export function nextOpen(hours: Hours, at: number): number | null {
  if (isOpen(hours, at)) return at;
  const quarter = 15 * 60 * 1000;
  for (let t = Math.ceil(at / quarter) * quarter; t < at + 48 * 3600 * 1000; t += quarter) if (isOpen(hours, t)) return t;
  return null;
}

/** Checked in both winter and summer. */
export const hoursOverlap = (hours: Hours): boolean =>
  [Date.UTC(2027, 0, 15), Date.UTC(2027, 6, 15)].every((day) => nextOpen(hours, day) !== null);

export type Outcome = 'rejected' | 'busy' | 'auth' | 'unknown';

/**
 * What an answer from Twilio's messages API means.
 * rejected: Twilio refused it, so it was not sent. busy: refused for now.
 * auth: the sign-in is wrong. unknown: it may or may not have been accepted.
 */
export function outcomeFor(status: number, data: { code?: unknown; message?: unknown } | null): { outcome: Outcome; code: number | null; message: string } {
  const code = data?.code ? Number(data.code) : null;
  const detail = msg('Twilio answered {status}{value}', { status, value: code ? msg(' (error {code})', { code }) : '' });
  if (status === 401 || status === 403) return { outcome: 'auth', code, message: msg('{detail}. Check the account sign-in.', { detail }) };
  if (status === 429) return { outcome: 'busy', code, message: detail };
  if (status >= 400 && status < 500 && status !== 408) {
    return { outcome: 'rejected', code, message: `${detail}${data?.message ? `: ${String(data.message).slice(0, 200)}` : ''}` };
  }
  return { outcome: 'unknown', code, message: detail };
}

/** Twilio's delivery report words, in the order a message can only move forward. */
export const finalDelivery = (status: string): 'delivered' | 'undelivered' | 'failed' | null =>
  status === 'delivered' ? 'delivered' : status === 'undelivered' ? 'undelivered' : status === 'failed' ? 'failed' : null;
