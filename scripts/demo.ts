// Fills a separate demo folder with made-up people. Never touches your real data.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { listContacts } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { takeLock } from '../src/server/lock.ts';
import { seedDemo } from './demo-data.ts';

const dir = resolve(process.env.SHOUTFETTI_DEMO_DATA || join(homedir(), '.shoutfetti-demo'));
const release = takeLock(dir);
const db = openDb(dir);
if (listContacts(db).length) {
  console.log(`${dir} already has contacts, so nothing was changed.`);
} else {
  await seedDemo(db);
  console.log(`Demo data created in ${dir}. The people and their consent are made up.`);
}
db.close();
release();
console.log(`Start it with:  SHOUTFETTI_DATA="${dir}" npm run serve`);
