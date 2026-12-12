// Managed edition: one database file, one folder and one set of keys for every workspace. A workspace's code only ever holds its own
// handle, so a bug in one cannot reach the data of another, and a leaked file or key opens one workspace, not all of them.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, DB_FILE, type DB, openDb, type Policy } from '../db.ts';
import type { Keys } from '../vault/vault.ts';
import type { KeyService } from './keys.ts';

/** The default policy of a bare store (tests, tools). A running managed workspace gets `texting: true` from the control plane unless the operator's kill switch is on. */
export const MANAGED_POLICY: Policy = Object.freeze({ texting: false });

export interface Opened {
  db: DB;
  keys: Keys;
  /** This workspace's own data folder: the database, its media and its backups live under it and nowhere shared. */
  dir: string;
}

export class WorkspaceStore {
  readonly #open = new Map<number, Opened & { raw: DB }>();
  readonly root: string;
  readonly keys: KeyService;
  readonly policy: Policy;
  constructor(root: string, keys: KeyService, policy: Policy = MANAGED_POLICY) {
    this.root = root;
    this.keys = keys;
    this.policy = policy;
  }

  dirOf(id: number): string {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('A workspace id is a positive whole number.');
    return join(this.root, 'workspaces', String(id));
  }
  exists(id: number): boolean {
    return existsSync(join(this.dirOf(id), DB_FILE));
  }

  /** Opens (making it the first time) one workspace. Opening it again returns the same handle. */
  open(id: number, name = 'My business', policy: Policy = this.policy): Opened {
    const held = this.#open.get(id);
    if (held) return { db: held.db, keys: held.keys, dir: held.dir };
    const dir = this.dirOf(id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keys = this.keys.keysFor(id, dir);
    const raw = openDb(dir, undefined, keys.database);
    const db = createWorkspace(raw, id, name, policy);
    const opened = { db, keys, dir, raw };
    this.#open.set(id, opened);
    return { db, keys, dir };
  }

  close(id: number): void {
    const held = this.#open.get(id);
    if (!held) return;
    held.keys.database.fill(0);
    held.keys.files.fill(0);
    held.keys.secrets.fill(0);
    held.raw.close();
    this.#open.delete(id);
  }

  /** Deletes a workspace: the keys first (so nothing left in a backup can be read), then the files. */
  destroy(id: number): void {
    this.close(id);
    const dir = this.dirOf(id);
    this.keys.shred(id, dir);
    rmSync(dir, { recursive: true, force: true });
  }

  closeAll(): void {
    for (const id of [...this.#open.keys()]) this.close(id);
  }
}
