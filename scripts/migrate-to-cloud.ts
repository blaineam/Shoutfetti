// "npm run migrate": moves a running Shoutfetti (for example on a NAS) to a small cloud server with one command.
// It copies the encrypted data folder exactly as it is (it never needs, asks for or sees the passphrase), ships the image,
// starts the app behind a Cloudflare tunnel and checks that it answers and is locked. The old copy is never changed or deleted.
// Read docs/CLOUD-MIGRATION.md first. Try it with --dry-run: that prints everything it would do and changes nothing.
//
//   npm run migrate -- --provider hetzner --origin https://desk.example.com --from-container nas-user@nas.local:shoutfetti-shoutfetti-1 --dry-run
//
// Secrets (the provider token, the tunnel token) come from the environment or a hidden prompt. They are never accepted as options,
// never written to this repository, never printed, and are sent to the server on standard input, not on a command line.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');

export const PROVIDERS = ['hetzner', 'ssh'] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface Options {
  provider: Provider;
  /** The public https address the app will answer on. Passkeys belong to it. */
  origin: string;
  /** The address the old copy answers on, to say whether passkeys survive. */
  oldOrigin: string | null;
  /** A data folder on this computer (already copied, or a restored backup of the encrypted folder). */
  dataDir: string | null;
  /** `user@host:container`: copy /data out of that Docker container with `docker cp`. */
  fromContainer: string | null;
  fromDockerCommand: string;
  sourceStopped: boolean;
  /** An existing server (provider "ssh"), or the one this script made. */
  host: string | null;
  sshUser: string;
  sshKey: string;
  serverName: string;
  serverType: string;
  location: string;
  hetznerBackups: boolean;
  timezone: string;
  remoteDir: string;
  imageTag: string;
  skipBuild: boolean;
  onlyImage: boolean;
  replaceRemoteData: boolean;
  dryRun: boolean;
  yes: boolean;
}

export class UsageError extends Error {}

const HELP = `Move Shoutfetti to a cloud server. Nothing is deleted from where it runs now.

Usage: npm run migrate -- --provider <hetzner|ssh> --origin <https address> (--from-container user@host:name | --data <folder>) [options]

  --provider        hetzner: make a small server for you (token in HCLOUD_TOKEN). ssh: use a Debian or Ubuntu server you already have (--host).
  --origin          The public address, such as https://desk.example.com. Passkeys are tied to it.
  --old-origin      The address it answers on now. Used only to tell you whether passkeys carry over.
  --from-container  Copy the data out of a running or stopped Docker container: user@host:container-name.
  --from-docker     The docker command on that host. Default "docker". On a Synology use "sudo docker".
  --data            A data folder already on this computer (the encrypted one: keystore.json, shoutfetti.db, social-media/).
  --source-stopped  You have stopped the old Shoutfetti, so the copy is consistent and two copies cannot send. Required unless you type yes when asked.
  --host            The server to use (provider ssh), or one made earlier.
  --ssh-user        Default root.   --ssh-key  Private key to use. Default ~/.ssh/id_ed25519.
  --server-name     Default shoutfetti.   --server-type  Default cx23.   --location  Default nbg1.   --hetzner-backups  Add Hetzner's daily backups (+20%).
  --timezone        Default America/New_York.   --remote-dir  Default /opt/shoutfetti.   --image-tag  Default shoutfetti:cloud.
  --skip-build      Ship the image already tagged here.
  --only-image      Update an already migrated server with a new image, and nothing else.
  --replace-remote-data  Overwrite data already on the server. Off by default so a rerun cannot erase newer data.
  --dry-run         Print the plan and the files it would write. Changes nothing, asks for nothing, needs no network.
  --yes             Do not ask for confirmation.

Environment: HCLOUD_TOKEN (hetzner), TUNNEL_TOKEN (from the Cloudflare dashboard). If unset, you are asked, with the typing hidden.`;

export function parseOptions(argv: string[], env: NodeJS.ProcessEnv = process.env): Options {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        provider: { type: 'string' }, origin: { type: 'string' }, 'old-origin': { type: 'string' }, data: { type: 'string' },
        'from-container': { type: 'string' }, 'from-docker': { type: 'string' }, 'source-stopped': { type: 'boolean' },
        host: { type: 'string' }, 'ssh-user': { type: 'string' }, 'ssh-key': { type: 'string' }, 'server-name': { type: 'string' },
        'server-type': { type: 'string' }, location: { type: 'string' }, 'hetzner-backups': { type: 'boolean' }, timezone: { type: 'string' },
        'remote-dir': { type: 'string' }, 'image-tag': { type: 'string' }, 'skip-build': { type: 'boolean' }, 'only-image': { type: 'boolean' },
        'replace-remote-data': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, help: { type: 'boolean' },
      },
      allowPositionals: false,
    });
  } catch (error) {
    throw new UsageError(`${(error as Error).message}\n\n${HELP}`);
  }
  const v = parsed.values;
  if (v.help) throw new UsageError(HELP);
  const provider = v.provider as Provider | undefined;
  if (!provider) throw new UsageError(`--provider is required.\n\n${HELP}`);
  if (provider === ('fly' as string)) {
    throw new UsageError('Fly.io is compared in docs/CLOUD-MIGRATION.md but is not scripted: it has no Docker host to put the app and the tunnel side by side on one disk. Use hetzner, or ssh with any Debian or Ubuntu server.');
  }
  if (!PROVIDERS.includes(provider)) throw new UsageError(`--provider must be one of ${PROVIDERS.join(', ')}.`);
  const origin = v.origin?.replace(/\/+$/, '');
  if (!origin) throw new UsageError('--origin is required, for example https://desk.example.com.');
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new UsageError(`--origin is not an address: ${origin}`);
  }
  if (originUrl.protocol !== 'https:' || originUrl.pathname !== '/' || originUrl.search || originUrl.hash) throw new UsageError('--origin must be a plain https address with no path, such as https://desk.example.com.');
  const oldOrigin = v['old-origin']?.replace(/\/+$/, '') ?? null;
  if (oldOrigin && !/^https?:\/\/[^/\s]+$/.test(oldOrigin)) throw new UsageError('--old-origin must be an address with no path.');
  const onlyImage = !!v['only-image'];
  if (!onlyImage) {
    if (!v.data && !v['from-container']) throw new UsageError('Say where the data is: --from-container user@host:name or --data <folder>.');
    if (v.data && v['from-container']) throw new UsageError('Use --data or --from-container, not both.');
  }
  if (v['from-container'] && !/^[^\s@]+@[^\s:]+:[A-Za-z0-9_.-]+$/.test(v['from-container'])) throw new UsageError('--from-container must look like user@host:container-name.');
  if (provider === 'ssh' && !v.host) throw new UsageError('--provider ssh needs --host (the server to use).');
  const text = (name: string, value: string | undefined, fallback: string, pattern: RegExp): string => {
    const out = value ?? fallback;
    if (!pattern.test(out)) throw new UsageError(`--${name} has a value this script will not use: ${out}`);
    return out;
  };
  if (v.host && !/^[A-Za-z0-9._:-]+$/.test(v.host)) throw new UsageError('--host must be a name or an address.');
  const opts: Options = {
    provider,
    origin,
    oldOrigin,
    dataDir: v.data ? resolve(v.data) : null,
    fromContainer: v['from-container'] ?? null,
    fromDockerCommand: text('from-docker', v['from-docker'], 'docker', /^(sudo )?docker$/),
    sourceStopped: !!v['source-stopped'],
    host: v.host ?? null,
    sshUser: text('ssh-user', v['ssh-user'], 'root', /^[a-z_][a-z0-9_-]*$/),
    sshKey: v['ssh-key'] ? resolve(v['ssh-key']) : join(env.HOME ?? homedir(), '.ssh', 'id_ed25519'),
    serverName: text('server-name', v['server-name'], 'shoutfetti', /^[a-z0-9][a-z0-9-]{0,62}$/),
    serverType: text('server-type', v['server-type'], 'cx23', /^[a-z0-9-]+$/),
    location: text('location', v.location, 'nbg1', /^[a-z0-9-]+$/),
    hetznerBackups: !!v['hetzner-backups'],
    timezone: text('timezone', v.timezone, 'America/New_York', /^[A-Za-z0-9_+/-]+$/),
    remoteDir: text('remote-dir', v['remote-dir'], '/opt/shoutfetti', /^\/[A-Za-z0-9_./-]+$/),
    imageTag: text('image-tag', v['image-tag'], 'shoutfetti:cloud', /^[a-z0-9][a-z0-9_./:-]*$/),
    skipBuild: !!v['skip-build'],
    onlyImage,
    replaceRemoteData: !!v['replace-remote-data'],
    dryRun: !!v['dry-run'],
    yes: !!v.yes,
  };
  if (opts.onlyImage && !opts.host) throw new UsageError('--only-image needs --host (the server to update).');
  return opts;
}

// ── What gets written on the server ────────────────────────────────────────────────────────────────────────────────────────────

/** The compose file for the server. No port is published: only the tunnel can reach the app. The image is shipped, not built there. */
export function renderCompose(opts: Pick<Options, 'imageTag'>): string {
  return `# Written by npm run migrate. Edit freely; a later --only-image run replaces only the image.
services:
  shoutfetti:
    image: ${opts.imageTag}
    restart: unless-stopped
    environment:
      SHOUTFETTI_ORIGIN: \${SHOUTFETTI_ORIGIN:?}
      TZ: \${TZ:-America/New_York}
    volumes:
      - ./data:/data
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
    # Decrypted temporary copies stay in memory and are wiped after use.
    tmpfs:
      - /scratch:size=1g,mode=0700,uid=1000,gid=1000
    # Keep the disk from filling with logs.
    logging:
      driver: json-file
      options: { max-size: 10m, max-file: "3" }
    # No ports are published: only the tunnel reaches the app, over the private network compose makes.

  tunnel:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    command: tunnel --no-autoupdate run
    env_file: .env
    depends_on:
      - shoutfetti
    logging:
      driver: json-file
      options: { max-size: 10m, max-file: "3" }
`;
}

/** The server's .env. The tunnel token is only ever included when real (never in a dry run or a log). */
export function renderEnv(opts: Pick<Options, 'origin' | 'timezone'>, tunnelToken: string): string {
  return `SHOUTFETTI_ORIGIN=${opts.origin}\nTZ=${opts.timezone}\nTUNNEL_TOKEN=${tunnelToken}\n`;
}

/** What the Cloudflare dashboard needs, since the token alone does not say which address goes where. */
export function tunnelRoute(opts: Pick<Options, 'origin'>): { hostname: string; service: string } {
  return { hostname: new URL(opts.origin).hostname, service: 'http://shoutfetti:8787' };
}

/** First-boot setup for a new Hetzner server: Docker, a firewall that allows only ssh, and security updates. */
export function renderCloudInit(opts: Pick<Options, 'remoteDir' | 'timezone'>, sshPublicKey: string): string {
  return `#cloud-config
package_update: true
packages: [docker.io, docker-compose-v2, rsync, ufw, unattended-upgrades]
timezone: ${opts.timezone}
ssh_authorized_keys:
  - ${sshPublicKey.trim()}
write_files:
  - path: /etc/ssh/sshd_config.d/10-shoutfetti.conf
    content: |
      PasswordAuthentication no
      PermitRootLogin prohibit-password
runcmd:
  - ufw default deny incoming
  - ufw default allow outgoing
  - ufw allow 22/tcp
  - ufw --force enable
  - systemctl enable --now docker
  - mkdir -p ${opts.remoteDir}/data
  - chown 1000:1000 ${opts.remoteDir}/data
  - touch /var/lib/shoutfetti-ready
`;
}

// ── Steps ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Step {
  id: string;
  title: string;
  /** Plain lines shown in the plan, with secrets already left out. */
  detail: string[];
  /** True if it changes something outside this computer. */
  remote: boolean;
}

export function buildPlan(opts: Options): Step[] {
  const dest = `${opts.sshUser}@${opts.host ?? '<new server address>'}`;
  const steps: Step[] = [];
  const add = (id: string, title: string, detail: string[], remote = false) => steps.push({ id, title, detail, remote });
  add('preflight', 'Check this computer', ['needs ssh, rsync and docker here', opts.provider === 'hetzner' ? 'needs HCLOUD_TOKEN (asked, hidden, if unset)' : `uses the server you named: ${dest}`, 'needs TUNNEL_TOKEN (asked, hidden, if unset)']);
  if (!opts.onlyImage) {
    if (opts.fromContainer) {
      const [target, container] = opts.fromContainer.split(':') as [string, string];
      add('source', 'Copy the data out of the old one (it is only read, never changed)', [
        `ssh ${target} ${opts.fromDockerCommand} cp ${container}:/data -   (a tar stream, unpacked into a private folder on this computer)`,
        opts.sourceStopped ? 'you said it is stopped' : 'you will be asked to confirm it is stopped, so the copy is consistent and two copies never send',
      ]);
    } else {
      add('source', 'Use the data folder you named', [`${opts.dataDir} (read only)`]);
    }
    add('manifest', 'Fingerprint every file (sha256), to prove the copy is identical', ['keystore.json, shoutfetti.db and everything else; the passphrase is not involved']);
  }
  if (opts.provider === 'hetzner' && !opts.host) {
    add('provision', 'Make the server at Hetzner (this is the only step that costs money)', [
      `type ${opts.serverType} in ${opts.location}, Ubuntu 24.04, name ${opts.serverName}${opts.hetznerBackups ? ', with daily backups (+20%)' : ''}`,
      'registers your public ssh key; first boot installs Docker and a firewall that allows only ssh',
      'the price is read from Hetzner and shown before anything is created',
    ], true);
  }
  add('ready', 'Wait for the server to accept ssh and finish installing Docker', [`ssh ${dest}`], false);
  add('image', 'Build the image here and send it to the server', [
    opts.skipBuild ? `use the image already tagged ${opts.imageTag}` : `docker buildx build --platform <the server's> -t ${opts.imageTag} --load .`,
    `docker save ${opts.imageTag} | gzip | ssh ${dest} 'gunzip | docker load'`,
  ], true);
  if (!opts.onlyImage) {
    add('data', 'Send the data folder as it is', [
      `rsync -a --numeric-owner  ->  ${dest}:${opts.remoteDir}/data/`,
      opts.replaceRemoteData ? 'replaces data already on the server (you asked)' : 'refuses if the server already holds data, so a rerun can never erase newer data',
      'ownership set to uid 1000, the app\'s user',
    ], true);
    add('verify-data', 'Check every file on the server against the fingerprints', ['sha256sum on the server, compared on this computer']);
  }
  if (!opts.onlyImage) add('config', 'Write the compose file and .env on the server', [`${opts.remoteDir}/compose.yaml`, `${opts.remoteDir}/.env (mode 600; holds the tunnel token, sent on standard input)`], true);
  add('start', opts.onlyImage ? 'Start the new image' : 'Start the app and the tunnel', ['docker compose up -d'], true);
  add('check', 'Check it', ['/healthz answers inside the server', 'it is locked (the app waits for the passphrase; this script never has it)', 'the lock page is served', 'the tunnel reports a connection', `then ${opts.origin}/healthz, if the route exists yet`]);
  return steps;
}

export function nextSteps(opts: Options, ip: string | null): string[] {
  const route = tunnelRoute(opts);
  const host = `${opts.sshUser}@${ip ?? opts.host ?? '<server>'}`;
  const sameOrigin = opts.oldOrigin !== null && opts.oldOrigin === opts.origin;
  const lines = [
    '1. In the Cloudflare dashboard, open the tunnel whose token you used: Networking > Tunnels > your tunnel > Published application routes.',
    `   Add the route  ${route.hostname}  ->  ${route.service}   (Type HTTP). Do not put Cloudflare Access in front of it.`,
    '2. Stop the old one so two copies never send. It stays on disk, untouched, as your rollback:',
    opts.fromContainer ? `   ssh ${opts.fromContainer.split(':')[0]} ${opts.fromDockerCommand} stop ${opts.fromContainer.split(':')[1]}` : '   stop the old Shoutfetti (do not delete it).',
    `3. Open ${opts.origin} . It says "Shoutfetti is locked". Enter your passphrase. Nothing else needs it.`,
  ];
  if (sameOrigin) lines.push('4. The address is unchanged, so your passkeys keep working: use "Unlock with passkey" if you have one.');
  else {
    lines.push(
      `4. The address changed${opts.oldOrigin ? ` (${opts.oldOrigin} -> ${opts.origin})` : ''}, so passkeys do not carry over: they belong to the address. After unlocking, make a recovery code on the server and use it on the sign-in page ("Lost your passkey?") to create a new passkey:`,
      `   ssh ${host} 'cd ${opts.remoteDir} && docker compose exec shoutfetti node bin/shoutfetti.js admin recovery-code'`,
    );
  }
  lines.push(
    '5. Check Texting, Email and Social still show connected, and that scheduled items are still there. Anything due while it moved is yours to resend or reschedule.',
    '   Twilio, the Cloudflare Worker and your iPhone shortcut point at the old address if it changed: update them (docs/guide/28-move-to-another-instance.md).',
    `Rollback (nothing was deleted): ssh ${host} 'cd ${opts.remoteDir} && docker compose stop', start the old container again, and point the tunnel route back. See docs/CLOUD-MIGRATION.md#rollback.`,
  );
  return lines;
}

// ── Doing it ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Shell {
  /** Runs a program. Rejects on a non-zero exit unless `allowFail`. Secrets go in `input`, never in `args`. */
  (command: string, args: string[], extra?: { input?: string | Buffer; allowFail?: boolean; pipeTo?: { command: string; args: string[] }; inherit?: boolean }): Promise<{ code: number; out: string }>;
}
export interface Deps {
  sh: Shell;
  fetch: typeof fetch;
  secret: (name: string, label: string) => Promise<string>;
  confirm: (question: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  say: (line: string) => void;
  stateDir: string;
  readFile: (path: string) => string;
}

export const realShell: Shell = (command, args, extra = {}) =>
  new Promise((resolvePromise, reject) => {
    const first = spawn(command, args, { stdio: [extra.input !== undefined ? 'pipe' : 'ignore', extra.pipeTo ? 'pipe' : 'pipe', extra.inherit ? 'inherit' : 'pipe'] });
    let out = '';
    let err = '';
    let last = first;
    if (extra.pipeTo) {
      last = spawn(extra.pipeTo.command, extra.pipeTo.args, { stdio: ['pipe', 'pipe', 'pipe'] });
      first.stdout!.pipe(last.stdin!);
      last.stdout!.on('data', (d) => (out += d));
      last.stderr!.on('data', (d) => (err += d));
    } else first.stdout!.on('data', (d) => (out += d));
    first.stderr?.on('data', (d) => (err += d));
    if (extra.input !== undefined) first.stdin!.end(extra.input);
    first.on('error', reject);
    let codes = 0;
    let failed = 0;
    const procs = extra.pipeTo ? [first, last] : [first];
    for (const p of procs) {
      p.on('close', (code) => {
        failed ||= code ?? 1;
        if (++codes === procs.length) {
          if (failed && !extra.allowFail) reject(new Error(`${command} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ').slice(0, 200)} failed (${failed}): ${err.trim().slice(-400)}`));
          else resolvePromise({ code: failed, out });
        }
      });
    }
  });

/** Types without echo. */
export function hiddenPrompt(label: string): Promise<string> {
  return new Promise((resolvePromise) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const stdout = process.stdout as unknown as { write: (s: string) => boolean };
    const original = stdout.write.bind(process.stdout);
    process.stdout.write(`${label}: `);
    stdout.write = (s: string) => (s === '\n' || s === '\r\n' ? original(s) : true);
    rl.question('', (answer) => {
      stdout.write = original;
      rl.close();
      resolvePromise(answer.trim());
    });
  });
}

const STATE = 'migrate-state.json';
const loadState = (deps: Deps): { serverId?: number; ip?: string } => {
  try {
    return JSON.parse(deps.readFile(join(deps.stateDir, STATE)));
  } catch {
    return {};
  }
};
const saveState = (deps: Deps, state: object): void => {
  mkdirSync(deps.stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(deps.stateDir, STATE), JSON.stringify(state), { mode: 0o600 });
};

/** sha256 of every file under a folder, relative path to hash. Paths are sorted so two folders compare equal. */
export function manifestOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else if (entry.isFile()) out[`${prefix}${entry.name}`] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  walk(dir, '');
  return out;
}

/** Reads `sha256sum` output (hash, two spaces, ./path) into the same shape as manifestOf. */
export function parseSha256sum(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *]\.\/(.+)$/.exec(line.trim());
    if (m) out[m[2]!] = m[1]!;
  }
  return out;
}

export function diffManifests(want: Record<string, string>, got: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, hash] of Object.entries(want)) {
    if (!(file in got)) problems.push(`missing on the server: ${file}`);
    else if (got[file] !== hash) problems.push(`different on the server: ${file}`);
  }
  for (const file of Object.keys(got)) if (!(file in want)) problems.push(`extra on the server: ${file}`);
  return problems;
}

/** Checks a data folder looks like an encrypted Shoutfetti one. It reads nothing secret: file names and one JSON shape. */
export function checkDataFolder(dir: string): string[] {
  const problems: string[] = [];
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [`${dir} is not a folder`];
  for (const name of ['keystore.json', 'shoutfetti.db']) if (!existsSync(join(dir, name))) problems.push(`${name} is missing. This does not look like an encrypted Shoutfetti data folder.`);
  const wal = join(dir, 'shoutfetti.db-wal');
  if (existsSync(wal) && statSync(wal).size > 0) problems.push('shoutfetti.db-wal is not empty: the old one was running when this was copied. Stop it and copy again, or the copy may be missing recent work.');
  if (existsSync(join(dir, 'backup.key'))) problems.push('backup.key is here, so this install is not encrypted at rest with a passphrase. This script moves encrypted installs; use docs/guide/28-move-to-another-instance.md instead.');
  return problems;
}

const platformFor = (machine: string): string => (/^(aarch64|arm64)/.test(machine.trim()) ? 'linux/arm64' : 'linux/amd64');

export async function execute(opts: Options, deps: Deps): Promise<void> {
  const { sh, say } = deps;
  const dest = () => `${opts.sshUser}@${host}`;
  let host = opts.host ?? '';
  const sshArgs = ['-i', opts.sshKey, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];
  const ssh = (command: string, extra: Parameters<Shell>[2] = {}) => sh('ssh', [...sshArgs, dest(), command], extra);
  const staging = join(deps.stateDir, 'staging');
  const compose = `cd ${opts.remoteDir} && docker compose`;

  say('Checking this computer…');
  for (const tool of ['ssh', 'rsync', 'docker']) {
    if ((await sh('sh', ['-c', `command -v ${tool}`], { allowFail: true })).code !== 0) throw new Error(`${tool} is not installed on this computer.`);
  }
  if (!existsSync(opts.sshKey)) throw new Error(`No ssh key at ${opts.sshKey}. Make one with ssh-keygen -t ed25519, or pass --ssh-key.`);
  const tunnelToken = await deps.secret('TUNNEL_TOKEN', 'Cloudflare tunnel token (from the dashboard; typing is hidden)');
  if (!/^[A-Za-z0-9_=+/.-]{40,}$/.test(tunnelToken)) throw new Error('That does not look like a Cloudflare tunnel token. Copy only the long token, not the whole command.');

  let local = opts.dataDir;
  let want: Record<string, string> = {};
  if (!opts.onlyImage) {
    if (opts.fromContainer) {
      const [target, container] = opts.fromContainer.split(':') as [string, string];
      if (!opts.sourceStopped && !opts.yes && !(await deps.confirm(`Is the old Shoutfetti STOPPED (so the copy is consistent and two copies never send)? Stop it with: ssh ${target} ${opts.fromDockerCommand} stop ${container}`))) {
        throw new Error('Stop the old one first (stopping is reversible; nothing is deleted), then run this again.');
      }
      say('Copying the data out of the old one (read only)…');
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      local = join(staging, 'data');
      await sh('rm', ['-rf', local]);
      await sh('ssh', [target, `${opts.fromDockerCommand} cp ${container}:/data -`], { pipeTo: { command: 'tar', args: ['-x', '-C', staging, '--no-same-owner'] } });
    } else if (!opts.sourceStopped && !opts.yes && !(await deps.confirm('Is the old Shoutfetti STOPPED, so this folder is a consistent copy?'))) {
      throw new Error('Stop the old one first, then run this again.');
    }
    const problems = checkDataFolder(local!);
    if (problems.length) throw new Error(problems.join('\n'));
    say('Fingerprinting the data…');
    want = manifestOf(local!);
    say(`  ${Object.keys(want).length} files.`);
  }

  // Provision.
  let state = loadState(deps);
  if (opts.provider === 'hetzner' && !opts.host) {
    const token = await deps.secret('HCLOUD_TOKEN', 'Hetzner Cloud API token (Read & Write; typing is hidden)');
    const api = async (method: string, path: string, body?: unknown): Promise<any> => {
      const response = await deps.fetch(`https://api.hetzner.cloud/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
      const json = (await response.json().catch(() => ({}))) as any;
      if (!response.ok) throw new Error(`Hetzner refused ${method} ${path}: ${json?.error?.message ?? response.status}`);
      return json;
    };
    if (state.serverId && state.ip) {
      say(`Reusing the server made earlier (${state.ip}).`);
      host = state.ip;
    } else {
      const types = (await api('GET', '/server_types?per_page=50')).server_types as Array<{ name: string; deprecated?: boolean; prices: Array<{ location: string; price_monthly: { gross: string } }>; cores: number; memory: number; disk: number; architecture: string }>;
      const type = types.find((t) => t.name === opts.serverType);
      if (!type) throw new Error(`Hetzner has no server type "${opts.serverType}". Available: ${types.filter((t) => !t.deprecated).map((t) => t.name).join(', ')}. Pass --server-type.`);
      const price = type.prices.find((p) => p.location === opts.location)?.price_monthly.gross;
      if (!price) throw new Error(`${opts.serverType} is not sold in ${opts.location}.`);
      const monthly = Number(price) * (opts.hetznerBackups ? 1.2 : 1);
      say(`Hetzner ${opts.serverType}: ${type.cores} cores, ${type.memory} GB memory, ${type.disk} GB disk, ${type.architecture}, about ${monthly.toFixed(2)} per month including tax in Hetzner's currency, billed by the hour.`);
      if (!opts.yes && !(await deps.confirm('Make this server now?'))) throw new Error('Stopped before creating anything.');
      const publicKey = deps.readFile(`${opts.sshKey}.pub`);
      const keyName = `shoutfetti-${opts.serverName}`;
      const existing = (await api('GET', `/ssh_keys?name=${encodeURIComponent(keyName)}`)).ssh_keys as Array<{ id: number }>;
      const keyId = existing[0]?.id ?? (await api('POST', '/ssh_keys', { name: keyName, public_key: publicKey.trim() })).ssh_key.id;
      const made = await api('POST', '/servers', {
        name: opts.serverName, server_type: opts.serverType, location: opts.location, image: 'ubuntu-24.04', ssh_keys: [keyId],
        user_data: renderCloudInit(opts, publicKey), backups: opts.hetznerBackups, public_net: { enable_ipv4: true, enable_ipv6: true },
        labels: { app: 'shoutfetti' },
      });
      state = { serverId: made.server.id, ip: made.server.public_net.ipv4.ip };
      saveState(deps, state);
      host = state.ip!;
      say(`Server ${made.server.id} is being made at ${host}.`);
    }
  }

  // Wait for ssh and Docker.
  say('Waiting for the server…');
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    const r = await ssh('test -f /var/lib/shoutfetti-ready || (command -v docker >/dev/null && docker compose version >/dev/null)', { allowFail: true });
    ready = r.code === 0;
    if (!ready) await deps.sleep(10_000);
  }
  if (!ready) throw new Error(`The server at ${host} did not become ready in 10 minutes. It is still there: check it, then run this again (it reuses the server).`);
  if ((await ssh('command -v docker >/dev/null && docker compose version >/dev/null', { allowFail: true })).code !== 0) {
    throw new Error('Docker with the compose plugin is not on that server. Install them (Debian or Ubuntu: apt install docker.io docker-compose-v2) and run again.');
  }
  await ssh(`mkdir -p ${opts.remoteDir}/data && chown 1000:1000 ${opts.remoteDir}/data`);

  // Image.
  const machine = (await ssh('uname -m')).out;
  const platform = platformFor(machine);
  if (!opts.skipBuild) {
    say(`Building the image for ${platform}…`);
    await sh('docker', ['buildx', 'build', '--platform', platform, '-t', opts.imageTag, '--load', root], { inherit: true });
  }
  say('Sending the image…');
  await sh('docker', ['save', opts.imageTag], { pipeTo: { command: 'sh', args: ['-c', `gzip | ssh ${sshArgs.map((a) => JSON.stringify(a)).join(' ')} ${dest()} 'gunzip | docker load'`] } });

  if (!opts.onlyImage) {
    // Data.
    const hasData = (await ssh(`test -e ${opts.remoteDir}/data/keystore.json`, { allowFail: true })).code === 0;
    if (hasData && !opts.replaceRemoteData) {
      say('The server already holds data. Leaving it alone (use --replace-remote-data to overwrite). Checking it matches…');
    } else {
      if (hasData) await ssh(`cd ${opts.remoteDir} && docker compose stop shoutfetti || true`, { allowFail: true });
      say('Sending the data folder…');
      await sh('rsync', ['-a', '--numeric-owner', '--delete', '-e', ['ssh', ...sshArgs].join(' '), `${local}/`, `${dest()}:${opts.remoteDir}/data/`]);
      await ssh(`chown -R 1000:1000 ${opts.remoteDir}/data && chmod 700 ${opts.remoteDir}/data`);
    }
    say('Checking every file on the server…');
    const got = parseSha256sum((await ssh(`cd ${opts.remoteDir}/data && find . -type f -print0 | sort -z | xargs -0 sha256sum`)).out);
    const problems = diffManifests(want, got);
    if (problems.length) throw new Error(`The server's copy is not identical:\n${problems.slice(0, 10).join('\n')}`);
    say('  Identical.');

    await ssh(`cat > ${opts.remoteDir}/compose.yaml`, { input: renderCompose(opts) });
    await ssh(`umask 077 && cat > ${opts.remoteDir}/.env`, { input: renderEnv(opts, tunnelToken) });
  }

  say('Starting…');
  await ssh(`${compose} up -d`);

  // Checks.
  const inside = (script: string) => ssh(`${compose} exec -T shoutfetti node -e ${JSON.stringify(script)}`, { allowFail: true });
  const hostHeader = new URL(opts.origin).host;
  const fetchInside = (path: string, print: string) => `fetch('http://127.0.0.1:8787${path}',{headers:{host:'${hostHeader}'}}).then(async r=>{console.log(r.status+' '+(${print}));},e=>{console.log('0 '+e.message)})`;
  let healthy = false;
  for (let i = 0; i < 30 && !healthy; i++) {
    healthy = /^200\b/.test((await inside(fetchInside('/healthz', 'await r.text()'))).out.trim());
    if (!healthy) await deps.sleep(2000);
  }
  if (!healthy) throw new Error('The app did not answer /healthz. Look at: ssh ' + dest() + ` '${compose} logs --tail 50 shoutfetti'`);
  say('  /healthz answers.');
  const status = (await inside(fetchInside('/api/vault/status', 'await r.text()'))).out.trim();
  if (!/"state":"locked"/.test(status)) throw new Error(`Expected the app to start locked, but /api/vault/status said: ${status.slice(0, 200)}. If it says "fresh", the data folder was not copied where the app reads it.`);
  say('  It is locked, as it should be: it waits for your passphrase.');
  const page = (await inside(fetchInside('/', 'r.headers.get("content-type")+" "+(await r.text()).includes("id=\\"unlock\\"")'))).out.trim();
  if (!/^200 text\/html.* true$/.test(page)) throw new Error(`The lock page did not come up: ${page.slice(0, 200)}`);
  say('  The lock page is served.');
  let connected = false;
  for (let i = 0; i < 15 && !connected; i++) {
    connected = /Registered tunnel connection/.test((await ssh(`${compose} logs --tail 100 tunnel 2>&1`, { allowFail: true })).out);
    if (!connected) await deps.sleep(2000);
  }
  say(connected ? '  The tunnel is connected to Cloudflare.' : '  The tunnel has not reported a connection yet. Check the token: ssh ' + dest() + ` '${compose} logs tunnel'`);
  let publicOk = false;
  for (let i = 0; i < 5 && !publicOk; i++) {
    try {
      publicOk = (await deps.fetch(`${opts.origin}/healthz`, { signal: AbortSignal.timeout(8000), redirect: 'error' })).ok;
    } catch {
      /* not routed yet */
    }
    if (!publicOk) await deps.sleep(3000);
  }
  say(publicOk ? `  ${opts.origin}/healthz answers from here.` : `  ${opts.origin} does not answer yet. That is expected until you add the route (step 1 below).`);

  say('');
  say('Done. The server is up and locked; nothing was changed or deleted at the old one. What is left is yours to do:');
  for (const line of nextSteps(opts, host)) say(line);
}

// ── Command line ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function planText(opts: Options): string[] {
  const lines = [opts.dryRun ? 'DRY RUN: nothing is created, copied or changed, and no network is used.' : 'Plan:', ''];
  buildPlan(opts).forEach((step, i) => {
    lines.push(`${i + 1}. ${step.title}${step.remote ? '  [changes the new server]' : ''}`);
    for (const d of step.detail) lines.push(`     ${d}`);
  });
  lines.push('', 'The old Shoutfetti is only read from, never changed or deleted.', '');
  return lines;
}

if (import.meta.main) {
  let opts: Options;
  try {
    opts = parseOptions(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exit(error.message.startsWith('Move Shoutfetti') ? 0 : 2);
  }
  for (const line of planText(opts)) console.log(line);
  if (opts.dryRun) {
    console.log('compose.yaml that would be written on the server:\n');
    console.log(renderCompose(opts));
    console.log('.env that would be written (the token is a placeholder here):\n');
    console.log(renderEnv(opts, '<your tunnel token>'));
    console.log(`Cloudflare dashboard route to add: ${tunnelRoute(opts).hostname} -> ${tunnelRoute(opts).service}\n`);
    console.log('What you would still do afterwards:');
    for (const line of nextSteps(opts, null)) console.log(line);
    process.exit(0);
  }
  const deps: Deps = {
    sh: realShell,
    fetch,
    secret: async (name, label) => process.env[name] || hiddenPrompt(label),
    confirm: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await new Promise<string>((r) => rl.question(`${question} (yes/no) `, r));
      rl.close();
      return /^y(es)?$/i.test(answer.trim());
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    say: (line) => console.log(line),
    stateDir: join(homedir(), '.shoutfetti-migrate'),
    readFile: (path) => readFileSync(path, 'utf8'),
  };
  execute(opts, deps).catch((error) => {
    console.error(`\nStopped: ${(error as Error).message}`);
    console.error('Nothing at the old Shoutfetti was changed. The command is safe to run again.');
    process.exit(1);
  });
}
