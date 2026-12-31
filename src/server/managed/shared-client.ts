// Hosted edition, inside one workspace process: the service's own developer apps for X, YouTube and Meta.
//
// The workspace knows only each app's public client ID. The client SECRET stays in the control plane. When this process makes the
// one request that needs it (swapping a sign-in code or a refresh token for tokens), the secret is a stand-in, and that single
// request is relayed by the control plane, which swaps in the real secret and sends it to that network's own token address, no other.
// Before a post goes out through a shared app this process also asks the control plane for one unit of that network's allowance.
import { msg } from '../../shared/i18n/core.ts';
import { UserError } from '../normalize.ts';
import { SHARED_PLACEHOLDER, SHARED_SEALED } from '../secrets.ts';
import { provideApps } from '../social/settings.ts';
import { makeProof, PROOF_HEADER, WORKSPACE_HEADER } from './proof.ts';

export type SharedNetwork = 'meta' | 'instagram' | 'threads' | 'youtube' | 'x';
const SETTING: Record<SharedNetwork, (id: string) => [string, unknown]> = {
  x: (id) => ['xApp', { clientId: id, sealedSecret: `${SHARED_SEALED}x` }],
  youtube: (id) => ['youtubeApp', { clientId: id, sealedSecret: `${SHARED_SEALED}youtube` }],
  meta: (id) => ['metaApp', { appId: id, sealedSecret: `${SHARED_SEALED}meta` }],
  instagram: (id) => ['metaIgApp', { appId: id, sealedSecret: `${SHARED_SEALED}instagram` }],
  threads: (id) => ['threadsApp', { clientId: id, sealedSecret: `${SHARED_SEALED}threads`, pages: false }],
};
/** The network a connected account's platform posts through, where one of the shared apps is behind it. */
export const SHARED_OF_PLATFORM: Record<string, SharedNetwork> = { x: 'x', youtube: 'youtube', facebook: 'meta', instagram: 'instagram', threads: 'threads' };

export interface SharedClientOptions { id: number; secret: Buffer; broker: string; apps: Partial<Record<SharedNetwork, string>>; fetch?: typeof fetch; /** 'w' when the send worker asks for a workspace, with its own key. */ mode?: 'c' | 'w' }

export class SharedClient {
  readonly #o: SharedClientOptions;
  readonly #fetch: typeof fetch;
  constructor(o: SharedClientOptions) {
    this.#o = o;
    this.#fetch = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  get networks(): SharedNetwork[] { return Object.keys(this.#o.apps) as SharedNetwork[]; }

  /** Makes the app settings read as "saved, and the service's own", and refuses the customer's own. */
  provide(): void {
    provideApps(Object.fromEntries(this.networks.map((n) => SETTING[n](this.#o.apps[n]!))));
  }

  async #call(path: string, body: unknown): Promise<Response> {
    const headers = new Headers({ 'content-type': 'application/json', [WORKSPACE_HEADER]: String(this.#o.id) });
    headers.set(PROOF_HEADER, makeProof(this.#o.secret, this.#o.id, this.#o.mode ?? 'c', 'POST', path));
    return this.#fetch(`${this.#o.broker}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  }

  /** One unit of the allowance for a post, or a plain reason there is none. Called before every post through a shared app. */
  async consume(network: SharedNetwork, units = 1): Promise<void> {
    let r: Response;
    try {
      r = await this.#call('/cp/internal/shared/consume', { network, units });
    } catch {
      throw new UserError(msg('The service could not be reached to approve this post. It will not be sent. Try again in a few minutes.'), 503);
    }
    if (r.ok) return;
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new UserError(j.error ?? msg('This post was not approved.'), r.status);
  }

  /** A fetch that sends any request carrying the stand-in secret through the control plane, and everything else straight out. */
  wrapFetch(real: typeof fetch): typeof fetch {
    const has = (text: string) => text.includes(SHARED_PLACEHOLDER) || (/^Basic /.test(text) && Buffer.from(text.slice(6), 'base64').toString('utf8').includes(SHARED_PLACEHOLDER));
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined));
      const body = init?.body == null ? '' : typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : null;
      const carries = has(decodeURIComponent(url)) || [...headers.values()].some(has) || (body !== null && has(decodeURIComponent(body)));
      if (!carries) return real(input as RequestInfo, init);
      // fetch names a form's type itself, but what goes to the control plane is only its text.
      if (init?.body instanceof URLSearchParams && !headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
      if (body === null) throw new Error('A request that needs the service’s secret must have a plain text body.');
      const answer = await this.#call('/cp/internal/shared/relay', { method: init?.method ?? 'GET', url, headers: Object.fromEntries(headers), body });
      const relayed = (await answer.json().catch(() => null)) as { status: number; body: string; contentType?: string; error?: string } | null;
      if (!answer.ok || !relayed) throw new UserError(relayed?.error ?? msg('The service could not finish signing in to the network. Try again in a few minutes.'), answer.status || 502);
      return new Response(relayed.body, { status: relayed.status, headers: { 'content-type': relayed.contentType ?? 'application/json' } });
    }) as typeof fetch;
  }
}

/** Reads what the control plane gave this process, or null on a service that provides no shared apps (every other edition). */
export function sharedFromEnvironment(id: number, secret: Buffer, env: NodeJS.ProcessEnv): SharedClient | null {
  if (!env.SHOUTFETTI_SHARED_APPS || !env.SHOUTFETTI_BROKER) return null;
  const apps = JSON.parse(env.SHOUTFETTI_SHARED_APPS) as Partial<Record<SharedNetwork, string>>;
  return new SharedClient({ id, secret, broker: env.SHOUTFETTI_BROKER, apps });
}

let current: SharedClient | null = null;
export const setSharedClient = (client: SharedClient | null): void => { current = client; };
/** The client of this process, or null when the service provides no shared apps. */
export const sharedClient = (): SharedClient | null => current;
