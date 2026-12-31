// The send worker: the one process that holds the private half of the send key. It publishes scheduled posts of hosted workspaces at
// their time, whether or not their customers are signed in, from envelopes that hold one post each (docs/MANAGED.md, the send queue).
// It listens on no port, reads no workspace's data, and has neither the control plane's master key nor its database.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readSendPrivateKey, SendWorker } from './sendqueue.ts';
import { postRunner } from './sendrun.ts';

export function startSendWorker(env: NodeJS.ProcessEnv = process.env, everyMs = 10_000) {
  if (!env.SHOUTFETTI_MANAGED_ROOT) throw new Error('SHOUTFETTI_MANAGED_ROOT must name the folder that holds every workspace.');
  if (!env.SHOUTFETTI_SEND_KEY_FILE) throw new Error('SHOUTFETTI_SEND_KEY_FILE must name the send key (see deploy/managed/make-keys.sh).');
  const root = resolve(env.SHOUTFETTI_MANAGED_ROOT);
  const privateKey = readSendPrivateKey(env.SHOUTFETTI_SEND_KEY_FILE);
  const broker = env.SHOUTFETTI_BROKER && env.SHOUTFETTI_WORKER_KEY_FILE
    ? { url: env.SHOUTFETTI_BROKER.replace(/\/+$/, ''), key: Buffer.from(readFileSync(env.SHOUTFETTI_WORKER_KEY_FILE, 'utf8').trim(), 'base64') } : null;
  const worker = new SendWorker(root, privateKey, postRunner({ privateKey, env, broker }), { expire: false });
  let running: Promise<unknown> | null = null;
  let stopping = false;
  const look = () => {
    if (running || stopping) return;
    running = worker.tick().catch((error: Error) => console.error(`SEND WORKER: ${error.name}`)).finally(() => { running = null; });
  };
  const timer = setInterval(look, everyMs);
  look();
  console.log('Shoutfetti send worker is running.');
  const stop = async () => {
    stopping = true;
    clearInterval(timer);
    // A post in the middle of going out is finished first: stopping half way is what leaves "check the page" behind.
    await running;
  };
  return { worker, stop };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { stop } = startSendWorker();
  const end = () => void stop().then(() => process.exit(0));
  process.on('SIGTERM', end);
  process.on('SIGINT', end);
}
