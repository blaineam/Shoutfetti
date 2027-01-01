import { serve } from '@hono/node-server';
import { loadConfig } from './config.ts';
import { takeLock } from './lock.ts';
import { Runtime } from './runtime.ts';
import { noticeFromEnv } from './vault/notice.ts';
import { Vault } from './vault/vault.ts';
import { scratchDir } from './vault/storage.ts';
import { desktopFromEnv, desktopGuard } from './desktop.ts';
import { desktopStatus } from './desktop-status.ts';

const config = loadConfig(process.env, { locked: true });
const release = takeLock(config.dataDir);
const vault = new Vault(config.dataDir);
// Anything a crash left in scratch is wiped before anything else happens.
scratchDir();
const runtime = new Runtime({ vault, notice: noticeFromEnv() });
await runtime.start();

// In the desktop app only the app's own window may talk to this server (see desktop.ts). Elsewhere this changes nothing.
// While the vault is locked there is no database to ask, so the shell is told it is locked and when something was due.
const door = desktopGuard(desktopFromEnv(process.env, config, () => {
  const db = runtime.services?.db;
  return db && runtime.status().state === 'unlocked'
    ? desktopStatus(db, Date.now())
    : { locked: true, missed: 0, nextDue: runtime.status().nextDue };
}, () => stop()), (request: Request, env?: unknown) => runtime.fetch(request, env)); // env: the connection, so wrong tries count per caller
const server = serve({ fetch: door, port: config.port, hostname: config.host }, () => {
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
// The desktop app holds this process's input open. If the app disappears without saying goodbye, it closes, and this stops too.
if (process.env.SHOUTFETTI_DESKTOP_TOKEN) {
  process.stdin.on('end', stop);
  process.stdin.on('error', stop);
  process.stdin.resume();
}
process.on('SIGTERM', stop);
