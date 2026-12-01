// "npm run setup": takes a computer from a fresh copy to a running Shoutfetti with a browser
// open at the first sign-in. Everything outside this file goes through `System`, so the whole
// conversation can be tested without touching a real computer.
import { join } from 'node:path';
import { isProtectedFolder, launchAgent, SERVER_LABEL, serverAgent, TUNNEL_LABEL } from './service.ts';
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
  run(command: string, args: string[], show?: boolean): Promise<Ran>;
  /** The full path of a program, or null if it is not installed. */
  find(command: string): string | null;
  exists(path: string): boolean;
  read(path: string): string | null;
  /** Writes a file only its owner can read, creating folders as needed. */
  write(path: string, content: string): void;
  /** Waits for an address to answer "ok". */
  reachable(url: string, seconds: number): Promise<boolean>;
  /** Whether a passkey already exists, and if not, a fresh setup code. */
  setupCode(): string | null;
  /** Whether something other than the background service holds the data right now. */
  alreadyRunning(): boolean;
  openBrowser(url: string): void;
  userId: number;
}

export class SetupStopped extends Error {}

export interface Choices {
  origin: string;
  port: number;
  tunnel: Tunnel | null;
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

export function saved(system: System): { origin?: string; port?: number } {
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
  2  Use it for real, with your own web address such as desk.yourbusiness.com.
     Customers need this for sign-up pages, unsubscribe links and text replies.
     You need a domain name that uses Cloudflare (their free plan works).`);
  const previous = before.origin && !before.origin.startsWith('http://localhost') ? before.origin : '';
  if (previous) system.say(`Last time you chose ${previous}`);
  const real = await choose(system, 'Type 1 or 2:', (a) => (a.trim() === '1' ? false : a.trim() === '2' ? true : null), 'Type 1 or 2.');

  let origin = `http://localhost:${port}`;
  let tunnel: Awaited<ReturnType<typeof setUpTunnel>> | null = null;
  if (real) {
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
  system.write(join(system.dataDir, 'config.json'), `${JSON.stringify({ origin, port }, null, 2)}\n`);

  step(system, '3 of 4: Building the app');
  await requireOk(system, 'npm', ['run', 'build'], 'The app did not build. Run "npm install", then "npm run setup" again.');
  system.say('Built.');

  step(system, '4 of 4: Starting');
  let background = false;
  if (system.platform === 'darwin') {
    if (isProtectedFolder(system.root)) {
      system.say(`To start by itself, Shoutfetti must live outside Documents, Desktop, Downloads and iCloud.
It is in: ${system.root}
To do that later, copy the folder somewhere like ~/shoutfetti and run "npm install" and "npm run setup" there.`);
    } else {
      background = await yes(system, 'Start Shoutfetti by itself whenever you sign in to this Mac?', real);
    }
  }
  if (background) {
    if (system.alreadyRunning()) {
      throw new SetupStopped('Shoutfetti is running in another window. Stop it there (Control-C), then run "npm run setup" again.');
    }
    const logs = join(system.home, 'Library/Logs/Shoutfetti');
    system.write(join(logs, '.keep'), '');
    const env: Record<string, string> = { SHOUTFETTI_DATA: system.dataDir };
    await startAgent(system, SERVER_LABEL, serverAgent(env, system.nodePath, system.root, logs));
    if (tunnel) {
      await startAgent(system, TUNNEL_LABEL, launchAgent(TUNNEL_LABEL,
        [tunnel.program, 'tunnel', '--config', tunnel.config, 'run'], system.home, join(logs, 'tunnel.log')));
    }
  }
  return {
    origin, port, tunnel: tunnel?.tunnel ?? null, background,
    tunnelCommand: tunnel && !background ? `${tunnel.program} tunnel --config ${tunnel.config} run` : null,
  };
}

/** Once the server answers: check the public address, then open the first sign-in. */
export async function finishSetup(system: System, outcome: Outcome): Promise<void> {
  if (!await system.reachable(`http://localhost:${outcome.port}/healthz`, 30)) {
    throw new SetupStopped(outcome.background
      ? `Shoutfetti did not start. Look at ${join(system.home, 'Library/Logs/Shoutfetti/server.log')}`
      : 'Shoutfetti did not start. The messages above should say why.');
  }
  let address = outcome.origin;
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
  if (outcome.tunnel) system.say('\nKeep a copy of your backup key somewhere safe: npm run cli -- admin key-path');
}
