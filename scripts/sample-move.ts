// "npm run sample:move -- out.sfmove": makes a small, entirely invented move file (contacts, a login, a schedule, a post, a picture),
// sealed with the passphrase in SHOUTFETTI_MOVE_PASSPHRASE. Used to rehearse the move into the managed service without touching real data.
import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { saveCampaign } from '../src/server/campaigns.ts';
import { createContact, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { exportMigration } from '../src/server/migration.ts';
import { saveSchedule } from '../src/server/schedules.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { saveDraft } from '../src/server/social/posts.ts';
import { saveCredentials } from '../src/server/texting/settings.ts';

const out = resolve(process.argv[2] ?? 'sample.sfmove');
const passphrase = process.env.SHOUTFETTI_MOVE_PASSPHRASE;
if (!passphrase) { console.error('Set SHOUTFETTI_MOVE_PASSPHRASE (12 characters or more).'); process.exit(2); }
const home = mkdtempSync(join(tmpdir(), 'sf-sample-'));
try {
  const db = openDb(home);
  const box = SecretBox.fromDataDir(home);
  saveSettings(db, { businessName: 'Rehearsal Bakery' }, 'sample');
  for (const [firstName, email] of [['Ana', 'ana@example.com'], ['Bo', 'bo@example.com'], ['Cy', 'cy@example.com']] as const) seedOptIn(db, createContact(db, { firstName, email }, 'sample').id, 'email');
  saveCredentials(db, box, { accountSid: `AC${'a'.repeat(32)}`, authToken: 'invented-token', number: '+12025550100' }, 'sample');
  const message = saveCampaign(db, { name: 'Monthly treat', parts: [{ type: 'text', text: 'Here is a treat.' }] }, 'sample');
  saveSchedule(db, { campaignId: message.id, name: 'Monthly', rule: { kind: 'monthly', day: 1, hour: 9 }, birthdays: 'this' }, 'sample', Date.now());
  saveDraft(db, { content: 'Grand opening', media: [], destinations: [], scheduledAt: Date.now() + 90 * 86_400_000 }, 'sample');
  mkdirSync(join(home, 'social-media'));
  writeFileSync(join(home, 'social-media', 'cake.jpg'), randomBytes(200_000));
  await pipeline(exportMigration(db, home, 'https://rehearsal.invalid', passphrase, true).stream, createWriteStream(out));
  db.close();
  console.log(`Wrote ${out}`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
