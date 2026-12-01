// Stops two servers, or a restore and a server, from using the same data at once.
// The operating system drops this lock by itself if the process dies, so a power cut
// can never leave Shoutfetti unable to start.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { msg } from '../shared/i18n/core.ts';

function acquire(dataDir: string): DatabaseSync | null {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(dataDir, 'server.lock'));
  try {
    // In exclusive locking mode the file stays locked until the connection closes.
    lock.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held (x); COMMIT;');
    return lock;
  } catch {
    lock.close();
    return null;
  }
}

export function isInUse(dataDir: string): boolean {
  const lock = acquire(dataDir);
  lock?.close();
  return !lock;
}

export function takeLock(dataDir: string): () => void {
  const lock = acquire(dataDir);
  if (!lock) throw new Error(msg('Shoutfetti is already running with this data.'));
  let held = true;
  return () => {
    if (held) lock.close();
    held = false;
  };
}
