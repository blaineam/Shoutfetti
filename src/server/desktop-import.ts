// The desktop app takes over from an earlier Terminal install: the data in ~/.shoutfetti is copied into the app's own folder, and the
// background service that ran it is switched off so two copies never post the same thing. The old folder is left as it was, with a note.
// The shell runs this once, before the server first starts, and it does nothing if there is nothing to take over.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb } from './db.ts';
import { isInUse } from './lock.ts';

export const MOVED_NOTE = 'MOVED-TO-DESKTOP.txt';
export const IMPORTED_FILE = 'imported.json';

export interface ImportResult {
  state: 'none' | 'imported' | 'blocked';
  from?: string;
  /** True when the earlier install's passkeys were for another address, so a new one is made at first sign-in. */
  passkeysReset?: boolean;
  reason?: string;
}

export interface ImportOptions {
  to: string;
  /** Where the earlier install keeps its data. */
  from?: string;
  /** Switches off the earlier install's background service. Must return once the data folder is no longer in use. */
  stopService?: (from: string) => Promise<void>;
  waitMs?: number;
  log?: (line: string) => void;
}

export const legacyFolder = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.SHOUTFETTI_LEGACY_DATA || join(homedir(), '.shoutfetti'));

const originOf = (dir: string): string | null => {
  try {
    return (JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { origin?: string }).origin ?? null;
  } catch {
    return null;
  }
};

export async function importEarlierInstall(options: ImportOptions): Promise<ImportResult> {
  const { to } = options;
  const from = resolve(options.from ?? legacyFolder());
  const log = options.log ?? (() => undefined);
  if (from === resolve(to) || existsSync(join(to, IMPORTED_FILE)) || existsSync(join(to, 'shoutfetti.db'))) return { state: 'none' };
  if (!existsSync(join(from, 'shoutfetti.db')) || existsSync(join(from, MOVED_NOTE))) return { state: 'none' };

  log(`Found an earlier Shoutfetti in ${from}.`);
  if (isInUse(from)) {
    try {
      await options.stopService?.(from);
    } catch (error) {
      log(`Could not switch off the earlier service: ${(error as Error).message}`);
    }
    const until = Date.now() + (options.waitMs ?? 30_000);
    while (isInUse(from) && Date.now() < until) await new Promise((r) => setTimeout(r, 300));
    if (isInUse(from)) {
      return { state: 'blocked', from, reason: 'The earlier Shoutfetti is still running. Quit it (npm run stop) and open the app again.' };
    }
  }

  mkdirSync(to, { recursive: true, mode: 0o700 });
  // Not the lock, not logs, and not the address and port it chose (the app has its own); the Cloudflare Worker settings come along.
  cpSync(from, to, { recursive: true, filter: (path) => !/(^|[\\/])(server\.lock(-journal)?|config\.json|logs)$/.test(path) });
  try {
    const old = JSON.parse(readFileSync(join(from, 'config.json'), 'utf8')) as Record<string, unknown>;
    const kept: Record<string, unknown> = {};
    for (const key of ['edge', 'redirectBase']) if (old[key] !== undefined) kept[key] = old[key];
    if (Object.keys(kept).length) writeFileSync(join(to, 'config.json'), `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // There was no settings file, or it was not readable: the app's own defaults apply.
  }

  // A passkey belongs to the address it was made for. The app is at localhost, so passkeys made for a real domain cannot be used here.
  // The data stays; the first sign-in makes a new passkey with the setup code, as on a new install.
  const host = (() => { try { return new URL(originOf(from) ?? 'http://localhost').hostname; } catch { return 'localhost'; } })();
  const passkeysReset = host !== 'localhost';
  if (passkeysReset) {
    const db = openDb(to);
    try {
      db.exec('DELETE FROM sessions; DELETE FROM passkeys; DELETE FROM challenges;');
    } finally {
      db.close();
    }
  }

  writeFileSync(join(to, IMPORTED_FILE), `${JSON.stringify({ from, at: new Date().toISOString(), passkeysReset }, null, 2)}\n`);
  writeFileSync(join(from, MOVED_NOTE), 'Shoutfetti now runs as the desktop app, and this data was copied into its own folder.\nThis folder was left as it was. It is no longer used. Delete it once you are happy with the app.\n');
  log(`Copied the data into ${to}.`);
  return { state: 'imported', from, passkeysReset };
}

// Run by the desktop shell: prints one line of JSON.
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename && process.env.SHOUTFETTI_DATA) {
  const { realHost } = await import('../setup/host.ts');
  const { removeService } = await import('../setup/install.ts');
  const { serverLabel, TUNNEL_LABEL } = await import('../setup/service.ts');
  const host = realHost();
  const result = await importEarlierInstall({
    to: resolve(process.env.SHOUTFETTI_DATA),
    log: (line) => console.error(line),
    stopService: async (from) => {
      await removeService(host, serverLabel(from, host.home));
      // The public tunnel pointed at the earlier address and has nothing to reach now.
      await removeService(host, TUNNEL_LABEL).catch(() => undefined);
    },
  });
  console.log(JSON.stringify(result));
}
