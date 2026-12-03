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
