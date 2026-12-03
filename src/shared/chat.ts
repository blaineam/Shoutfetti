// Shared by the app and the Cloudflare Worker, so both decide the same way which websites may use the chat.

/** Whether a page's address is one the owner listed. `https://*.example.com` stands for any subdomain. */
export function originAllowed(origins: readonly string[], origin: string | null | undefined): boolean {
  if (!origin) return false;
  const given = origin.toLowerCase();
  return origins.some((allowed) => {
    if (!allowed.includes('*')) return allowed === given;
    const pattern = allowed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\*', '[a-z0-9-]+(?:\\.[a-z0-9-]+)*');  // only the first * is a wildcard; any other is a plain character
    return new RegExp(`^${pattern}$`).test(given);
  });
}

export interface Findable { name: string; email: string; lastText: string; siteName: string; page: string; status: 'open' | 'closed'; unread: number; kind: 'chat' | 'message' }
/** 'all' is shown as Open: closed ones stay out of it until something new arrives. */
export type ChatFilter = 'all' | 'unread' | 'messages' | 'closed';

/** The conversations to show: by kind, then by words (every word must appear somewhere in the name, email, last message, website or page). */
export function filterConversations<T extends Findable>(list: readonly T[], filter: ChatFilter, search: string): T[] {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((c) => {
    if (filter === 'unread' && c.unread === 0) return false;
    if (filter === 'messages' && c.kind !== 'message') return false;
    if (filter === 'closed' ? c.status !== 'closed' : filter === 'all' && c.status === 'closed' && c.unread === 0) return false;
    const hay = `${c.name} ${c.email} ${c.lastText} ${c.siteName} ${c.page}`.toLocaleLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A conversation as plain text to keep or send, oldest first. `who` and `you` are how each side is named; times are formatted by the caller. */
export function chatTranscript(
  head: { who: string; email: string; site: string; page: string },
  lines: ReadonlyArray<{ sender: 'visitor' | 'owner'; body: string; at: number }>,
  names: { visitor: string; owner: string }, time: (at: number) => string,
): string {
  const top = [head.who, head.email, head.site, head.page].filter(Boolean).join(' · ');
  const body = lines.map((l) => `[${time(l.at)}] ${l.sender === 'owner' ? names.owner : names.visitor}: ${l.body.replace(/\r?\n/g, '\n    ')}`);
  return `${top}\n\n${body.join('\n')}\n`;
}

export interface Hours { enabled: boolean; days: number[]; from: string; to: string; zone: string }
export const NO_HOURS: Hours = { enabled: false, days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00', zone: 'UTC' };

/** Whether the owner takes chats at this moment. Off means always. `days` are 0 (Sunday) to 6; a `to` earlier than `from` runs past midnight into the next day. */
export function withinHours(hours: Hours, at: number): boolean {
  if (!hours.enabled) return true;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: hours.zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const minute = Number(get('hour')) * 60 + Number(get('minute'));
  const [fh, fm] = hours.from.split(':').map(Number) as [number, number];
  const [th, tm] = hours.to.split(':').map(Number) as [number, number];
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  if (from === to) return hours.days.includes(day);
  if (from < to) return hours.days.includes(day) && minute >= from && minute < to;
  return (hours.days.includes(day) && minute >= from) || (hours.days.includes((day + 6) % 7) && minute < to);
}
