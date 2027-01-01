// One managed workspace, as its own process. The control plane starts it, writes its keys and proof secret to its standard input
// (so no key of the service is in this process. The workspace's data opens with its customer's passphrase, or, only where that customer chose "keeps working while locked", with the key the service was given then, and nothing secret is in its environment or on a command line), and talks to it over
// loopback only. When the control plane goes away, standard input closes and this process stops.
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { getRequestListener } from '@hono/node-server';
import { Runtime } from '../runtime.ts';
import { Vault } from '../vault/vault.ts';
import { scratchDir } from '../vault/storage.ts';
import { dataDirFrom } from '../config.ts';
import { requirePublicMailServers } from '../email/public-host.ts';
import { makeGate } from './gate.ts';
import { setSharedClient, sharedFromEnvironment } from './shared-client.ts';

interface Hello { id: number; name: string; texting?: boolean; secret: string; serviceKey?: string | null; screenMinutes?: number; ownNetwork?: boolean }

const lines = createInterface({ input: process.stdin });
const first: string = await new Promise((resolve, reject) => {
  lines.once('line', resolve);
  lines.once('close', () => reject(new Error('The control plane closed the pipe before saying who this workspace is.')));
});
const hello = JSON.parse(first) as Hello;
if (!Number.isSafeInteger(hello.id) || hello.id < 1) throw new Error('Bad hello from the control plane.');
const dataDir = dataDirFrom(process.env);
// The service's own developer apps, if it provides any: their secrets are not here, and requests that need one go through the control plane.
const shared = sharedFromEnvironment(hello.id, Buffer.from(hello.secret, 'base64'), process.env);
if (shared) {
  shared.provide();
  globalThis.fetch = shared.wrapFetch(globalThis.fetch);
  setSharedClient(shared);
}
// This process is on the service's network: a customer's mail server has to be on the public internet. An operator's own workspace may
// use one on that network, as on a self-hosted install: it is theirs.
requirePublicMailServers(hello.ownNetwork !== true);
scratchDir();
const vault = new Vault(dataDir);
// With a send queue, scheduled posts are sealed for the send worker, so they go out while this workspace is locked. Only the public half of
// the send key is here: this process can seal a post and can open none.
const sendKey = Buffer.from(process.env.SHOUTFETTI_SEND_PUBLIC_KEY ?? '', 'base64');
const queueDir = process.env.SHOUTFETTI_SEND_QUEUE ?? '';
const sendQueue = sendKey.length === 32 && queueDir
  ? { dir: queueDir, root: dirname(dirname(queueDir)), sendKey, workspace: hello.id, shared: process.env.SHOUTFETTI_SHARED_APPS ? JSON.parse(process.env.SHOUTFETTI_SHARED_APPS) as Record<string, string> : null, standing: process.env.SHOUTFETTI_SEND_STANDING === '1' }
  : undefined;
const runtime = new Runtime({ vault, managed: { name: hello.name, texting: hello.texting === true, serviceKey: hello.serviceKey ? Buffer.from(hello.serviceKey, 'base64') : null, screenMinutes: hello.screenMinutes, sendQueue }, log: () => undefined });
await runtime.start();
const secure = runtime.base.origin.startsWith('https:');
const gate = makeGate({
  id: hello.id, secret: Buffer.from(hello.secret, 'base64'), app: (request) => runtime.fetch(request),
  db: () => runtime.services?.db ?? null, cookieName: secure ? '__Host-shoutfetti' : 'shoutfetti', dueAt: () => runtime.dueAt(),
  vault: {
    check: (secret) => runtime.vault.check(secret), keepOpen: (secret, key) => runtime.keepOpen(secret, key), stopKeepingOpen: () => runtime.stopKeepingOpen(),
  },
});
const server = createServer(getRequestListener(async (request) => {
  try {
    return await gate(request);
  } catch (error) {
    console.error(`PROCESS ${hello.id}: ${(error as Error).stack}`);
    return new Response('Something went wrong.', { status: 500, headers: { 'x-sf-workspace': String(hello.id) } });
  }
}));
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') process.stdout.write(`READY ${address.port}\n`);
});
function stop() {
  server.close();
  runtime.close();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
// The control plane holds this pipe open for as long as it wants the workspace to run.
lines.on('close', stop);
