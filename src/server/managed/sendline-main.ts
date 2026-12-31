// The token line's process: takes release campaigns from the owner's access token while their workspace is locked (sendline.ts, docs/MANAGED.md).
// Started by the send worker, in the same container and with the same key. It listens on no port and posts nothing itself.
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TokenLine } from './sendline.ts';
import { readSendPrivateKey } from './sendqueue.ts';

const { SHOUTFETTI_MANAGED_ROOT: root, SHOUTFETTI_SEND_KEY_FILE: keyFile, SHOUTFETTI_WORKER_KEY_FILE: workerFile, SHOUTFETTI_BROKER: broker } = process.env;
if (!root || !keyFile || !workerFile) throw new Error('SHOUTFETTI_MANAGED_ROOT, SHOUTFETTI_SEND_KEY_FILE and SHOUTFETTI_WORKER_KEY_FILE must be set.');
// A scratch folder of its own: each process empties its own when it starts.
process.env.SHOUTFETTI_SCRATCH = join(process.env.SHOUTFETTI_SCRATCH || tmpdir(), 'line');
mkdirSync(process.env.SHOUTFETTI_SCRATCH, { recursive: true, mode: 0o700 });

const line = new TokenLine({ root: resolve(root), broker: broker?.replace(/\/+$/, ''), privateKey: readSendPrivateKey(keyFile), workerKey: Buffer.from(readFileSync(workerFile, 'utf8').trim(), 'base64') });
const EVERY = 60_000;
let next = 0;
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
while (!stopping) {
  await line.answer().catch((error: Error) => console.error(`TOKEN LINE: ${error.name}`));
  if (!stopping && Date.now() >= next) {
    await line.tick().catch((error: Error) => console.error(`TOKEN LINE: ${error.name}`));
    next = Date.now() + EVERY;
  }
  await new Promise((r) => setTimeout(r, 250));
}
