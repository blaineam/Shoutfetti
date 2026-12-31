// Which version of an app each store is really offering, read from the store's own public pages. Only these fixed addresses are ever
// contacted, and what goes into them is checked first, so a campaign can never make Shoutfetti fetch something else.
import { msg } from '../../shared/i18n/core.ts';
import type { ReleaseGate } from '../../shared/social.ts';
import { UserError } from '../normalize.ts';

const SHAPES: Record<ReleaseGate['store'], RegExp> = {
  apple: /^(\d{6,12}|[A-Za-z][\w-]*(\.[\w-]+)+)$/, play: /^[A-Za-z][\w]*(\.[\w]+)+$/, microsoft: /^[A-Z0-9]{12}$/i, github: /^[\w.-]{1,60}\/[\w.-]{1,100}$/, manual: /^$/,
};
const VERSION = /^\d{1,5}(\.\d{1,6}){1,3}$/;

export function cleanGate(input: unknown, version: string): ReleaseGate {
  const g = (input ?? {}) as Partial<Record<keyof ReleaseGate, unknown>>;
  const store = String(g.store ?? '') as ReleaseGate['store'];
  const id = String(g.id ?? '').trim();
  const minimum = String(g.minimum ?? version).trim();
  if (!Object.hasOwn(SHAPES, store) || !SHAPES[store].test(id)) throw new UserError(msg('A platform needs a store Shoutfetti can check, and the app’s number or name there.'));
  if (!VERSION.test(minimum)) throw new UserError(msg('A version is numbers with dots, like 1.4.0.'));
  const files = (Array.isArray(g.files) ? g.files : []).map((f) => String(f).toLowerCase().slice(0, 60)).filter(Boolean).slice(0, 10);
  return { store, id, minimum, ...(files.length ? { files } : {}), ...(g.mac === true ? { mac: true } : {}), ...(g.free === true ? { free: true } : {}) };
}

/** Compares only as many numbers as were asked for: the Microsoft Store's 1.4.0.0 is 1.4.0. */
export function atLeast(found: string, wanted: string): boolean {
  const a = found.split('.').map(Number);
  const b = wanted.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i]!;
  return true;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The newest version the store offers to everyone, or '' when it has none yet. Throws when the store could not be read. */
export async function storeVersion(gate: ReleaseGate, fetcher: Fetcher = fetch): Promise<string> {
  const get = async (url: string): Promise<Response> => {
    const r = await fetcher(url, { headers: { 'User-Agent': 'Shoutfetti', Accept: '*/*' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
    return r;
  };
  if (gate.store === 'apple') {
    const r = await get(`https://itunes.apple.com/lookup?${/^\d+$/.test(gate.id) ? 'id' : 'bundleId'}=${gate.id}&country=us${gate.mac ? '&entity=macSoftware' : ''}&t=${Date.now()}`);
    const found = (await r.json()) as { results?: Array<{ version?: string; price?: number }> };
    const app = found.results?.[0];
    return gate.free && app?.price !== 0 ? '' : String(app?.version ?? '');
  }
  if (gate.store === 'play') {
    const r = await get(`https://play.google.com/store/apps/details?id=${gate.id}&hl=en&gl=US`);
    return r.status === 404 ? '' : /\[\[\["(\d+(?:\.\d+)+)"\]\]/.exec(await r.text())?.[1] ?? '';
  }
  if (gate.store === 'microsoft') {
    const r = await get(`https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${gate.id}&market=US&languages=en-us`);
    if (r.status === 404) return '';
    const versions = [...(await r.text()).matchAll(/"PackageFullName":"[^"_]+_(\d+(?:\.\d+)+)_/g)].map((m) => m[1]!);
    return versions.sort((a, b) => (atLeast(a, b) ? -1 : 1))[0] ?? '';
  }
  if (gate.store === 'github') {
    const r = await get(`https://api.github.com/repos/${gate.id}/releases?per_page=30`);
    if (r.status === 404) return '';
    const releases = (await r.json()) as Array<{ tag_name: string; draft: boolean; prerelease: boolean; assets: Array<{ name: string }> }>;
    // A test build is never a release, whatever its tag is marked as.
    const plain = releases.filter((x) => !x.draft && !x.prerelease && !/-(rc|beta|alpha)/i.test(x.tag_name)
      && (!gate.files || x.assets.some((a) => gate.files!.some((f) => a.name.toLowerCase().includes(f)))));
    const versions = plain.flatMap((x) => /(\d+(?:\.\d+)+)$/.exec(x.tag_name)?.[1] ?? []);
    return versions.sort((a, b) => (atLeast(a, b) ? -1 : 1))[0] ?? '';
  }
  return '';
}
