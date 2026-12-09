import { serve } from '@hono/node-server';
import { loadConfig } from './config.ts';
import { takeLock } from './lock.ts';
import { Runtime } from './runtime.ts';
import { noticeFromEnv } from './vault/notice.ts';
import { Vault } from './vault/vault.ts';
import { scratchDir } from './vault/storage.ts';

const config = loadConfig(process.env, { locked: true });
const release = takeLock(config.dataDir);
const vault = new Vault(config.dataDir);
// Anything a crash left in scratch is wiped before anything else happens.
scratchDir();
const runtime = new Runtime({ vault, notice: noticeFromEnv() });
await runtime.start();

const server = serve({ fetch: runtime.fetch, port: config.port, hostname: config.host }, () => {
  console.log(`Shoutfetti is running at ${config.origin}`);
  console.log(`Data: ${config.dataDir}`);
  const s = runtime.status();
  if (s.state === 'locked') {
    console.log('LOCKED: your data is encrypted. Open the address above and enter your passphrase.');
    console.log('Nothing scheduled will be sent until it is unlocked.');
  } else if (s.state === 'fresh') {
    console.log(`\n  Passphrase page code: ${runtime.freshCode}\n  Open the address above, choose a passphrase, and enter this code.\n`);
  } else if (s.state === 'interrupted') {
    console.log('Protecting the data was interrupted. Open the address above and enter your passphrase to finish.');
  }
  console.log('Keep your recovery key somewhere safe, away from this computer. Without it and the passphrase there is no way back in.');
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use.` : error.message);
  release();
  process.exit(1);
});

function stop() {
  server.close();
  runtime.close();
  release();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
