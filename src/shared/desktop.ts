// What each network accepts as the address it sends people back to after they sign in, when Shoutfetti runs in the desktop app
// (so that address is on this computer). Checked against each network's developer documentation; docs/DESKTOP.md has the sources.
import type { NetworkId } from './networkLinks.ts';

/**
 * loopback  the network takes http://localhost:<port> (the app's own address).
 * ip        it takes only http://127.0.0.1:<port>, not "localhost". Shoutfetti then uses that form for this network.
 * dev       http loopback works while the network's app is in development mode; once the app is live it needs the https relay.
 * relay     it wants an https address: use the relay page on your Cloudflare Worker (docs/DESKTOP.md).
 * none      there is no sign-in return address (Bluesky uses an app password).
 */
export type RedirectKind = 'loopback' | 'ip' | 'dev' | 'relay' | 'none';

export const REDIRECT_KIND: Record<NetworkId, RedirectKind> = {
  x: 'ip',
  youtube: 'loopback',
  pinterest: 'loopback',
  meta: 'dev',
  instagram: 'dev',
  threads: 'relay',
  tiktok: 'relay',
  linkedin: 'relay',
  bluesky: 'none',
};

/** The address to register for a network, from the app's own loopback address (or the https relay, which wins). */
export function redirectBaseFor(network: NetworkId, base: string, relay: boolean): string {
  if (relay) return base;
  return REDIRECT_KIND[network] === 'ip' ? base.replace('//localhost', '//127.0.0.1') : base;
}
