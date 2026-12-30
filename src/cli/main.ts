// The command line talks to the server's API, so it obeys the same rules as the web app.
// Only the "admin" commands, which maintain the server itself, open its files directly.
import type { ReleaseCampaign } from '../shared/social.ts';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readCsv } from '../server/csv.ts';

export const EXIT = { ok: 0, rowsFailed: 1, usage: 2, server: 3 } as const;

const HELP = `shoutfetti: bulk actions from the command line

  login [--url URL]                      save a token (read from standard input)
  contacts import <file.csv|file.vcf>    add and update contacts
  contacts update <file>                 update existing contacts only
  contacts tag <file.csv>                add or remove tags
  contacts delete <file.csv>             delete contacts
  contacts export [--out file.csv]
  consent opt-out <file.csv> [--channel sms|email|both]
  template import|update|tag|delete|opt-out

  campaigns list
  campaigns send <id>                    show who would get it, and a plan ID
  campaigns send <id> --apply --plan ID  send exactly what that plan showed
          [--at 2027-03-01T10:00:00-06:00] [--wave 25 --gap 30]
  campaigns practice <id> [--apply --plan ID]
  runs list | pause <id> | resume <id> | cancel <id>

  social accounts                        the social accounts connected through SmartPost
  social posts                           what is scheduled, published or waiting
  social upload <picture-or-video>       add a file to the social library
  social template                        a starting CSV for scheduling in bulk
  social drafts <posts.csv> [--apply]    save each row as a draft here; nothing is sent
  social schedule <posts.csv>            show what each row would do, and a plan ID
  social schedule --drafts               the same, for every draft whose time is still ahead
  social schedule --apply --plan ID      schedule exactly what that plan showed
  social cancel <id>
  social releases                        campaigns that ride a release, and what each is waiting for
  social auto on|off                     schedule drafts by themselves as room opens in SmartPost

  labels sheets | themes                 the label sheets and designs to choose from
  labels return --out labels.pdf [--sheet 5160] [--theme spring-bloom] [--count N] [--start N] [--outlines]
                                         your saved return address, on a sheet of labels
  labels shipping <addresses.csv> --out labels.pdf [--sheet 5163] [--theme KEY] [--message special] [--copies N]
  labels shipping --everyone --out labels.pdf   everyone in your contacts with a full address
  labels template                        a starting CSV for shipping labels

  flyers list
  flyers render <id> --out flyer.jpg [--size mms|share|large] [--phone NUMBER] [--png]
                                         draws it for that contact, or for someone with no details

Bulk commands only PREVIEW until you add --apply.
  --apply              make the changes
  --create-rows 4,9    add these possible duplicates as new contacts
  --results out.csv    save the result for every row
  --json               machine-readable output

Encryption (see docs/ENCRYPTION.md):
  unlock [--recovery] [--url ADDRESS]    open a locked Shoutfetti over the network; asks for the passphrase
                                         (or reads SHOUTFETTI_PASSPHRASE, or a key file with --key-file)

On the server computer:
  admin setup-code | recovery-code | backup | key-path
  admin verify <backup> [--key-file path]
  admin restore <backup> [--key-file path] [--recovery] [--apply]
  On encrypted data these ask for the passphrase (or read SHOUTFETTI_PASSPHRASE). A backup of encrypted data needs no key file.

Token and address come from SHOUTFETTI_TOKEN and SHOUTFETTI_URL, or from "login".
Exit codes: 0 ok, 1 some rows failed, 2 wrong usage, 3 sign-in or server problem.`;

class CliError extends Error {
  code: number;
  constructor(message: string, code: number = EXIT.usage) {
    super(message);
    this.code = code;
  }
}

const configPath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'shoutfetti', 'cli.json');

function savedLogin(): { url?: string; token?: string } {
  try {
    return JSON.parse(readFileSync(configPath(), 'utf8'));
  } catch {
    return {};
  }
}

/** A token must never cross a network unencrypted. */
function safeUrl(input: string): string {
  const url = new URL(input);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new CliError('Use an https:// address (plain http is only allowed for localhost).');
  }
  return url.origin;
}

async function api(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Response> {
  const saved = savedLogin();
  const token = process.env.SHOUTFETTI_TOKEN || saved.token;
  const url = safeUrl(process.env.SHOUTFETTI_URL || saved.url || 'http://localhost:8787');
  if (!token) throw new CliError('No token. Create one in Settings, then run: shoutfetti login', EXIT.server);
  let response: Response;
  try {
    const file = body instanceof Blob;
    response = await fetch(url + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': file ? 'application/octet-stream' : 'application/json' }),
      },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
      redirect: 'error',
    });
  } catch {
    throw new CliError(`Could not reach Shoutfetti at ${url}. Is it running?`, EXIT.server);
  }
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new CliError(problem?.error ?? `The server answered ${response.status}.`, EXIT.server);
  }
  return response;
}

function readInput(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new CliError(`Could not read ${file}`);
  }
}

interface Options {
  drafts?: boolean;
  apply?: boolean;
  json?: boolean;
  channel?: string;
  'create-rows'?: string;
  results?: string;
  out?: string;
  url?: string;
  size?: string;
  plan?: string;
  at?: string;
  wave?: string;
  gap?: string;
  phone?: string;
  'key-file'?: string;
  recovery?: boolean;
}

async function bulk(kind: string, file: string | undefined, options: Options): Promise<number> {
  if (!file) throw new CliError('Which file?');
  const createRows = options['create-rows']?.split(',').map(Number);
  if (createRows?.some((n) => !Number.isInteger(n))) throw new CliError('--create-rows takes row numbers, like 4,9');
  const preview = (await (
    await api(`/api/bulk/${kind}/preview`, {
      content: readInput(file),
      format: /\.vcf$/i.test(file) ? 'vcard' : 'csv',
      channel: options.channel,
      createRows,
    })
  ).json()) as { planId: string; rows: Row[]; counts: Record<string, number>; ignoredColumns: string[] };

  let { rows, counts } = preview;
  let resultFile: string | null = null;
  if (options.apply) {
    const applied = (await (await api(`/api/bulk/${kind}/apply`, { planId: preview.planId })).json()) as
      { rows: Row[]; counts: Record<string, number>; csv: string };
    ({ rows, counts } = applied);
    resultFile = applied.csv;
  }
  if (options.results) {
    const { writeCsv } = await import('../server/csv.ts');
    writeFileSync(options.results, resultFile ?? writeCsv([['row', 'result', 'contact', 'detail'],
      ...rows.map((r) => [String(r.row), r.action, r.label, r.reason])]), { mode: 0o600 });
  }
  if (options.json) {
    console.log(JSON.stringify({ applied: Boolean(options.apply), counts, rows, ignoredColumns: preview.ignoredColumns }));
  } else {
    for (const r of rows) {
      console.log(`row ${r.row}\t${r.action}\t${printable(r.label)}${r.reason ? `\t${printable(r.reason)}` : ''}`);
    }
    if (preview.ignoredColumns.length) console.log(`Ignored columns: ${preview.ignoredColumns.map(printable).join(', ')}`);
    console.log(Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'The file has no rows.');
    if (!options.apply) console.log('Preview only. Nothing changed. Add --apply to make these changes.');
  }
  return counts.fail || counts.review ? EXIT.rowsFailed : EXIT.ok;
}

/** Sending always takes two steps: see the plan, then apply that exact plan. */
async function sendCommand(command: 'send' | 'practice', campaign: string | undefined, options: Options): Promise<number> {
  if (!/^\d+$/.test(campaign ?? '')) throw new CliError('Which message? See: campaigns list');
  if (!options.apply) {
    if (options.plan) throw new CliError('Add --apply to use that plan.');
    const plan = (await (await api(`/api/campaigns/${campaign}/plan`, {})).json()) as {
      planId: string; expiresAt: string; eligibleCount: number; skippedCount: number; totalSegments: number;
      pictureMessages: number; estimatedCost: number | null;
    };
    const list = (await (await api('/api/campaigns')).json()) as Array<{ id: number; channel: string }>;
    const isEmail = list.find((x) => x.id === Number(campaign))?.channel === 'email';
    if (options.json) console.log(JSON.stringify({ ...plan, recipients: undefined }));
    else {
      console.log(`${plan.eligibleCount} would get it, ${plan.skippedCount} would be skipped.`);
      console.log(isEmail ? 'Email.' : plan.pictureMessages ? `${plan.pictureMessages} picture messages.` : `${plan.totalSegments} text segments.`);
      if (plan.estimatedCost !== null) console.log(`Estimated cost: $${plan.estimatedCost.toFixed(2)}`);
      console.log(`Nothing was sent. To go ahead before ${plan.expiresAt}:`);
      console.log(`  shoutfetti campaigns ${command} ${campaign} --apply --plan ${plan.planId}`);
    }
    return EXIT.ok;
  }
  if (!options.plan) throw new CliError('Run it without --apply first, then pass the plan ID with --plan.');
  const sendAt = options.at ? Date.parse(options.at) : 0;
  if (options.at && (!sendAt || !/(Z|[+-]\d{2}:?\d{2})$/.test(options.at))) {
    throw new CliError('--at needs a date, time and time zone, like 2027-03-01T10:00:00-06:00');
  }
  const path = command === 'send' ? 'send' : 'practice-send';
  const result = await (await api(`/api/campaigns/${campaign}/${path}`, {
    planId: options.plan, sendAt, waveSize: Number(options.wave) || 0, waveGapMinutes: Number(options.gap) || 0,
  })).json();
  console.log(options.json ? JSON.stringify(result) : command === 'send' ? 'Started. Follow it with: runs list' : 'Practice recorded. Nothing was sent.');
  return EXIT.ok;
}

async function social(command: string | undefined, target: string | undefined, options: Options): Promise<number> {
  const { socialTemplate, readPosts, uploadFile, RowError } = await import('./social.ts');
  const client = {
    get: async <T>(path: string) => (await (await api(path)).json()) as T,
    post: async <T>(path: string, body: unknown) => (await (await api(path, body)).json()) as T,
    upload: async <T>(path: string, data: Blob) => (await (await api(path, data)).json()) as T,
  };
  if (command === 'template') {
    process.stdout.write(socialTemplate());
    return EXIT.ok;
  }
  if (command === 'accounts') {
    const status = await client.get<{ connected: boolean; live: boolean; accounts: Array<Record<string, string | number | boolean>> }>('/api/social');
    if (options.json) console.log(JSON.stringify(status));
    else {
      for (const a of status.accounts) {
        console.log(`${a.id}\t${a.platform}\t${printable(String(a.name))}${a.needsReactivation ? '\tneeds reconnecting' : a.canPublish ? '' : '\tcannot publish'}`);
      }
      console.log(status.live ? 'Social posting is on.' : 'Social posting is off.');
    }
    return EXIT.ok;
  }
  if (command === 'posts') {
    const list = await client.get<Array<{ id: number; state: string; scheduledAt: number; content: string; note: string }>>('/api/social/posts');
    if (options.json) console.log(JSON.stringify(list));
    else for (const p of list) console.log(`${p.id}\t${p.state}\t${new Date(p.scheduledAt).toISOString()}\t${printable(p.content.slice(0, 60))}${p.note ? `\t${printable(p.note)}` : ''}`);
    return EXIT.ok;
  }
  if (command === 'releases') {
    const list = await client.get<ReleaseCampaign[]>('/api/social/releases');
    if (options.json) console.log(JSON.stringify(list));
    else for (const c of list) {
      const left = Object.keys(c.gates).filter((g) => !c.live[g]);
      console.log(`${c.id}\t${c.state}\t${printable(c.app)} ${c.version}\t${c.posts.length} posts${left.length ? `\tnot out yet: ${left.join(', ')}` : ''}${c.note ? `\t${printable(c.note)}` : ''}`);
      for (const problem of c.problems) console.log(`\tproblem: ${printable(problem)}`);
    }
    return EXIT.ok;
  }
  if (command === 'auto') {
    if (target !== 'on' && target !== 'off') {
      const { autoFill } = await client.get<{ autoFill: boolean }>('/api/social');
      console.log(`Scheduling drafts by themselves is ${autoFill ? 'on' : 'off'}. Use: social auto on|off`);
      return EXIT.ok;
    }
    await api('/api/social/auto-fill', { on: target === 'on' }, 'PUT');
    console.log(target === 'on' ? 'On. Drafts are scheduled by themselves, earliest first, as room opens in SmartPost.' : 'Off. Drafts stay drafts until you schedule them.');
    return EXIT.ok;
  }
  if (command === 'cancel') {
    if (!/^\d+$/.test(target ?? '')) throw new CliError('Which post? See: social posts');
    await api(`/api/social/posts/${target}`, undefined, 'DELETE');
    console.log('Cancelled.');
    return EXIT.ok;
  }
  type Result = { row: number; action: string; reason: string; warnings: string[] };
  const report = (rows: Result[], planId = '') => {
    if (options.results) {
      writeFileSync(options.results, ['row,result,detail', ...rows.map((r) => `${r.row},${r.action},"${r.reason.replaceAll('"', '""')}"`)].join('\r\n') + '\r\n', { mode: 0o600 });
    }
    if (options.json) return console.log(JSON.stringify({ applied: Boolean(options.apply), planId, rows }));
    for (const r of rows) {
      console.log(`row ${r.row}\t${r.action}${r.reason ? `\t${printable(r.reason)}` : ''}`);
      for (const warning of r.warnings) console.log(`\tnote: ${printable(warning)}`);
    }
  };
  try {
    if (command === 'upload') {
      if (!target) throw new CliError('Which file?');
      const saved = await uploadFile(client, resolve(target));
      console.log(options.json ? JSON.stringify(saved) : `Added ${printable(saved.name)} (number ${saved.id}). Nothing was posted.`);
      return EXIT.ok;
    }
    if (command === 'drafts') {
      if (!target) throw new CliError('Which file?');
      const posts = await readPosts(client, resolve(target), readInput(target));
      const { rows } = await client.post<{ rows: Result[] }>('/api/social/drafts/bulk', { posts, apply: Boolean(options.apply) });
      report(rows);
      if (!options.json && !options.apply) console.log('Preview only. No drafts were saved. Add --apply to save them.');
      return rows.some((r) => r.action === 'fail') ? EXIT.rowsFailed : EXIT.ok;
    }
    if (command !== 'schedule') throw new CliError('Unknown command. Run: shoutfetti --help');
    let rows: Result[];
    let planId = '';
    if (options.apply) {
      if (!options.plan) throw new CliError('Run it without --apply first, then pass the plan ID with --plan.');
      rows = (await client.post<{ rows: Result[] }>('/api/social/apply', { planId: options.plan })).rows;
    } else {
      if (options.plan) throw new CliError('Add --apply to use that plan.');
      if (options.drafts) {
        ({ rows, planId } = await client.post<{ rows: Result[]; planId: string }>('/api/social/plan-drafts', {}));
      } else {
        if (!target) throw new CliError('Which file?');
        const posts = await readPosts(client, resolve(target), readInput(target));
        ({ rows, planId } = await client.post<{ rows: Result[]; planId: string }>('/api/social/plan', { posts }));
      }
    }
    report(rows, planId);
    if (!options.json && !options.apply) {
      if (options.drafts) console.log('Each row number is the number of a draft.');
      console.log(`Preview only. Nothing was scheduled. To go ahead:\n  shoutfetti social schedule --apply --plan ${planId}`);
    }
    return rows.some((r) => r.action === 'fail') ? EXIT.rowsFailed : EXIT.ok;
  } catch (error) {
    if (error instanceof RowError) throw new CliError(printable(error.message));
    throw error;
  }
}

type Row = { row: number; action: string; label: string; reason: string };

/** File contents must not be able to send control codes to the terminal. */
const printable = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');

/** Reads a secret without showing it. SHOUTFETTI_PASSPHRASE is used when set (never put it in a shell history or a file in the data folder). */
async function secret(label: string): Promise<string> {
  if (process.env.SHOUTFETTI_PASSPHRASE) return process.env.SHOUTFETTI_PASSPHRASE;
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  process.stderr.write(`${label}: `);
  return new Promise((done) => {
    let text = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stderr.write('\n');
          done(text);
          return;
        }
        if (ch === '\u0003') { process.stderr.write('\n'); process.exit(EXIT.usage); }
        if (ch === '\u007f') text = text.slice(0, -1);
        else text += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function unlockCommand(options: Options): Promise<number> {
  const saved = savedLogin();
  const url = safeUrl(String(options.url || process.env.SHOUTFETTI_URL || saved.url || 'http://localhost:8787'));
  const body = options['key-file'] ? { keyfile: readFileSync(resolve(String(options['key-file']))).toString('base64') }
    : options.recovery ? { recovery: await secret('Recovery key') } : { passphrase: await secret('Passphrase') };
  const response = await fetch(`${url}/api/vault/unlock`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(body), redirect: 'error',
  }).catch(() => { throw new CliError('Could not reach Shoutfetti.', EXIT.server); });
  if (!response.ok) throw new CliError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? 'That did not work.', EXIT.server);
  console.log('Unlocked.');
  return EXIT.ok;
}

async function admin(command: string | undefined, file: string | undefined, options: Options): Promise<number> {
  const [{ loadConfig }, { openDb }, auth, backup, { takeLock }] = await Promise.all([
    import('../server/config.ts'), import('../server/db.ts'), import('../server/auth.ts'),
    import('../server/backup.ts'), import('../server/lock.ts'),
  ]);
  const config = loadConfig(process.env, { locked: true });
  const [{ Vault, detectMode }, { setFileKey }] = await Promise.all([import('../server/vault/vault.ts'), import('../server/vault/storage.ts')]);
  const mode = detectMode(config.dataDir);
  if (mode === 'interrupted') throw new CliError('Protecting the data was interrupted. Start the server and enter the passphrase in the browser to finish it.');
  // Encrypted data is opened with the passphrase, here, for as long as this command runs. Nothing is written down.
  const vault = new Vault(config.dataDir);
  let dbKey: Buffer | null = null;
  const unlockHere = async () => {
    if (mode !== 'encrypted' || dbKey) return;
    const keys = await vault.unlock(options.recovery ? { recovery: await secret('Recovery key') } : { passphrase: await secret('Passphrase') });
    setFileKey(keys.files);
    dbKey = keys.database;
  };
  const keyFile = options['key-file'] ? resolve(options['key-file']) : backup.keyPath(config.dataDir);
  const withDb = <T>(work: (db: ReturnType<typeof openDb>) => T): T => {
    const db = openDb(config.dataDir, undefined, dbKey);
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  if (['setup-code', 'recovery-code', 'backup', 'verify', 'restore'].includes(command ?? '') && mode === 'encrypted') await unlockHere();
  switch (command) {
    case 'setup-code': {
      const code = withDb(auth.newSetupCode);
      console.log(code ?? 'Setup is already done. If you are locked out, use: admin recovery-code');
      return EXIT.ok;
    }
    case 'recovery-code':
      console.log(withDb(auth.addRecoveryCode));
      return EXIT.ok;
    case 'backup':
      console.log(withDb((db) => backup.createBackup(db, config.dataDir, config.backupDir, mode === 'encrypted' ? vault.store() : null)));
      return EXIT.ok;
    case 'key-path':
      if (mode === 'encrypted') {
        console.log('This install is encrypted. Backups are opened with your passphrase or recovery key, so there is no backup key file.');
        return EXIT.ok;
      }
      backup.backupKey(config.dataDir);
      console.log(backup.keyPath(config.dataDir));
      return EXIT.ok;
    case 'verify': {
      if (!file) throw new CliError('Which backup file?');
      mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
      const { contacts } = backup.verifyBackup(file, keyFile, config.dataDir, dbKey);
      console.log(`The backup is good. It holds ${contacts} contacts.`);
      return EXIT.ok;
    }
    case 'restore': {
      if (!file) throw new CliError('Which backup file?');
      mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
      if (mode === 'fresh' && backup.isProtectedBackup(file)) {
        // A new computer: the backup carries the keystore that opens it, so the passphrase (or recovery key) is all that is needed.
        if (!options.apply) { console.log('This would restore an encrypted backup onto this empty folder. Add --apply.'); return EXIT.ok; }
        const result = await backup.restoreProtectedOntoEmpty(file, config.dataDir, options.recovery ? { recovery: await secret('Recovery key') } : { passphrase: await secret('Passphrase') });
        console.log(`Restored ${result.contacts} contacts. Start Shoutfetti and unlock it with the same passphrase.`);
        return EXIT.ok;
      }
      const { contacts } = backup.verifyBackup(file, keyFile, config.dataDir, dbKey);
      if (!options.apply) {
        console.log(`This would replace the current data with a backup holding ${contacts} contacts.`);
        console.log('Later opt-outs are kept. Stop the server, then add --apply.');
        return EXIT.ok;
      }
      let release: () => void;
      try {
        // Held for the whole restore, so a server cannot start in the middle of it.
        release = takeLock(config.dataDir);
      } catch {
        throw new CliError('Stop the Shoutfetti server first.', EXIT.server);
      }
      const result = backup.restoreBackup(file, config.dataDir, keyFile, dbKey);
      release();
      if (result.currentUnreadable) {
        console.log('WARNING: the replaced data could not be read, so opt-outs made after this backup were NOT carried over.');
        console.log('Check for recent STOP and unsubscribe requests before sending anything.');
      }
      console.log('Real texting is now OFF, and unfinished sends are cancelled. Texts sent after this backup are not in');
      console.log('its history, so check Twilio before sending a recent message again.');
      console.log(`Restored. Opt-outs carried forward: ${result.keptOptOuts}. Sign in again and make new tokens.`);
      if (result.previous) console.log(`The replaced data (not encrypted) is at ${result.previous}. Delete it once you are happy.`);
      return EXIT.ok;
    }
    default:
      throw new CliError('Unknown admin command.');
  }
}

const LABEL_COLUMNS = ['name', 'street', 'street2', 'city', 'region', 'postal_code', 'country'];

/** Address labels as a PDF. Addresses are sent to the server only to be drawn; nothing is kept. */
async function labels(command: string | undefined, file: string | undefined, values: Record<string, string | boolean | undefined>): Promise<number> {
  const info = (await (await api('/api/labels')).json()) as {
    sheets: Array<{ key: string; names: string; across: number; down: number; width: number; height: number }>;
    themes: Array<{ key: string; name: string; category: string }>;
    defaults: { sheet: string; paper: string; theme: string; message: string; showFrom: boolean; from: Record<string, string>; custom?: unknown };
  };
  if (command === 'sheets') {
    for (const s of info.sheets) console.log(`${s.key}\t${s.across * s.down} per sheet\t${s.width} x ${s.height} in\t${s.names}`);
    return EXIT.ok;
  }
  if (command === 'themes') {
    for (const t of info.themes) console.log(`${t.key}\t${t.category}\t${printable(t.name)}`);
    return EXIT.ok;
  }
  if (command === 'template') {
    process.stdout.write(`${LABEL_COLUMNS.join(',')}\nPat Example,123 Main Street,,Springfield,IL,62704,\n`);
    return EXIT.ok;
  }
  if (command !== 'return' && command !== 'shipping') throw new CliError('Usage: labels return|shipping|sheets|themes|template');
  if (!values.out || typeof values.out !== 'string') throw new CliError('Say where to save the PDF: --out labels.pdf');
  const whole = (value: unknown, fallback: number, what: string) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,3}$/.test(value)) throw new CliError(`${what} must be a whole number`);
    return Number(value);
  };
  const d = info.defaults;
  const job: Record<string, unknown> = {
    kind: command, sheet: typeof values.sheet === 'string' ? values.sheet : command === 'shipping' ? '5163' : d.sheet,
    paper: d.paper, theme: typeof values.theme === 'string' ? values.theme : d.theme, message: typeof values.message === 'string' ? values.message : d.message,
    from: d.from, showFrom: d.showFrom, startAt: whole(values.start, 1, '--start'), outlines: Boolean(values.outlines), ...(d.custom ? { custom: d.custom } : {}),
  };
  if (command === 'return') job.copies = whole(values.count, 0, '--count');
  else {
    job.copies = whole(values.copies, 1, '--copies');
    if (values.everyone) {
      const all = (await (await api('/api/contacts')).json()) as Array<{ id: number; street: string; city: string; postalCode: string; firstName: string; lastName: string }>;
      job.contactIds = all.filter((c) => c.street && (c.city || c.postalCode) && (c.firstName || c.lastName)).map((c) => c.id);
    } else {
      if (!file) throw new CliError('Usage: labels shipping <addresses.csv> --out labels.pdf (or --everyone)');
      const table = readCsv(readInput(file));
      const headers = table.headers.map((h) => h.toLowerCase().replace(/\s+/g, '_'));
      const unknown = headers.filter((h) => h && !LABEL_COLUMNS.includes(h));
      if (unknown.length) throw new CliError(`Unknown columns: ${unknown.join(', ')}`);
      const cell = (row: string[], name: string) => row[headers.indexOf(name)] ?? '';
      job.recipients = table.rows.map((r) => ({
        name: cell(r.values, 'name'), street: cell(r.values, 'street'), street2: cell(r.values, 'street2'), city: cell(r.values, 'city'),
        region: cell(r.values, 'region'), postalCode: cell(r.values, 'postal_code'), country: cell(r.values, 'country'),
      }));
    }
  }
  const response = await api('/api/labels/pdf', job);
  writeFileSync(values.out, new Uint8Array(await response.arrayBuffer()), { mode: 0o600 });
  console.log(`Saved ${values.out} (${response.headers.get('x-labels') ?? '?'} labels). Print it at actual size.`);
  return EXIT.ok;
}

async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      apply: { type: 'boolean' }, drafts: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      channel: { type: 'string' }, 'create-rows': { type: 'string' }, results: { type: 'string' },
      out: { type: 'string' }, url: { type: 'string' }, 'key-file': { type: 'string' }, recovery: { type: 'boolean' },
      size: { type: 'string' }, phone: { type: 'string' }, png: { type: 'boolean' },
      sheet: { type: 'string' }, theme: { type: 'string' }, count: { type: 'string' }, start: { type: 'string' }, copies: { type: 'string' },
      message: { type: 'string' }, outlines: { type: 'boolean' }, everyone: { type: 'boolean' },
      plan: { type: 'string' }, at: { type: 'string' }, wave: { type: 'string' }, gap: { type: 'string' },
    },
  });
  const [group, command, file] = positionals;
  if (values.help || !group) {
    console.log(HELP);
    return values.help ? EXIT.ok : EXIT.usage;
  }
  if (group === 'login') {
    const url = safeUrl(values.url || 'http://localhost:8787');
    // Read from standard input so the token stays out of shell history.
    if (process.stdin.isTTY) console.error('Paste the token, press Return, then Control-D:');
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    const token = Buffer.concat(chunks).toString('utf8').trim();
    if (!token.startsWith('sft_')) throw new CliError('That does not look like a Shoutfetti token.');
    mkdirSync(dirname(configPath()), { recursive: true, mode: 0o700 });
    writeFileSync(configPath(), JSON.stringify({ url, token }), { mode: 0o600 });
    chmodSync(configPath(), 0o600);
    console.log(`Saved to ${configPath()}`);
    return EXIT.ok;
  }
  if (group === 'unlock') return unlockCommand(values);
  if (group === 'admin') return admin(command, file, values);
  if (group === 'template' && command) {
    process.stdout.write(await (await api(`/api/bulk/${encodeURIComponent(command)}/template.csv`)).text());
    return EXIT.ok;
  }
  if (group === 'contacts' && command === 'export') {
    const text = await (await api('/api/export/contacts.csv')).text();
    if (values.out) writeFileSync(values.out, text, { mode: 0o600 });
    else process.stdout.write(text);
    return EXIT.ok;
  }
  if (group === 'contacts' && command && ['import', 'update', 'tag', 'delete'].includes(command)) {
    return bulk(command, file, values);
  }
  if (group === 'consent' && command === 'opt-out') return bulk('opt-out', file, values);
  if (group === 'campaigns' && command === 'list') {
    const list = (await (await api('/api/campaigns')).json()) as Array<{ id: number; name: string; channel: string }>;
    if (values.json) console.log(JSON.stringify(list.map(({ id, name, channel }) => ({ id, name, channel }))));
    else for (const item of list) console.log(`${item.id}\t${item.channel === 'email' ? 'email' : 'text'}\t${printable(item.name)}`);
    return EXIT.ok;
  }
  if (group === 'campaigns' && (command === 'send' || command === 'practice')) return sendCommand(command, file, values);
  if (group === 'runs' && command === 'list') {
    const list = (await (await api('/api/runs')).json()) as Array<Record<string, string | number>>;
    if (values.json) console.log(JSON.stringify(list));
    else {
      for (const r of list) {
        console.log(`${r.id}\t${r.kind}\t${r.state}\t${printable(String(r.name))}\tsent ${r.sent}, waiting ${r.waiting}, failed ${r.failed}, unclear ${r.unknown}`);
      }
    }
    return EXIT.ok;
  }
  if (group === 'runs' && command && ['pause', 'resume', 'cancel'].includes(command)) {
    if (!/^\d+$/.test(file ?? '')) throw new CliError('Which send? See: runs list');
    await api(`/api/runs/${file}/${command}`, {});
    console.log('Done.');
    return EXIT.ok;
  }
  if (group === 'social') return social(command, file, values);
  if (group === 'flyers' && command === 'list') {
    const list = (await (await api('/api/flyers')).json()) as Array<{ id: number; name: string; updatedAt: string }>;
    if (values.json) console.log(JSON.stringify(list.map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))));
    else for (const f of list) console.log(`${f.id}\t${printable(f.name)}`);
    return EXIT.ok;
  }
  if (group === 'flyers' && command === 'render') {
    if (!/^\d+$/.test(file ?? '') || !values.out) throw new CliError('Usage: flyers render <id> --out flyer.jpg');
    const query = new URLSearchParams({ size: values.size ?? 'share' });
    // The phone number goes in the query string; it is never logged by the server.
    if (values.phone) query.set('phone', values.phone);
    const image = await (await api(`/api/flyers/${file}/image.${values.png ? 'png' : 'jpg'}?${query}`)).arrayBuffer();
    writeFileSync(values.out, new Uint8Array(image), { mode: 0o600 });
    console.log(`Saved ${values.out}`);
    return EXIT.ok;
  }
  if (group === 'labels') return labels(command, file, values);
  throw new CliError('Unknown command. Run: shoutfetti --help');
}

export async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv);
  } catch (error) {
    console.error((error as Error).message);
    if (error instanceof CliError) return error.code;
    return (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS') ? EXIT.usage : EXIT.server;
  }
}
