// "npm start", "npm run stop" and "npm run status": Shoutfetti in the background. It starts when
// you sign in and restarts if it stops, and no Terminal window has to stay open.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newSetupCode } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { realHost, steadyNode } from '../src/setup/host.ts';
import { cannotInstall, InstallProblem, installService, removeService } from '../src/setup/install.ts';
import { logFile, serverLabel, TUNNEL_LABEL } from '../src/setup/service.ts';

const root = resolve(import.meta.dirname, '..');
const command = process.argv[2] ?? 'start';
const config = loadConfig();
const host = realHost();
const label = serverLabel(config.dataDir, host.home);
const prefix = process.env.SHOUTFETTI_DATA ? `SHOUTFETTI_DATA="${config.dataDir}" ` : '';

/** Remembers the address and port, so they need not be typed again. */
function remember(): void {
  const file = join(config.dataDir, 'config.json');
  let before = {};
  try {
    before = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ ...before, origin: config.origin, port: config.port }, null, 2)}\n`, { mode: 0o600 });
}

async function start(): Promise<void> {
  if (config.simulated || config.socialSimulated) {
    throw new InstallProblem('A practice setup with pretend services runs in this window: npm run serve');
  }
  const reason = await cannotInstall(host);
  if (reason) throw new InstallProblem(`${reason}\nTo run it in this window instead: npm run serve`);
  console.log('Building Shoutfetti…');
  const built = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) throw new InstallProblem(`The app did not build. Run "npm install", then try again.\n${built.stdout}${built.stderr}`);
  console.log('Starting it in the background…');
  remember();
  const env: Record<string, string> = { SHOUTFETTI_DATA: config.dataDir };
  if (process.env.SHOUTFETTI_BACKUPS) env.SHOUTFETTI_BACKUPS = config.backupDir;
  if (process.env.SHOUTFETTI_HOST) env.SHOUTFETTI_HOST = config.host;
  await installService(host, { root, dataDir: config.dataDir, port: config.port, node: steadyNode(), env });
  const db = openDb(config.dataDir);
  const code = newSetupCode(db);
  db.close();
  console.log(`
Shoutfetti is running at ${config.origin}
It starts when you sign in and restarts if it stops. You can close this window.

  After an update:  ${prefix}npm start
  Check on it:      ${prefix}npm run status
  Turn it off:      ${prefix}npm run stop`);
  if (host.platform === 'linux') console.log('\nTo keep it running while you are signed out: loginctl enable-linger');
  if (code) console.log(`\nFirst-time setup code: ${code}`);
  if (!process.argv.includes('--no-open') && process.stdout.isTTY) {
    const opener = host.platform === 'darwin' ? 'open' : 'xdg-open';
    // The code travels after "#", which browsers never send to a server.
    spawn(opener, [code ? `${config.origin}/#setup=${code}` : config.origin], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
}

try {
  if (command === 'start') await start();
  else if (command === 'stop') {
    const was = await removeService(host, label);
    // Also the tunnel that "npm run setup" may have added. The tunnel itself stays in Cloudflare.
    if (label === serverLabel(join(host.home, '.shoutfetti'), host.home)) await removeService(host, TUNNEL_LABEL);
    console.log(`${was ? 'Stopped. ' : 'It was not running. '}Shoutfetti will not start by itself now. Your data was not touched.`);
  } else if (command === 'status') {
    const up = await host.healthy(config.port, 1);
    console.log(up ? `Running at ${config.origin}` : `Not answering at ${config.origin}. Start it with: ${prefix}npm start`);
    if (host.platform === 'darwin') console.log(`Log: ${logFile(host.home, label)}`);
    process.exitCode = up ? 0 : 1;
  } else throw new InstallProblem('Use: start, stop or status.');
} catch (error) {
  if (!(error instanceof InstallProblem)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
