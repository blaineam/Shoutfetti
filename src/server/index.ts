import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { newSetupCode } from './auth.ts';
import { backupIfDue, keyPath } from './backup.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { takeLock } from './lock.ts';
import { purgePlans } from './plans.ts';
import { EmailSender, emailIsLive } from './email/sender.ts';
import { makeEmailContext, purgeOldEmail } from './email/status.ts';
import { SecretBox } from './secrets.ts';
import { Publisher } from './social/publisher.ts';
import { socialIsLive } from './social/settings.ts';
import { purgeOld } from './texting/inbox.ts';
import { receive } from './texting/inbound.ts';
import { isLive, Sender } from './texting/sender.ts';
import { makeContext } from './texting/status.ts';

const config = loadConfig();
const release = takeLock(config.dataDir);
const db = openDb(config.dataDir);
const box = SecretBox.fromDataDir(config.dataDir);
const sender = new Sender(makeContext(db, config, box, receive));
const mailer = new EmailSender(makeEmailContext(db, config, box));
const publisher = new Publisher({ db, config, box, clock: () => Date.now() });

// Checked hourly rather than at a set time, so a sleeping computer catches up when it wakes.
function housekeeping() {
  try {
    purgePlans(db);
    purgeOld(db, Date.now());
    purgeOldEmail(db, Date.now());
    const made = backupIfDue(db, config.dataDir, config.backupDir);
    if (made) console.log(`Backup saved: ${made}`);
  } catch (error) {
    console.error(`BACKUP FAILED: ${(error as Error).message}`);
  }
}
housekeeping();
const timer = setInterval(housekeeping, 3600 * 1000);
const sending = setInterval(() => {
  sender.tick().catch((error: Error) => console.error(`SENDING PROBLEM: ${error.stack}`));
  mailer.tick().catch((error: Error) => console.error(`EMAIL PROBLEM: ${error.stack}`));
  publisher.tick().catch((error: Error) => console.error(`SOCIAL PROBLEM: ${error.stack}`));
}, 1000);

const server = serve({ fetch: createApp(db, config, box, sender.ctx, mailer.ctx).fetch, port: config.port, hostname: config.host }, () => {
  console.log(`Shoutfetti is running at ${config.origin}`);
  console.log(`Data: ${config.dataDir}`);
  console.log(`Keep a copy of ${keyPath(config.dataDir)} somewhere safe. Backups cannot be opened without it.`);
  if (config.simulated) console.log(`SIMULATED CARRIER at ${config.twilioApi}: nothing reaches a real phone.`);
  console.log(isLive(db) ? 'Real texting is ON.' : 'Practice mode: real texting is off, so no texts are sent.');
  console.log(emailIsLive(db) ? 'Real email is ON.' : 'Real email is off.');
  if (config.socialSimulated) console.log(`SIMULATED SMARTPOST at ${config.smartpostApi}: nothing is posted anywhere.`);
  console.log(socialIsLive(db) ? 'Social posting is ON.' : 'Social posting is off.');
  const code = newSetupCode(db);
  if (code) console.log(`\n  First-time setup code: ${code}\n`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use.` : error.message);
  release();
  process.exit(1);
});

function stop() {
  clearInterval(timer);
  clearInterval(sending);
  server.close();
  db.close();
  release();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
