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
