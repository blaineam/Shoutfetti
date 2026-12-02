// Putting Shoutfetti's public pages on Cloudflare Workers (edge/worker.ts). These are the pure
// parts of that setup: names, settings files, and reading what Cloudflare's "wrangler" prints.
// The steps follow Cloudflare's documentation; setup has never been run against a real account.
// https://developers.cloudflare.com/workers/wrangler/commands/

/** Always the current 4.x, so an old copy on this computer is not used. */
export const WRANGLER = 'wrangler@4';
/** Old enough for every wrangler 4 release to accept. The Worker uses nothing newer. */
export const COMPATIBILITY_DATE = '2026-04-01';
export const EDGE_FOLDER = 'edge';

/** A Worker name: lower-case letters, numbers and dashes, as Cloudflare allows. */
export const cleanWorkerName = (input: string): string | null => {
  const name = input.trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/.test(name) ? name : null;
};

export interface EdgeNames {
  worker: string;
  database: string;
  files: string;
}

export const edgeNames = (worker: string): EdgeNames => ({ worker, database: `${worker}-queue`, files: `${worker}-pictures` });

export function edgeWranglerConfig(names: EdgeNames, workerFile: string, databaseId: string, filesId: string, hostname: string | null): string {
  return `${JSON.stringify({
    // Made by "npm run setup". Run it again after updating Shoutfetti to update the Worker.
    name: names.worker,
    main: workerFile,
    compatibility_date: COMPATIBILITY_DATE,
    workers_dev: hostname === null,
    ...(hostname ? { routes: [{ pattern: hostname, custom_domain: true }] } : {}),
    d1_databases: [{ binding: 'DB', database_name: names.database, database_id: databaseId }],
    kv_namespaces: [{ binding: 'FILES', id: filesId }],
    // Sends what the computer has handed over, once a minute (see edge/sender.ts).
    triggers: { crons: ['* * * * *'] },
    observability: { enabled: false },
  }, null, 2)}\n`;
}

/** `wrangler d1 list --json` */
export function findDatabase(json: string, name: string): string | null {
  try {
    const list = JSON.parse(json || '[]') as Array<{ uuid?: string; name?: string }>;
    return list.find((d) => d.name === name)?.uuid ?? null;
  } catch {
    return null;
  }
}

/** `wrangler kv namespace list` */
export function findNamespace(json: string, title: string): string | null {
  try {
    const list = JSON.parse(json || '[]') as Array<{ id?: string; title?: string }>;
    // Wrangler may put the Worker's name in front of the title.
    return list.find((n) => n.title === title || n.title?.endsWith(`-${title}`))?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Wrangler writes one JSON line per event to the file named by WRANGLER_OUTPUT_FILE_PATH.
 * A "deploy" event lists the addresses the Worker answers at.
 */
export function deployedAddress(lines: string, preferred: string | null): string | null {
  const found: string[] = [];
  for (const line of lines.split('\n')) {
    try {
      const event = JSON.parse(line) as { type?: string; targets?: string[] };
      if (event.type === 'deploy') found.push(...(event.targets ?? []));
    } catch {
      // Not a JSON line.
    }
  }
  const origins = found.map((t) => { try { return new URL(t.startsWith('http') ? t : `https://${t}`).origin; } catch { return ''; } }).filter(Boolean);
  if (preferred) return origins.find((o) => new URL(o).hostname === preferred) ?? `https://${preferred}`;
  return origins.find((o) => o.endsWith('.workers.dev')) ?? origins[0] ?? null;
}

/** "wrangler whoami" says so when nobody is signed in. */
export const signedOut = (output: string): boolean => /not authenticated|not logged in|you are not/i.test(output);

/** Whatever someone pastes becomes an https address, or nothing. */
export function cleanWorkerAddress(input: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.origin : null;
  } catch {
    return null;
  }
}
