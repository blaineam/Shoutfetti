// "npm run cutover:import": puts a move file into a managed workspace through the control plane's own web API, the same calls the app's
// "Restore from a move file" screen makes. Used to REHEARSE on a throwaway stack. The move file's passphrase is read from the
// environment or typed at a hidden prompt; it is never an option and never printed.
//
//   SHOUTFETTI_CP_URL=http://localhost:8801 SHOUTFETTI_CP_LINK='<the sign-in link>' npm run cutover:import -- --file out.sfmove
//
// On the server itself (no proxy in the way, so no size limit), inside the running container, with every secret typed at a hidden prompt:
//   docker exec -it <controlplane container> node --disable-warning=ExperimentalWarning scripts/cutover-import.ts --file /import/<move file>
// It then reaches the service on its own loopback, as the service's public address (from SHOUTFETTI_CP_ORIGIN in the container).
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import http from 'node:http';
import https from 'node:https';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { file: { type: 'string' } } });
// Inside the service's own container the address is its own loopback, and the public address is only the name it answers to.
const inside = !process.env.SHOUTFETTI_CP_URL && !!process.env.SHOUTFETTI_CP_ORIGIN && !!process.env.SHOUTFETTI_MANAGED_ROOT;
const base = process.env.SHOUTFETTI_CP_URL ?? (inside ? `http://127.0.0.1:${process.env.SHOUTFETTI_CP_PORT || 8800}` : undefined);
if (!values.file || !base) { console.error('Need --file (and, outside the container, SHOUTFETTI_CP_URL).'); process.exit(2); }
const origin = inside ? new URL(process.env.SHOUTFETTI_CP_ORIGIN!).origin : new URL(base).origin;
const publicHost = inside ? new URL(process.env.SHOUTFETTI_CP_ORIGIN!).host : null;

async function passphrase(label: string, env: string): Promise<string> {
  if (process.env[env]) return process.env[env]!;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  process.stdout.write(`${label} (hidden): `);
  return new Promise((resolve) => rl.question('', (a) => { rl.close(); process.stdout.write('\n'); resolve(a); }));
}

let cookie = '';
/** Plain node:http, because a request to the service's own loopback must carry its public name as the Host, which fetch refuses to send. */
async function call(path: string, init: { method?: string; json?: unknown; headers?: Record<string, string>; file?: string } = {}) {
  const url = new URL(path, base);
  const headers: Record<string, string> = { origin, ...(publicHost ? { host: publicHost } : {}), ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) };
  let payload: string | null = null;
  if (init.json !== undefined) { payload = JSON.stringify(init.json); headers['content-type'] = 'application/json'; headers['content-length'] = String(Buffer.byteLength(payload)); }
  const lib = url.protocol === 'https:' ? https : http;
  const { status, text, set } = await new Promise<{ status: number; text: string; set: string | undefined }>((resolve, reject) => {
    const req = lib.request(url, { method: init.method ?? 'GET', headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8'), set: res.headers['set-cookie']?.[0] }));
    });
    req.on('error', reject);
    if (init.file) createReadStream(init.file).pipe(req); else req.end(payload);
  });
  if (set) cookie = set.split(';')[0]!;
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (status < 200 || status >= 300) throw new Error(`${path}: ${status} ${typeof body === 'object' ? JSON.stringify(body) : text.slice(0, 200)}`);
  return body as Record<string, any>;
}

const link = process.env.SHOUTFETTI_CP_LINK ?? await passphrase('Paste the emailed sign-in link', 'SHOUTFETTI_CP_LINK_UNUSED');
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
const up = await call('/api/migration/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) }, file: values.file });
const opened = await call('/api/migration/open', { method: 'POST', json: { uploadId: up.uploadId, passphrase: await passphrase('Passphrase of the move file', 'SHOUTFETTI_MOVE_PASSPHRASE') } });
console.log(`File opened: ${opened.counts.contacts} contacts from ${opened.from}; it replaces ${opened.replaces.contacts} here.`);
const done = await call('/api/migration/apply', { method: 'POST', json: { stageId: opened.stageId, confirm: true, media: true } });
console.log(`Applied: ${done.counts.contacts} contacts, ${done.mediaCopied} pictures. Everything is switched off until you switch it on.`);
const me = await call('/cp/api/me');
console.log(`Workspace: ${me.workspace.name}, plan ${me.plan ?? 'none'}, texting ${me.texting ? 'ON' : 'off'}.`);
const contacts = await call('/api/contacts');
console.log(`Check: ${Array.isArray(contacts) ? contacts.length : '?'} contacts are readable in the workspace.`);
