// A Cloudflare Tunnel gives Shoutfetti a public https address without opening the router.
// These follow Cloudflare's guide for "locally-managed" tunnels. Shoutfetti keeps its own
// settings file, so a tunnel already on this computer is left alone.
// https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/

export const TUNNEL_CONFIG = 'shoutfetti.yml';

/** Accepts what people paste: with or without https://, with a trailing slash. */
export function cleanHostname(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const label = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
  const parts = host.split('.');
  if (host.length > 253 || parts.length < 2 || !parts.every((p) => label.test(p)) || !/[a-z]/.test(parts.at(-1)!)) return null;
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.trycloudflare.com') ? null : host;
}

export const cleanTunnelName = (input: string): string | null => {
  const name = input.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,50}$/.test(name) ? name : null;
};

export interface Tunnel {
  id: string;
  name: string;
}

export function parseTunnelList(json: string): Tunnel[] {
  const data = JSON.parse(json || '[]') as Array<{ id?: string; name?: string; deleted_at?: string }> | null;
  return (data ?? [])
    .filter((t) => t.id && t.name && (!t.deleted_at || t.deleted_at.startsWith('0001-')))
    .map((t) => ({ id: t.id!, name: t.name! }));
}

const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function tunnelConfig(id: string, credentialsFile: string, hostname: string, port: number): string {
  return `# Made by "npm run setup" for Shoutfetti.
tunnel: ${id}
credentials-file: ${quoted(credentialsFile)}
ingress:
  - hostname: ${hostname}
    service: http://localhost:${port}
  - service: http_status:404
`;
}
