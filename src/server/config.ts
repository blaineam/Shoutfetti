import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { redirectBaseFor } from '../shared/desktop.ts';
import type { NetworkId } from '../shared/networkLinks.ts';

export interface Config {
  /** The exact address people type, e.g. https://desk.example.com. Passkeys are tied to it. */
  origin: string;
  /**
   * The address customers and Twilio use: sign-up pages, pictures, webhooks, links in messages.
   * It is `origin` unless the public pages live on a Cloudflare Worker (see `edge`).
   */
  publicOrigin: string;
  /** Managed edition: this process's workspace id, so a public picture address can name its workspace (see texting/public-media.ts). */
  workspaceId?: number;
  /** Set when a Cloudflare Worker is the public front desk. Your computer then only dials out. */
  edge: { url: string; key: string } | null;
  /**
   * The start of the addresses networks send people back to after they sign in, e.g. https://desk.example.com. It is `origin`
   * unless a network will not take this computer's own address (see docs/DESKTOP.md): then an https page of yours passes it on.
   */
  redirectBase: string;
  /** True when an https address of yours was chosen for sign-in returns, instead of this computer's own. */
  redirectRelay: boolean;
  /** Running inside the desktop app (see desktop.ts). */
  desktop: boolean;
  rpID: string;
  port: number;
  host: string;
  dataDir: string;
  backupDir: string;
  webDir: string;
  /** Where Twilio's API is. Only ever changed to a pretend one on this computer, for testing. */
  twilioApi: string;
  telnyxApi: string;
  metaApi: string;
  xApi: string;
  blueskyApi: string;
  /** Empty for the real LinkedIn, Pinterest and Threads. For tests, a pretend server on this computer. */
  networksApi: string;
  googleApi: string;
  tiktokApi: string;
  simulated: boolean;
  /** Where SmartPost's API is. Only ever changed to a pretend one on this computer. */
  smartpostApi: string;
  socialSimulated: boolean;
}

export const EDGE_KEY_FILE = 'edge.key';

/** The secret that lets this computer read the Worker's queue. Only this file and the Worker have it. */
export function readEdgeKey(dataDir: string): string | null {
  try {
    return readFileSync(join(dataDir, EDGE_KEY_FILE), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** What "npm run setup" chose. Environment variables win over it. */
function chosen(dataDir: string): { origin?: string; port?: number; redirectBase?: string; edge?: { url?: string } } {
  let text: string;
  try {
    text = readFileSync(join(dataDir, 'config.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return {};
    throw error;
  }
  try {
    return JSON.parse(text) as { origin?: string; port?: number; redirectBase?: string; edge?: { url?: string } };
  } catch {
    // Guessing the address would break sign-ins, so say so.
    throw new Error(`${join(dataDir, 'config.json')} is damaged. Run "npm run setup" again, or delete the file.`);
  }
}

/** Where the data lives, without reading anything in it. */
export const dataDirFrom = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.SHOUTFETTI_DATA || join(homedir(), '.shoutfetti'));

/**
 * `edgeKey` is the Worker's key when it comes from the encrypted database instead of a file; `locked` reads the settings that do not
 * need it (address, port, folders) from an install that has not been unlocked yet.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, { edgeKey, locked }: { edgeKey?: string | null; locked?: boolean } = {}): Config {
  const dataDir = dataDirFrom(env);
  const file = chosen(dataDir);
  const port = Number(env.SHOUTFETTI_PORT || file.port || 8787);
  const url = new URL(env.SHOUTFETTI_ORIGIN || file.origin || `http://localhost:${port}`);
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !local) {
    throw new Error('SHOUTFETTI_ORIGIN must use https:// unless it is localhost.');
  }
  if (/^[\d.]+$|^\[/.test(url.hostname)) {
    throw new Error('Passkeys need a name, not an IP address. Use http://localhost or your domain.');
  }
  const edgeUrl = env.SHOUTFETTI_EDGE_URL || file.edge?.url;
  let edge: Config['edge'] = null;
  if (edgeUrl && !locked) {
    const address = new URL(edgeUrl);
    const key = edgeKey || readEdgeKey(dataDir);
    // Plain http only for trying the Worker on this computer (wrangler dev).
    const loopback = ['localhost', '127.0.0.1'].includes(address.hostname);
    if (address.protocol !== 'https:' && !loopback) throw new Error('The Cloudflare Worker address must use https://.');
    if (!key) throw new Error(`The Worker's key is missing (${join(dataDir, EDGE_KEY_FILE)}). Run "npm run setup" again.`);
    edge = { url: address.origin, key };
  }
  const twilioApi = new URL(env.SHOUTFETTI_TWILIO_API || 'https://api.twilio.com');
  const simulated = twilioApi.origin !== 'https://api.twilio.com';
  // The Twilio sign-in is sent to this address, so it may only be the real one or this computer.
  if (simulated && !['127.0.0.1', 'localhost'].includes(twilioApi.hostname)) {
    throw new Error('SHOUTFETTI_TWILIO_API can only point to a simulator on this computer.');
  }
  const telnyxApi = new URL(env.SHOUTFETTI_TELNYX_API || 'https://api.telnyx.com');
  const telnyxSimulated = telnyxApi.origin !== 'https://api.telnyx.com';
  // The Telnyx key is sent to this address, so it may only be the real one or this computer.
  if (telnyxSimulated && !['127.0.0.1', 'localhost'].includes(telnyxApi.hostname)) {
    throw new Error('SHOUTFETTI_TELNYX_API can only point to a simulator on this computer.');
  }
  const metaApi = new URL(env.SHOUTFETTI_META_API || 'https://graph.facebook.com');
  const metaSimulated = metaApi.origin !== 'https://graph.facebook.com';
  // The Facebook tokens are sent to this address, so it may only be the real one or this computer.
  if (metaSimulated && !['127.0.0.1', 'localhost'].includes(metaApi.hostname)) {
    throw new Error('SHOUTFETTI_META_API can only point to a simulator on this computer.');
  }
  const blueskyApi = new URL(env.SHOUTFETTI_BLUESKY_API || 'https://bsky.social');
  if (blueskyApi.origin !== 'https://bsky.social' && !['127.0.0.1', 'localhost'].includes(blueskyApi.hostname)) {
    throw new Error('SHOUTFETTI_BLUESKY_API may only be changed to an address on this computer, for testing.');
  }
  const networksApi = env.SHOUTFETTI_NETWORKS_API ? new URL(env.SHOUTFETTI_NETWORKS_API) : null;
  // Sign-in tokens are sent to this address, so it may only be this computer, for testing.
  if (networksApi && !['127.0.0.1', 'localhost'].includes(networksApi.hostname)) {
    throw new Error('SHOUTFETTI_NETWORKS_API may only be changed to an address on this computer, for testing.');
  }
  const xApi = new URL(env.SHOUTFETTI_X_API || 'https://api.x.com');
  const xSimulated = xApi.origin !== 'https://api.x.com';
  // The X sign-in is sent to this address, so it may only be the real one or this computer.
  if (xSimulated && !['127.0.0.1', 'localhost'].includes(xApi.hostname)) {
    throw new Error('SHOUTFETTI_X_API can only point to a simulator on this computer.');
  }
  const googleApi = new URL(env.SHOUTFETTI_GOOGLE_API || 'https://www.googleapis.com');
  const googleSimulated = googleApi.origin !== 'https://www.googleapis.com';
  // The Google sign-in is sent to this address, so it may only be the real one or this computer.
  if (googleSimulated && !['127.0.0.1', 'localhost'].includes(googleApi.hostname)) {
    throw new Error('SHOUTFETTI_GOOGLE_API can only point to a simulator on this computer.');
  }
  const tiktokApi = new URL(env.SHOUTFETTI_TIKTOK_API || 'https://open.tiktokapis.com');
  const tiktokSimulated = tiktokApi.origin !== 'https://open.tiktokapis.com';
  // The TikTok sign-in is sent to this address, so it may only be the real one or this computer.
  if (tiktokSimulated && !['127.0.0.1', 'localhost'].includes(tiktokApi.hostname)) {
    throw new Error('SHOUTFETTI_TIKTOK_API can only point to a simulator on this computer.');
  }
  const smartpostApi = new URL(env.SHOUTFETTI_SMARTPOST_API || 'https://api.smartpostapp.com');
  const socialSimulated = smartpostApi.origin !== 'https://api.smartpostapp.com';
  // The SmartPost token is sent to this address, so it may only be the real one or this computer.
  if (socialSimulated && !['127.0.0.1', 'localhost'].includes(smartpostApi.hostname)) {
    throw new Error('SHOUTFETTI_SMARTPOST_API can only point to a simulator on this computer.');
  }
  const base = env.SHOUTFETTI_REDIRECT_BASE || file.redirectBase;
  let redirectBase = url.origin;
  if (base) {
    const address = new URL(base);
    if (address.protocol !== 'https:') throw new Error('SHOUTFETTI_REDIRECT_BASE must use https://.');
    redirectBase = `${address.origin}${address.pathname.replace(/\/+$/, '')}`;
  }
  return {
    origin: url.origin,
    redirectBase,
    redirectRelay: Boolean(base),
    desktop: Boolean(env.SHOUTFETTI_DESKTOP_TOKEN),
    ...(/^\d{1,9}$/.test(env.SHOUTFETTI_WORKSPACE_ID ?? '') ? { workspaceId: Number(env.SHOUTFETTI_WORKSPACE_ID) } : {}),
    publicOrigin: edge?.url ?? (env.SHOUTFETTI_PUBLIC_ORIGIN ? publicOriginOf(env.SHOUTFETTI_PUBLIC_ORIGIN) : url.origin),
    edge,
    rpID: url.hostname,
    port,
    host: env.SHOUTFETTI_HOST || '127.0.0.1',
    dataDir,
    backupDir: resolve(env.SHOUTFETTI_BACKUPS || join(dataDir, 'backups')),
    webDir: resolve(import.meta.dirname, '../../web/dist'),
    twilioApi: twilioApi.origin,
    telnyxApi: telnyxApi.origin,
    metaApi: metaApi.origin,
    xApi: xApi.origin,
    blueskyApi: blueskyApi.origin,
    networksApi: networksApi ? networksApi.origin : '',
    googleApi: googleApi.origin,
    tiktokApi: tiktokApi.origin,
    simulated: simulated || telnyxSimulated,
    smartpostApi: smartpostApi.origin,
    socialSimulated: socialSimulated || metaSimulated || xSimulated || googleSimulated || tiktokSimulated,
  };
}

/** A separate public address (managed edition: the workspace's own hostname for sign-up pages and links). https, or localhost for tests. */
function publicOriginOf(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.hostname === 'localhost' || url.hostname.endsWith('.localhost'))) throw new Error('SHOUTFETTI_PUBLIC_ORIGIN must use https://.');
  return url.origin;
}

/** The address to give a network as the place people come back to after signing in. */
export const redirectFor = (config: Config, network: NetworkId, path: string): string =>
  `${config.desktop ? redirectBaseFor(network, config.redirectBase, config.redirectRelay) : config.redirectBase}${path}`;
