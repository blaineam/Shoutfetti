// Makes the send key (X25519, private half in a 0600 file) if it does not exist. Prints no key. Run on the machine that will hold it.
import { createSendKey } from '../src/server/managed/sendqueue.ts';

const file = process.argv[2];
if (!file) { console.error('Usage: make-send-key.ts <file>'); process.exit(2); }
createSendKey(file);
console.log(`The send key is in ${file} (private half) and ${file}.pub (public half).`);
