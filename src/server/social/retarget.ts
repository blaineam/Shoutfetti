// Which account connected straight to a network stands in for a SmartPost one.
import { msg } from '../../shared/i18n/core.ts';
import { type Destination, placeOf, type SocialAccount } from '../../shared/social.ts';

const normal = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The account connected straight to the network that stands in for a SmartPost one, or why there is none. */
export function directFor(known: SocialAccount[], from: SocialAccount, map: Record<string, number> = {}): { account: SocialAccount } | { problem: string } {
  const name = from.name || from.platform;
  const chosen = map[String(from.id)];
  const same = known.filter((a) => placeOf(a) === 'direct' && a.platform === from.platform);
  if (chosen) {
    const found = same.find((a) => a.id === chosen);
    return found ? { account: found } : { problem: msg('The account chosen for {account} is not connected directly.', { account: name }) };
  }
  if (!same.length) return { problem: msg('{account} has no matching account connected directly. Connect it under Social first.', { account: name }) };
  if (same.length === 1) return { account: same[0]! };
  const wanted = normal(name);
  const exact = same.filter((a) => normal(a.name) === wanted);
  if (exact.length === 1) return { account: exact[0]! };
  const near = same.filter((a) => wanted.length >= 6 && normal(a.name).length >= 6 && (normal(a.name).includes(wanted) || wanted.includes(normal(a.name))));
  if (near.length === 1) return { account: near[0]! };
  return { problem: msg('Several accounts connected directly could stand in for {account}. Say which one.', { account: name }) };
}


/** A post's accounts, each swapped for the one connected directly when it is a SmartPost one. Accounts already direct stay. */
export function retarget(known: SocialAccount[], destinations: Destination[], map: Record<string, number> = {}): { destinations: Destination[] } | { problem: string } {
  const out: Destination[] = [];
  for (const d of destinations) {
    const from = known.find((a) => a.id === d.accountId);
    if (!from) return { problem: msg('An account in this post is no longer connected.') };
    if (placeOf(from) === 'direct') { out.push(d); continue; }
    const target = directFor(known, from, map);
    if ('problem' in target) return target;
    if (!out.some((o) => o.accountId === target.account.id)) out.push({ ...d, accountId: target.account.id });
  }
  return { destinations: out };
}
