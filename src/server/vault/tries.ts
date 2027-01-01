// Slowing down wrong tries at the doors that are open before anyone has signed in: unlocking, and the first-run code.
//
// Each caller is slowed down by their own wrong tries only, so a visitor's guesses do not hold up the owner. When wrong tries come in from
// many callers at once, everyone who comes in from outside waits a moment as well. Someone at the computer itself never does.
import { msg } from '../../shared/i18n/core.ts';
import { UserError } from '../normalize.ts';

/** A caller at this computer, or something already signed in. */
export const HERE = '';
const MAX_WAIT = 60_000;
const MANY = 20;
const MANY_WAIT = 2000;
const WINDOW = 60_000;
const KEPT = 1000;

export class Tries {
  readonly #clock: () => number;
  readonly #by = new Map<string, { failures: number; until: number }>();
  #recent: number[] = [];

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  check(caller: string): void {
    const now = this.#clock();
    this.#recent = this.#recent.filter((at) => at > now - WINDOW);
    const shared = caller !== HERE && this.#recent.length >= MANY ? this.#recent.at(-1)! + MANY_WAIT : 0;
    const wait = Math.max(this.#by.get(caller)?.until ?? 0, shared) - now;
    if (wait > 0) throw new UserError(msg('Too many wrong tries. Wait {seconds} seconds.', { seconds: Math.ceil(wait / 1000) }), 429);
  }

  /** After three, each wrong try has to wait twice as long as the one before, up to a minute. */
  failed(caller: string): void {
    const now = this.#clock();
    const failures = (this.#by.get(caller)?.failures ?? 0) + 1;
    this.#by.delete(caller);
    if (this.#by.size >= KEPT) this.#by.delete(this.#by.keys().next().value!);
    this.#by.set(caller, { failures, until: failures >= 3 ? now + Math.min(MAX_WAIT, 1000 * 2 ** (failures - 3)) : 0 });
    this.#recent.push(now);
  }

  passed(caller: string): void {
    this.#by.delete(caller);
  }
}

/**
 * Who a request comes from: what the tunnel or proxy in front says, or else the address it came from. A home line has a whole IPv6 network
 * of addresses, so that counts as one caller.
 */
export function callerOf(header: (name: string) => string | undefined, peer: string | undefined): string {
  const said = header('cf-connecting-ip') ?? header('x-forwarded-for')?.split(',').pop()?.trim();
  if (!said && (!peer || /^(127\.|::1$|::ffff:127\.)/.test(peer))) return HERE;
  const address = (said || peer!).slice(0, 64);
  if (!address.includes(':') || address.includes('.')) return address;
  const [head = '', tail] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - (tail ? tail.split(':').length : 0))).fill('0'), ...tail.split(':')];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
