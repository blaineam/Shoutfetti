// One managed workspace, as its own process. The control plane starts it, writes its keys and proof secret to its standard input
// (so the master key is never in this process, and nothing secret is in its environment or on a command line), and talks to it over
// loopback only. When the control plane goes away, standard input closes and this process stops.
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { getRequestListener } from '@hono/node-server';
import { Runtime } from '../runtime.ts';
import { Vault } from '../vault/vault.ts';
import { scratchDir } from '../vault/storage.ts';
import { dataDirFrom } from '../config.ts';
import { makeGate } from './gate.ts';

interface Hello { id: number; name: string; texting?: boolean; secret: string; keys: { database: string; files: string; secrets: string } }

const lines = createInterface({ input: process.stdin });
const first: string = await new Promise((resolve, reject) => {
  lines.once('line', resolve);
  lines.once('close', () => reject(new Error('The control plane closed the pipe before saying who this workspace is.')));
});
const hello = JSON.parse(first) as Hello;
const keys = { database: Buffer.from(hello.keys.database, 'base64'), files: Buffer.from(hello.keys.files, 'base64'), secrets: Buffer.from(hello.keys.secrets, 'base64') };
if (!Number.isSafeInteger(hello.id) || hello.id < 1 || keys.database.length !== 32 || keys.files.length !== 32 || keys.secrets.length !== 32) {
  throw new Error('Bad hello from the control plane.');
}
const dataDir = dataDirFrom(process.env);
scratchDir();
const vault = new Vault(dataDir);
const runtime = new Runtime({ vault, managed: { keys, id: hello.id, name: hello.name, texting: hello.texting === true }, log: () => undefined });
await runtime.start();
const secure = runtime.base.origin.startsWith('https:');
const gate = makeGate({
  id: hello.id, secret: Buffer.from(hello.secret, 'base64'), app: (request) => runtime.fetch(request),
  db: () => runtime.services?.db ?? null, cookieName: secure ? '__Host-shoutfetti' : 'shoutfetti', dueAt: () => runtime.dueAt(),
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
