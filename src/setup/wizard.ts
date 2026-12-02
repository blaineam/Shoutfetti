// "npm run setup": takes a computer from a fresh copy to a running Shoutfetti with a browser
// open at the first sign-in. Everything outside this file goes through `System`, so the whole
// conversation can be tested without touching a real computer.
import { join } from 'node:path';
import { cleanWorkerAddress, cleanWorkerName, deployedAddress, EDGE_FOLDER, edgeNames, edgeWranglerConfig, findDatabase, findNamespace, signedOut, WRANGLER } from './edge.ts';
import { launchAgent, logFile, serverLabel, TUNNEL_LABEL } from './service.ts';
import { cleanHostname, cleanTunnelName, parseTunnelList, type Tunnel, TUNNEL_CONFIG, tunnelConfig } from './tunnel.ts';

export interface Ran {
  ok: boolean;
  output: string;
}

export interface System {
  platform: string;
  nodeVersion: string;
  nodePath: string;
  home: string;
  /** Where the Shoutfetti code is. */
  root: string;
  dataDir: string;
  say(text: string): void;
  ask(question: string): Promise<string>;
  /** Runs a program. With `show`, the person sees its output and can answer it. */
  run(command: string, args: string[], show?: boolean, env?: Record<string, string>): Promise<Ran>;
  /** The full path of a program, or null if it is not installed. */
  find(command: string): string | null;
  exists(path: string): boolean;
  read(path: string): string | null;
  /** Writes a file only its owner can read, creating folders as needed. */
  write(path: string, content: string): void;
  remove(path: string): void;
  /** A new random secret, for the Cloudflare Worker's key. */
  newKey(): string;
  /** Waits for an address to answer "ok". */
  reachable(url: string, seconds: number): Promise<boolean>;
  /** Whether a passkey already exists, and if not, a fresh setup code. */
  setupCode(): string | null;
  /** Why Shoutfetti cannot run in the background here, or nothing if it can. */
  cannotRunInBackground(): Promise<string>;
  /** Installs the background service and waits for it to answer. */
  installServer(port: number): Promise<void>;
  openBrowser(url: string): void;
  userId: number;
}

export class SetupStopped extends Error {}

export interface Choices {
  origin: string;
  port: number;
  tunnel: Tunnel | null;
  /** The Cloudflare Worker that shows the public pages, if chosen. */
  edge: string | null;
}

const DEFAULT_PORT = 8787;

async function yes(system: System, question: string, normally = true): Promise<boolean> {
  for (;;) {
    const answer = (await system.ask(`${question} ${normally ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    if (!answer) return normally;
    if (['y', 'yes'].includes(answer)) return true;
    if (['n', 'no'].includes(answer)) return false;
    system.say('Please answer y or n.');
  }
}

async function choose<T>(system: System, question: string, check: (answer: string) => T | null, hint: string): Promise<T> {
  for (let tries = 0; tries < 5; tries++) {
    const found = check(await system.ask(`${question} `));
    if (found !== null) return found;
    system.say(hint);
  }
  throw new SetupStopped('Stopped after too many tries. Run "npm run setup" again when you are ready.');
}

const step = (system: System, title: string) => system.say(`\n=== ${title} ===`);

export function saved(system: System): { origin?: string; port?: number; edge?: { url?: string; name?: string } } {
  try {
    return JSON.parse(system.read(join(system.dataDir, 'config.json')) ?? '{}');
  } catch {
    return {};
  }
}

async function requireOk(system: System, command: string, args: string[], problem: string, show = false): Promise<string> {
  const result = await system.run(command, args, show);
  if (!result.ok) throw new SetupStopped(`${problem}${result.output ? `\n\n${result.output.trim()}` : ''}`);
  return result.output;
}

async function installCloudflared(system: System): Promise<string> {
  let found = system.find('cloudflared');
  if (found) return found;
  system.say('Cloudflare\'s free tunnel program, "cloudflared", is not installed.');
  if (system.platform === 'darwin' && system.find('brew') && await yes(system, 'Install it now with Homebrew?')) {
    await requireOk(system, 'brew', ['install', 'cloudflared'], 'Homebrew could not install cloudflared.', true);
    found = system.find('cloudflared');
  }
  if (!found) {
    throw new SetupStopped('Install cloudflared, then run "npm run setup" again:\nhttps://developers.cloudflare.com/tunnel/downloads/');
  }
  return found;
}

/** Creates (or reuses) the tunnel, points the address at it and writes its settings file. */
async function setUpTunnel(system: System, hostname: string, port: number): Promise<{ tunnel: Tunnel; program: string; config: string }> {
  const program = await installCloudflared(system);
  const folder = join(system.home, '.cloudflared');
  if (!system.exists(join(folder, 'cert.pem'))) {
    system.say('\nA browser window will open. Sign in to Cloudflare and choose the domain your address ends with.');
    await requireOk(system, program, ['tunnel', 'login'], 'Cloudflare sign-in did not finish.', true);
  }
  const list = async () => parseTunnelList(
    await requireOk(system, program, ['tunnel', 'list', '--output', 'json'], 'Could not list your Cloudflare tunnels.'),
  );
  let name = 'shoutfetti';
  let tunnel = (await list()).find((t) => t.name === name);
  // A tunnel made on another computer cannot be run here: its key file is not on this one.
  while (tunnel && !system.exists(join(folder, `${tunnel.id}.json`))) {
    system.say(`A tunnel called "${name}" exists, but its key file is not on this computer.`);
    name = await choose(system, 'Name for a new tunnel:', cleanTunnelName, 'Use letters, numbers and dashes.');
    tunnel = (await list()).find((t) => t.name === name);
  }
  if (!tunnel) {
    await requireOk(system, program, ['tunnel', 'create', name], 'Could not create the tunnel.');
    tunnel = (await list()).find((t) => t.name === name);
    if (!tunnel) throw new SetupStopped('Cloudflare did not list the new tunnel. Run "npm run setup" again.');
  }
  // Never with --overwrite-dns: an address already in use may be somebody's live website.
  const routed = await system.run(program, ['tunnel', 'route', 'dns', tunnel.id, hostname]);
  if (!routed.ok) {
    system.say(`\nCloudflare would not point ${hostname} at the tunnel:\n${routed.output.trim()}`);
    system.say('If the address already has a DNS record, Shoutfetti will not replace it.');
    if (!await yes(system, `Is ${hostname} already pointing at this tunnel?`, false)) {
      throw new SetupStopped('Choose an address that is not used yet, or remove its record in Cloudflare, then run "npm run setup" again.');
    }
  }
  const config = join(folder, TUNNEL_CONFIG);
  system.write(config, tunnelConfig(tunnel.id, join(folder, `${tunnel.id}.json`), hostname, port));
  return { tunnel, program, config };
}


/** Creates (or reuses) the Worker's database and picture store, deploys it and gives it its key. */
async function setUpWorker(system: System, before: { edge?: { url?: string; name?: string } }): Promise<{ url: string; name: string }> {
  const npx = system.find('npx');
  if (!npx) throw new SetupStopped('npx comes with Node.js and was not found. Install Node.js from https://nodejs.org, then run "npm run setup" again.');
  const wrangler = (args: string[], show = false, env?: Record<string, string>) => system.run(npx, ['--yes', WRANGLER, ...args], show, env);
  const need = async (args: string[], problem: string, show = false, env?: Record<string, string>) => {
    const result = await wrangler(args, show, env);
    if (!result.ok) throw new SetupStopped(`${problem}${result.output ? `\n\n${result.output.trim()}` : ''}`);
    return result.output;
  };

  system.say('\nThis puts the pages customers see on Cloudflare Workers, which has a free plan: the sign-up form,');
  system.say('terms and privacy pages, pictures for texts, and a mailbox for sign-ups and replies. It stays up');
  system.say('when this computer is off. This computer only ever dials out to it. You need a Cloudflare account');
  system.say('(free): https://dash.cloudflare.com/sign-up');

  const who = await wrangler(['whoami']);
  if (!who.ok || signedOut(who.output)) {
    system.say('\nA browser window will open. Sign in to Cloudflare and allow Wrangler.');
    await need(['login'], 'Cloudflare sign-in did not finish.', true);
  }

  const name = await choose(system, `Name for your Worker [${before.edge?.name ?? 'shoutfetti'}]:`,
    (a) => cleanWorkerName(a.trim() || before.edge?.name || 'shoutfetti'), 'Use letters, numbers and dashes, like shoutfetti.');
  const names = edgeNames(name);

  system.say('\nCustomers will see the Worker\'s address in the sign-up link and in texts.');
  system.say('  1  A free address that ends in .workers.dev (easiest)');
  system.say('  2  Your own address on Cloudflare, like join.yourbusiness.com (looks more established to carriers)');
  const own = await choose(system, 'Type 1 or 2:', (a) => (a.trim() === '1' ? false : a.trim() === '2' ? true : null), 'Type 1 or 2.');
  const hostname = own
    ? await choose(system, 'Your address:', (a) => cleanHostname(a.trim()), 'Enter an address on your own domain, like join.yourbusiness.com.')
    : null;

  let databaseId = findDatabase(await need(['d1', 'list', '--json'], 'Could not list your Cloudflare databases.'), names.database);
  if (!databaseId) {
    await need(['d1', 'create', names.database], 'Could not create the Worker\'s database.');
    databaseId = findDatabase(await need(['d1', 'list', '--json'], 'Could not list your Cloudflare databases.'), names.database);
  }
  if (!databaseId) throw new SetupStopped('Cloudflare did not list the new database. Run "npm run setup" again.');
  const listNamespaces = () => need(['kv', 'namespace', 'list'], 'Could not list your Cloudflare storage.');
  let filesId = findNamespace(await listNamespaces(), names.files);
  if (!filesId) {
    await need(['kv', 'namespace', 'create', names.files], 'Could not create the Worker\'s picture storage.');
    filesId = findNamespace(await listNamespaces(), names.files);
  }
  if (!filesId) throw new SetupStopped('Cloudflare did not list the new storage. Run "npm run setup" again.');

  const folder = join(system.dataDir, EDGE_FOLDER);
  const configFile = join(folder, 'wrangler.jsonc');
  system.write(configFile, edgeWranglerConfig(names, join(system.root, 'edge', 'worker.ts'), databaseId, filesId, hostname));

  system.say('\nSending the Worker to Cloudflare. If it asks you to pick a workers.dev name, type one you like.');
  const report = join(folder, 'deploy-report.ndjson');
  system.remove(report);
  await need(['deploy', '--config', configFile], 'Cloudflare would not take the Worker.', true, { WRANGLER_OUTPUT_FILE_PATH: report });
  let address = deployedAddress(system.read(report) ?? '', hostname);
  system.remove(report);
  if (!address) {
    system.say('\nThe deploy worked, but its address could not be read from what Cloudflare printed.');
    address = await choose(system, 'Paste the address it showed, like https://shoutfetti.yourname.workers.dev :', (a) => cleanWorkerAddress(a), 'Paste the https address.');
  }

  // The key that lets this computer, and only this computer, read the Worker's mailbox.
  const keyFile = join(system.dataDir, 'edge.key');
  const key = (system.read(keyFile) ?? '').trim() || system.newKey();
  const secrets = join(folder, 'secrets.json');
  system.write(secrets, JSON.stringify({ EDGE_KEY: key }));
  try {
    await need(['secret', 'bulk', secrets, '--config', configFile], 'Could not give the Worker its key.');
  } finally {
    system.remove(secrets);
  }
  system.write(keyFile, `${key}\n`);
  system.say(`\nThe Worker is at ${address}`);
  return { url: address, name };
}

async function startAgent(system: System, label: string, content: string): Promise<void> {
  const target = join(system.home, 'Library/LaunchAgents', `${label}.plist`);
  system.write(target, content);
  const domain = `gui/${system.userId}`;
  // Fails when it was not running, which is fine.
  await system.run('launchctl', ['bootout', `${domain}/${label}`]);
  await requireOk(system, 'launchctl', ['bootstrap', domain, target], `macOS would not start ${label}.`);
}

export interface Outcome extends Choices {
  /** The server runs by itself in the background. Otherwise the caller starts it. */
  background: boolean;
  /** For a tunnel that is not installed as a background service. */
  tunnelCommand: string | null;
}

export async function runSetup(system: System): Promise<Outcome> {
  system.say('Welcome to Shoutfetti. This sets it up on this computer.');
  system.say('Nothing is texted, emailed or posted during setup. Press Control-C to stop at any time.');
  if (Number(system.nodeVersion.replace(/^v/, '').split('.')[0]) < 24) {
    throw new SetupStopped(`Shoutfetti needs Node.js 24 or newer. This is ${system.nodeVersion}. Get it from https://nodejs.org`);
  }
  const before = saved(system);
  const port = before.port ?? DEFAULT_PORT;

  step(system, '1 of 4: How will you use it?');
  system.say(`  1  Try it on this computer only. Only you can open it.
  2  Use it for real, with the public pages on Cloudflare Workers (recommended).
     Customers reach sign-up pages, unsubscribe links and text replies even when this computer is
     off, with nothing for you to host. Free Cloudflare account needed.
  3  Use it for real, with your own web address such as desk.yourbusiness.com, served from this
     computer through a Cloudflare Tunnel. You need a domain name that uses Cloudflare.`);
  const previous = before.origin && !before.origin.startsWith('http://localhost') ? before.origin : '';
  if (previous) system.say(`Last time you chose ${previous}`);
  if (before.edge?.url) system.say(`Last time you chose Cloudflare Workers, at ${before.edge.url}`);
  const mode = await choose(system, 'Type 1, 2 or 3:', (a) => ({ 1: 'local', 2: 'worker', 3: 'tunnel' } as Record<string, string>)[a.trim()] ?? null, 'Type 1, 2 or 3.');
  const real = mode === 'tunnel';

  let origin = `http://localhost:${port}`;
  let tunnel: Awaited<ReturnType<typeof setUpTunnel>> | null = null;
  let edge: string | null = null;
  let worker: { url: string; name: string } | null = null;
  if (mode === 'worker') {
    if (before.origin && before.origin !== origin && system.setupCode() === null) {
      system.say(`\nYour passkeys were made for ${before.origin}. At ${origin} you will need a recovery code:`);
      system.say('choose "Lost your passkey?" there. To get a new code: npm run cli -- admin recovery-code');
      if (!await yes(system, 'Change the address?', false)) throw new SetupStopped('Nothing was changed.');
    }
    step(system, '2 of 4: Your public pages on Cloudflare');
    worker = await setUpWorker(system, before);
    edge = worker.url;
  } else if (real) {
    system.say('\nSign-ins (passkeys) belong to the address, so pick one you will keep.');
    const hostname = await choose(system, previous ? `Your address [${new URL(previous).host}]:` : 'Your address:',
      (a) => cleanHostname(a.trim() || (previous ? new URL(previous).host : '')),
      'Enter an address on your own domain, like desk.yourbusiness.com.');
    origin = `https://${hostname}`;
    if (before.origin && before.origin !== origin && system.setupCode() === null) {
      system.say(`\nYour passkeys were made for ${before.origin}. At ${origin} you will need a recovery code:`);
      system.say('choose "Lost your passkey?" there. To get a new code: npm run cli -- admin recovery-code');
      if (!await yes(system, 'Change the address?', false)) throw new SetupStopped('Nothing was changed.');
    }
    step(system, '2 of 4: Your web address');
    tunnel = await setUpTunnel(system, hostname, port);
  } else {
    step(system, '2 of 4: Your web address');
    system.say(`Using ${origin}. You can run "npm run setup" again later to add a web address.`);
  }
  system.write(join(system.dataDir, 'config.json'), `${JSON.stringify({ origin, port, ...(worker ? { edge: { url: worker.url, name: worker.name } } : {}) }, null, 2)}\n`);

  step(system, '3 of 4: Building the app');
  await requireOk(system, 'npm', ['run', 'build'], 'The app did not build. Run "npm install", then "npm run setup" again.');
  system.say('Built.');

  step(system, '4 of 4: Starting');
  let background = false;
  if (system.platform === 'darwin') {
    const reason = await system.cannotRunInBackground();
    if (reason) system.say(reason);
    else background = await yes(system, 'Run Shoutfetti in the background, starting whenever you sign in to this Mac?');
  }
  if (background) {
    await system.installServer(port);
    if (tunnel) {
      const logs = join(system.home, 'Library/Logs/Shoutfetti');
      await startAgent(system, TUNNEL_LABEL, launchAgent(TUNNEL_LABEL,
        [tunnel.program, 'tunnel', '--config', tunnel.config, 'run'], system.home, join(logs, 'tunnel.log')));
    }
  }
  return {
    origin, port, tunnel: tunnel?.tunnel ?? null, edge, background,
    tunnelCommand: tunnel && !background ? `${tunnel.program} tunnel --config ${tunnel.config} run` : null,
  };
}

/** Once the server answers: check the public address, then open the first sign-in. */
export async function finishSetup(system: System, outcome: Outcome): Promise<void> {
  if (!await system.reachable(`http://localhost:${outcome.port}/healthz`, 30)) {
    throw new SetupStopped(outcome.background
      ? `Shoutfetti did not start. Look at ${logFile(system.home, serverLabel(system.dataDir, system.home))}`
      : 'Shoutfetti did not start. The messages above should say why.');
  }
  let address = outcome.origin;
  if (outcome.edge) {
    system.say(`\nChecking ${outcome.edge} from the internet. A new Worker can take a minute.`);
    if (await system.reachable(`${outcome.edge}/healthz`, 90)) system.say('Your Worker answers.');
    else system.say(`${outcome.edge} does not answer yet. Give it a few minutes; Shoutfetti keeps trying in the background.`);
  }
  if (outcome.tunnel) {
    system.say(`\nChecking ${outcome.origin} from the internet. A new address can take a few minutes.`);
    if (await system.reachable(`${outcome.origin}/healthz`, outcome.background ? 90 : 20)) system.say('Your web address works.');
    else {
      system.say(`${outcome.origin} does not answer yet. ${outcome.tunnelCommand
        ? `Start the tunnel in another window and keep it open:\n\n  ${outcome.tunnelCommand}\n`
        : 'Give it a few minutes. The tunnel log is in ~/Library/Logs/Shoutfetti/tunnel.log'}`);
    }
  }
  const code = system.setupCode();
  // The code travels after "#", which browsers never send to a server.
  if (code) address += `/#setup=${code}`;
  system.openBrowser(address);
  system.say(code
    ? `\nYour browser is opening to create your sign-in. If it does not, go to ${outcome.origin} and enter:\n\n  ${code}\n\nShoutfetti will then walk you through connecting your accounts.`
    : `\nYour browser is opening ${outcome.origin}. Sign in with your passkey.`);
  if (outcome.edge) {
    system.say(`\nYour public pages are on your Cloudflare Worker:\n\n  Sign-up page  ${outcome.edge}/join\n  Terms         ${outcome.edge}/terms\n  Privacy       ${outcome.edge}/privacy\n`);
    system.say('They appear once the first-time setup in your browser has saved your business details.');
    system.say(`You run Shoutfetti itself at ${outcome.origin}, on this computer. Only you can open that.`);
  }
  if (outcome.tunnel || outcome.edge) system.say('\nKeep a copy of your backup key somewhere safe: npm run cli -- admin key-path');
}

export interface Migration {
  edge: string;
  port: number;
  restarted: boolean;
}

/**
 * "npm run edge": moves an installation that already exists onto a Cloudflare Worker. Its data,
 * sign-in address and passkeys are not touched. Only the address customers use changes.
 */
export async function runMigrate(system: System): Promise<Migration> {
  if (Number(system.nodeVersion.replace(/^v/, '').split('.')[0]) < 24) {
    throw new SetupStopped(`Shoutfetti needs Node.js 24 or newer. This is ${system.nodeVersion}. Get it from https://nodejs.org`);
  }
  const before = saved(system);
  if (before.origin === undefined && before.port === undefined && !system.exists(join(system.dataDir, 'shoutfetti.db'))) {
    throw new SetupStopped(`No Shoutfetti data was found in ${system.dataDir}. If this is a new install, run "npm run setup". If your data is elsewhere, run this again with SHOUTFETTI_DATA set to that folder.`);
  }
  const port = before.port ?? DEFAULT_PORT;
  const origin = before.origin ?? `http://localhost:${port}`;
  system.say(`Moving the installation in ${system.dataDir} to a Cloudflare Worker.`);
  system.say(`You will keep opening Shoutfetti at ${origin}. Your data, contacts and passkeys are not changed.`);
  system.say('Only what customers and Twilio use changes: the sign-up page, terms, privacy and picture addresses.');
  if (before.origin && !before.origin.startsWith('http://localhost')) {
    system.say(`Links already sent from ${before.origin} keep working only while that address stays up.`);
  }
  step(system, '1 of 2: Your public pages on Cloudflare');
  const worker = await setUpWorker(system, before);
  system.write(join(system.dataDir, 'config.json'), `${JSON.stringify({ ...before, origin, port, edge: { url: worker.url, name: worker.name } }, null, 2)}\n`);

  step(system, '2 of 2: Restarting');
  let restarted = false;
  if (system.platform === 'darwin' && !await system.cannotRunInBackground() && await yes(system, 'Restart the Shoutfetti background service so it uses the Worker?')) {
    await system.installServer(port);
    restarted = true;
  }
  system.say(`\nPublic pages:\n\n  Sign-up page  ${worker.url}/join\n  Terms         ${worker.url}/terms\n  Privacy       ${worker.url}/privacy\n`);
  if (!restarted) system.say('Restart Shoutfetti (npm start, or stop and run npm run serve) so it takes over. The pages appear a minute after it starts.');
  system.say('Two things only you can do:');
  system.say('  1. In Shoutfetti, Inbox > Texting setup > Incoming texts: press "Connect incoming texts" again, so Twilio delivers to the Worker.');
  system.say('  2. If you registered with Twilio already, check that the registration lists the new addresses.');
  if (!await system.reachable(`${worker.url}/healthz`, 60)) system.say(`\n${worker.url} does not answer yet. Give it a few minutes.`);
  return { edge: worker.url, port, restarted };
}
