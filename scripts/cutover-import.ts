// "npm run cutover:import": puts a move file into a managed workspace through the control plane's own web API, the same calls the app's
// "Restore from a move file" screen makes. Used to REHEARSE on a throwaway stack. The move file's passphrase is read from the
// environment or typed at a hidden prompt; it is never an option and never printed.
//
//   SHOUTFETTI_CP_URL=http://localhost:8801 SHOUTFETTI_CP_LINK='<the sign-in link>' npm run cutover:import -- --file out.sfmove
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { file: { type: 'string' } } });
const base = process.env.SHOUTFETTI_CP_URL;
const link = process.env.SHOUTFETTI_CP_LINK;
if (!values.file || !base || !link) { console.error('Need --file, SHOUTFETTI_CP_URL and SHOUTFETTI_CP_LINK (the emailed sign-in link).'); process.exit(2); }
const origin = new URL(base).origin;

async function passphrase(label: string, env: string): Promise<string> {
  if (process.env[env]) return process.env[env]!;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  process.stdout.write(`${label} (hidden): `);
  return new Promise((resolve) => rl.question('', (a) => { rl.close(); process.stdout.write('\n'); resolve(a); }));
}

let cookie = '';
async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers: Record<string, string> = { origin, ...(cookie ? { cookie } : {}), ...((init.headers as Record<string, string>) ?? {}) };
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(init.json); }
  const answer = await fetch(new URL(path, base), { ...init, headers, redirect: 'manual' } as RequestInit);
  const set = answer.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const text = await answer.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${typeof body === 'object' ? JSON.stringify(body) : text.slice(0, 200)}`);
  return body as Record<string, any>;
}

const token = link.includes('#') ? link.slice(link.indexOf('#') + 1) : link;
await call('/cp/api/redeem', { method: 'POST', json: { token } });
console.log('Signed in.');
// The workspace is the customer's own passphrase vault: a new one is waiting for a passphrase, a locked one for its passphrase. The service never sees either key.
const vault = await call('/api/vault/status');
if (vault.state === 'fresh') {
  const made = await call('/api/vault/setup', { method: 'POST', json: { passphrase: await passphrase('Choose the passphrase for the new workspace', 'SHOUTFETTI_WORKSPACE_PASSPHRASE'), code: '', skip: false } });
  console.log(`Workspace protected. Recovery key (write it down, it is shown once): ${made.recoveryKey}`);
} else if (vault.state === 'locked') {
  await call('/api/vault/unlock', { method: 'POST', json: { passphrase: await passphrase('Passphrase of the workspace', 'SHOUTFETTI_WORKSPACE_PASSPHRASE') } });
  console.log('Workspace unlocked.');
}
const size = statSync(values.file).size;
const up = await call('/api/migration/upload', {
  method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
  body: Readable.toWeb(createReadStream(values.file)) as unknown as ReadableStream, duplex: 'half',
} as RequestInit);
const opened = await call('/api/migration/open', { method: 'POST', json: { uploadId: up.uploadId, passphrase: await passphrase('Passphrase of the move file', 'SHOUTFETTI_MOVE_PASSPHRASE') } });
console.log(`File opened: ${opened.counts.contacts} contacts from ${opened.from}; it replaces ${opened.replaces.contacts} here.`);
const done = await call('/api/migration/apply', { method: 'POST', json: { stageId: opened.stageId, confirm: true, media: true } });
console.log(`Applied: ${done.counts.contacts} contacts, ${done.mediaCopied} pictures. Everything is switched off until you switch it on.`);
const me = await call('/cp/api/me');
console.log(`Workspace: ${me.workspace.name}, plan ${me.plan ?? 'none'}, texting ${me.texting ? 'ON' : 'off'}.`);
const contacts = await call('/api/contacts');
console.log(`Check: ${Array.isArray(contacts) ? contacts.length : '?'} contacts are readable in the workspace.`);
