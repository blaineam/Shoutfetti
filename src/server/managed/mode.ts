// The mode flag. Self-hosted is the default and the only thing that happens unless SHOUTFETTI_MODE=managed is set, so nothing here
// can change how an owner's own install behaves.
import { resolve } from 'node:path';
import { LocalKeyService, parseMasterKey } from './keys.ts';
import { WorkspaceStore } from './store.ts';

export interface Managed {
  store: WorkspaceStore;
}

/**
 * `SHOUTFETTI_MODE=managed` with `SHOUTFETTI_MANAGED_ROOT` (a folder for all workspaces) and `SHOUTFETTI_MANAGED_MASTER_KEY`
 * (32 random bytes, base64, kept outside the data folder). Returns null for a self-hosted install, which never reads the other two.
 */
export function loadManaged(env: NodeJS.ProcessEnv = process.env): Managed | null {
  const mode = env.SHOUTFETTI_MODE ?? '';
  if (!mode || mode === 'self') return null;
  if (mode !== 'managed') throw new Error('SHOUTFETTI_MODE must be "managed", or left out for a self-hosted install.');
  if (!env.SHOUTFETTI_MANAGED_ROOT) throw new Error('SHOUTFETTI_MANAGED_ROOT must name the folder that holds every workspace.');
  const key = parseMasterKey(env.SHOUTFETTI_MANAGED_MASTER_KEY);
  return { store: new WorkspaceStore(resolve(env.SHOUTFETTI_MANAGED_ROOT), new LocalKeyService(key)) };
}
