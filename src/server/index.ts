import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { PhoneWaker } from './texting/phone-wake.ts';
import { newSetupCode } from './auth.ts';
import { backupIfDue, keyPath } from './backup.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { takeLock } from './lock.ts';
import { purgePlans } from './plans.ts';
import { EmailSender, emailIsLive } from './email/sender.ts';
import { makeEmailContext, purgeOldEmail } from './email/status.ts';
import { finishKey, purgeMigrationLeftovers } from './migration.ts';
import { SecretBox } from './secrets.ts';
import { Publisher } from './social/publisher.ts';
import { socialIsLive } from './social/settings.ts';
import { purgeOldChat } from './chat/chat.ts';
import { purgeOld } from './texting/inbox.ts';
import { receive } from './texting/inbound.ts';
import { isLive, Sender } from './texting/sender.ts';
import { makeContext } from './texting/status.ts';
import { CloudSender } from './edge/cloud.ts';
import { runDue } from './schedules.ts';
import { EdgeSync } from './edge/sync.ts';

const config = loadConfig();
const release = takeLock(config.dataDir);
const db = openDb(config.dataDir);
// A move that was stopped between putting its data in and putting its key in is finished (or undone) before the key is read.
finishKey(config.dataDir, db);
const box = SecretBox.fromDataDir(config.dataDir);
const sender = new Sender(makeContext(db, config, box, receive));
const mailer = new EmailSender(makeEmailContext(db, config, box));
const edge = new EdgeSync(sender.ctx, config);
const cloud = new CloudSender(sender.ctx, edge, () => Date.now(), mailer.ctx);
if (edge.enabled) sender.ctx.publishPicture = (name, data, type) => edge.publishPicture(name, data, type);
const publisher = new Publisher({ db, config, box, clock: () => Date.now(), publishPicture: edge.enabled ? (name, data, type, keepDays) => edge.publishPicture(name, data, type, keepDays) : undefined });

// Checked hourly rather than at a set time, so a sleeping computer catches up when it wakes.
function housekeeping() {
  try {
    purgePlans(db);
    purgeMigrationLeftovers(config.dataDir, Date.now());
    purgeOld(db, Date.now());
    purgeOldEmail(db, Date.now());
    purgeOldChat(db);
    const made = backupIfDue(db, config.dataDir, config.backupDir);
    if (made) console.log(`Backup saved: ${made}`);
  } catch (error) {
    console.error(`BACKUP FAILED: ${(error as Error).message}`);
  }
}
housekeeping();
const timer = setInterval(housekeeping, 3600 * 1000);
// Repeating sends are looked at every half minute, and only once the Worker's mailbox has been read,
// so a STOP that arrived while this computer was off is applied before anything new is planned.
setInterval(() => { if (edge.fresh()) runDue(db, Date.now()); }, 30_000);
const waker = new PhoneWaker({ db, box, clock: () => Date.now() });
let held = false;
const sending = setInterval(() => {
  edge.tick().catch((error: Error) => console.error(`CLOUDFLARE WORKER: ${error.stack}`));
  cloud.tick().catch((error: Error) => console.error(`CLOUD SENDING: ${error.stack}`));
  // With a Worker, nothing is sent until its queue has been read, so a STOP that arrived while
  // this computer was off is applied first.
  if (!edge.fresh()) {
    if (!held) console.error('Sending is on hold until the Cloudflare Worker has been read.');
    held = true;
    publisher.tick().catch((error: Error) => console.error(`SOCIAL PROBLEM: ${error.stack}`));
    return;
  }
  held = false;
  sender.tick().catch((error: Error) => console.error(`SENDING PROBLEM: ${error.stack}`));
  waker.tick().catch((error: Error) => console.error(`PHONE WAKE: ${error.stack}`));
  mailer.tick().catch((error: Error) => console.error(`EMAIL PROBLEM: ${error.stack}`));
  publisher.tick().catch((error: Error) => console.error(`SOCIAL PROBLEM: ${error.stack}`));
}, 1000);

const app = createApp(db, config, box, sender.ctx, mailer.ctx);
edge.attach((request) => app.fetch(request));
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
  console.log(`Shoutfetti is running at ${config.origin}`);
  if (config.edge) console.log(`Public pages are on your Cloudflare Worker: ${config.edge.url}`);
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
