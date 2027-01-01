// A hosted workspace runs on the service's own network, so the mail server a customer names must be one on the public internet.
// A self-hosted install never turns this on: a mail server at home or on the same computer is normal there.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blocked.addSubnet(net, bits, 'ipv4');
// Loopback, unspecified, translated IPv4, unique-local, link-local and multicast. (An IPv4 address written as ::ffff:… is judged by the
// IPv4 rules above: BlockList does that itself, and a rule for ::ffff:0:0/96 would match every IPv4 address.)
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 9], ['ff00::', 8]] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** A first check on what was typed. The address a name leads to is checked again every time a connection is made. */
export function isPublicName(host: string): boolean {
  if (isIP(host)) return isPublicAddress(host);
  // A name that is only numbers and dots is an address written some other way.
  if (/^[\d.]+$/.test(host) || /^0x/i.test(host) || host.includes(':')) return false;
  return host.includes('.') && !/(^|\.)(localhost|local|internal|lan|home\.arpa)\.?$/i.test(host);
}

let publicOnly = false;
/** Turned on once, by a hosted workspace's own process. */
export function requirePublicMailServers(on = true): void {
  publicOnly = on;
}
export function publicMailServersOnly(): boolean {
  return publicOnly;
}

/**
 * What to connect to for a mail server's name. Hosted, it is an address that was just checked (so a name cannot change its answer
 * between the check and the connection) and the name is kept for the certificate.
 */
export async function mailTarget(host: string, resolve: (name: string) => Promise<Array<{ address: string }>> = (name) => lookup(name, { all: true })): Promise<{ host: string; servername?: string }> {
  if (!publicOnly) return { host };
  const refused = () => Object.assign(new Error('ENOTFOUND: that is not a mail server on the public internet.'), { code: 'ENOTFOUND' });
  if (!isPublicName(host)) throw refused();
  if (isIP(host)) return { host };
  const found = await resolve(host);
  if (!found.length || !found.every((a) => isPublicAddress(a.address))) throw refused();
  return { host: found[0]!.address, servername: host };
}
