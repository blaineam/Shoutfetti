// LEGACY, NOT USED BY THE HOSTED SERVICE. Server-held workspace keys derived from an operator master key: the first design of the managed
// foundation. The hosted service (controlplane/) no longer holds any key that opens a workspace: each workspace is the self-hosted
// passphrase vault and only its customer's secret unlocks it (docs/MANAGED.md). `NoServerKeys` below is what the control plane uses.
//
// Managed edition: the keys a workspace's data is sealed with, held by the server instead of typed in as a passphrase.
//
//   operator master key (32 bytes, outside the data folder: environment, a secrets manager or a KMS)
//        --HKDF(salt = this workspace's random salt)-->  database key | files key | secrets key
//
// Self-hosted installs never use this: they keep the passphrase vault (src/server/vault). A managed workspace's salt sits beside its
// data; the master key does not. Deleting the salt makes the workspace's data unreadable for good ("crypto-shredding"), including in
// backups. What this does and does not protect is written in docs/MANAGED.md and must stay true to it.
import { hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Keys } from '../vault/vault.ts';

export const SALT_FILE = 'workspace.salt';

/** Where the keys come from. A KMS-backed implementation can replace the local one without touching anything else. */
export interface KeyService {
  keysFor(workspaceId: number, dir: string): Keys;
  /** Makes this workspace's keys impossible to derive again. */
  shred(workspaceId: number, dir: string): void;
}

export function parseMasterKey(text: string | undefined): Buffer {
  const key = Buffer.from((text ?? '').trim(), 'base64');
  if (key.length !== 32) throw new Error('The managed master key must be 32 random bytes, base64 encoded.');
  if (timingSafeEqual(key, Buffer.alloc(32))) throw new Error('The managed master key is all zeros.');
  return key;
}

export class LocalKeyService implements KeyService {
  readonly #master: Buffer;
  constructor(master: Buffer) {
    if (master.length !== 32) throw new Error('The managed master key must be 32 bytes.');
    this.#master = Buffer.from(master);
  }

  #salt(dir: string, create: boolean): Buffer | null {
    const path = join(dir, SALT_FILE);
    if (existsSync(path)) return Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
    if (!create) return null;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const salt = randomBytes(32);
    // Written whole or not at all, so a crash cannot leave half a salt that locks the workspace out.
    const temp = `${path}.new`;
    writeFileSync(temp, `${salt.toString('hex')}\n`, { mode: 0o600 });
    renameSync(temp, path);
    chmodSync(path, 0o600);
    return salt;
  }

  keysFor(workspaceId: number, dir: string): Keys {
    if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) throw new Error('A workspace id is a positive whole number.');
    const salt = this.#salt(dir, true)!;
    const derive = (purpose: string) =>
      Buffer.from(hkdfSync('sha256', this.#master, salt, `shoutfetti/managed/v1/workspace/${workspaceId}/${purpose}`, 32));
    return { database: derive('database'), files: derive('files'), secrets: derive('secrets') };
  }

  shred(_workspaceId: number, dir: string): void {
    rmSync(join(dir, SALT_FILE), { force: true });
  }
}

/** The hosted service's key service: there are none. A workspace's keys exist only while its customer has it unlocked, inside its own process. */
export class NoServerKeys implements KeyService {
  keysFor(): Keys {
    throw new Error('The service holds no key that opens a workspace; its customer unlocks it.');
  }
  shred(): void {
    // Nothing to destroy: deleting the workspace's folder (and with it the wrapped key) is the shred.
  }
}
