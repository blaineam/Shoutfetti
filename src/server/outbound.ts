// Connections to a server that the person using Shoutfetti names: their mail server, their mailbox, their Haven agent, a picture's address.
//
// On someone's own computer these may be anywhere, a mail server at home included. The hosted service runs next to machines that have
// nothing to do with its customers, so there only public addresses are used: the name is looked up once, every address it has must be a
// public one, and the connection goes to the address that was checked. The name is still what the server's certificate has to match.
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { msg } from '../shared/i18n/core.ts';

export type Resolver = (host: string) => Promise<Array<{ address: string; family: number }>>;
const everyAddress: Resolver = (host) => lookup(host, { all: true });

let publicOnly = false;
let resolver = everyAddress;
/** Called once, at start, by the processes of the hosted edition that work for a customer. Nothing else calls it. */
export function usePublicAddressesOnly(on = true, resolve: Resolver = everyAddress): void {
  publicOnly = on;
  resolver = resolve;
}
export const publicAddressesOnly = (): boolean => publicOnly && !own;

let own = false;
/**
 * An operator's own workspace may use servers on the service's network, as on a self-hosted install: it is theirs. Set for a workspace's own
 * process, and by the send worker for the one envelope in hand.
 */
export function onOwnNetwork(on: boolean): void {
  own = on;
}
export const isOnOwnNetwork = (): boolean => own;

/** A first check on a name that was typed. The address it leads to is checked again every time a connection is made. */
export function isPublicName(host: string): boolean {
  if (isIP(host)) return isPublicAddress(host);
  // A name that is only numbers and dots is an address written some other way.
  if (/^[\d.]+$/.test(host) || /^0x/i.test(host) || host.includes(':')) return false;
  return host.includes('.') && !/(^|\.)(localhost|local|internal|lan|home\.arpa)\.?$/i.test(host);
}

/** What a mail server or mailbox listens on: the standard ports and the alternates big providers offer. */
export const MAIL_PORTS = { smtp: [25, 465, 587, 2465, 2525, 2587], imap: [143, 993] };

export class NotReachable extends Error {
  constructor() {
    super('That address cannot be used here.');
  }
}

const reserved = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) reserved.addSubnet(net, bits, 'ipv4');
// Of IPv6 only 2000::/3 is public, less the parts that carry an IPv4 address inside or are for examples. That leaves out ::1, fe80::, fc00::,
// ff00:: and every form with an IPv4 address in it.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) reserved.addSubnet(net, bits, 'ipv6');

/** Whether an address is out on the public internet. Anything not understood is not. */
export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !reserved.check(address, 'ipv4');
  if (isIP(address) !== 6 || address.includes('%')) return false;
  if (!global6.check(address, 'ipv6') || reserved.check(address, 'ipv6')) return false;
  // At home every machine has a public IPv6 address of its own, so the network this one is on counts as private.
  const mine = new BlockList();
  for (const i of Object.values(networkInterfaces()).flat()) if (i?.family === 'IPv6' && i.cidr) mine.addSubnet(i.address, Number(i.cidr.split('/')[1]), 'ipv6');
  return !mine.check(address, 'ipv6');
}

/** The one address to connect to for a host. Refused unless every address the name has is a public one. */
export async function publicAddress(host: string): Promise<string> {
  const name = host.replace(/^\[|\]$/g, '');
  const found = isIP(name) ? [{ address: name, family: isIP(name) }] : await resolver(name);
  if (!found.length || !found.every((a) => isPublicAddress(a.address))) throw new NotReachable();
  return (found.find((a) => a.family === 4) ?? found[0]!).address;
}

/** Where to connect for a saved mail server: the address, and the name its certificate must be for. */
export async function mailTarget(which: keyof typeof MAIL_PORTS, server: { host: string; port: number }): Promise<{ host: string; servername?: string }> {
  if (!publicAddressesOnly()) return { host: server.host };
  if (!MAIL_PORTS[which].includes(server.port)) throw new NotReachable();
  const host = await publicAddress(server.host);
  return isIP(server.host) ? { host } : { host, servername: server.host };
}

/** The one answer the hosted edition gives when a mail server or mailbox cannot be used, whatever the reason. */
export const mailServerProblem = (): string =>
  msg('The mail server could not be reached or did not accept the sign-in. Check its name, port, security setting, user name and password.');

/** `fetch` for an address someone else chose. In the hosted edition: https only, and a checked address, also after a redirect. */
export async function fetchNamed(input: string | URL, init: RequestInit = {}, hops = 5): Promise<Response> {
  if (!publicAddressesOnly()) return fetch(input, init);
  const asked = new Request(input, { ...init, ...(init.body ? { duplex: 'half' } : {}) } as RequestInit);
  const url = new URL(asked.url);
  if (url.protocol !== 'https:') throw new NotReachable();
  const name = url.hostname.replace(/^\[|\]$/g, '');
  const host = await publicAddress(name);
  return new Promise((resolve, reject) => {
    const out = request({
      host, port: url.port || 443, path: url.pathname + url.search, method: asked.method, agent: false, signal: asked.signal,
      headers: { ...Object.fromEntries(asked.headers), host: url.host, 'accept-encoding': 'identity' }, ...(isIP(name) ? {} : { servername: name }),
    }, (answer) => {
      const status = answer.statusCode ?? 0;
      if (status < 200 || (status >= 300 && status < 400)) {
        answer.destroy();
        const next = answer.headers.location;
        if (!next || !hops || asked.redirect !== 'follow' || asked.method !== 'GET') return reject(new NotReachable());
        const onward = new Headers(asked.headers);
        onward.delete('authorization');
        // A redirect that cannot be read as an address is refused like any other failure.
        return resolve(Promise.resolve().then(() => fetchNamed(new URL(next, url), { headers: onward, signal: asked.signal }, hops - 1)));
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(answer.headers)) if (value !== undefined) headers.set(key, String(value));
      const empty = status === 204 || status === 205 || asked.method === 'HEAD';
      if (empty) answer.resume();
      resolve(new Response(empty ? null : Readable.toWeb(answer) as ReadableStream, { status, headers }));
    });
    out.on('error', reject);
    if (asked.body) pipeline(Readable.fromWeb(asked.body as never), out).catch(reject);
    else out.end();
  });
}
