// "npm run twilio-answers": prints what to type into Twilio's registration screens, using this
// installation's own business name, addresses and wording.
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { formatSheet, registrationSheet } from '../src/server/texting/registration.ts';

const config = loadConfig();
const db = openDb(config.dataDir);
try {
  console.log(formatSheet(registrationSheet(db, config)));
} finally {
  db.close();
}
