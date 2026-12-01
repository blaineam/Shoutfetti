// The real computer behind "npm run setup". The conversation is in src/setup/wizard.ts.
import { spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { finishSetup, runSetup, SetupStopped, type System } from '../src/setup/wizard.ts';
import { realHost, steadyNode } from '../src/setup/host.ts';
import { cannotInstall, InstallProblem, installService } from '../src/setup/install.ts';
import { newSetupCode } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { isInUse } from '../src/server/lock.ts';

const root = resolve(import.meta.dirname, '..');
const { dataDir } = loadConfig();
const prompts = createInterface({ input: process.stdin, output: process.stdout });
const userId = process.getuid?.() ?? 0;

function find(command: string): string | null {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const path = join(folder, command);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

const system: System = {
  platform: process.platform,
  nodeVersion: process.version,
  nodePath: process.execPath,
  home: homedir(),
  root,
  dataDir,
  userId,
  say: (text) => console.log(text),
  ask: (question) => prompts.question(question),
  run: (command, args, show = false) => new Promise((done) => {
    // Arguments are passed as a list, never through a shell.
    const child = spawn(command, args, { cwd: root, stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout?.on('data', (chunk) => (output += chunk));
    child.stderr?.on('data', (chunk) => (errors += chunk));
    child.on('error', (error) => done({ ok: false, output: error.message }));
    child.on('close', (code) => done({ ok: code === 0, output: code === 0 ? output : `${output}${errors}` }));
  }),
  find,
  exists: existsSync,
  read: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
  write: (path, content) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
    chmodSync(path, 0o600);
  },
  reachable: async (url, seconds) => {
    const until = Date.now() + seconds * 1000;
    do {
      try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (response.ok && (await response.text()) === 'ok') return true;
      } catch {
        // Not up yet.
      }
      await new Promise((done) => setTimeout(done, 1500));
    } while (Date.now() < until);
    return false;
  },
  setupCode: () => {
    const db = openDb(dataDir);
    try {
      return newSetupCode(db);
    } finally {
      db.close();
    }
  },
  cannotRunInBackground: () => cannotInstall(realHost()),
  installServer: async (port) => {
    await installService(realHost(), { root, dataDir, port, node: steadyNode(), env: { SHOUTFETTI_DATA: dataDir } })
      .catch((error: Error) => {
        throw error instanceof InstallProblem ? new SetupStopped(error.message) : error;
      });
  },
  openBrowser: (url) => {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    if (find(opener)) spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  },
};

try {
  const outcome = await runSetup(system);
  prompts.close();
  if (outcome.background) {
    await finishSetup(system, outcome);
  } else if (isInUse(dataDir)) {
    console.log('\nShoutfetti is already running. Stop it and start it again to use these settings.');
  } else {
    console.log('\nStarting Shoutfetti in this window. Keep it open; press Control-C to stop.');
    const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], {
      // The server's own first-time code is hidden: setup shows one that matches the browser.
      cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.kill(signal));
    server.on('exit', (code) => process.exit(code ?? 0));
    await finishSetup(system, outcome);
    console.log('\nShoutfetti is running. Press Control-C to stop it.');
  }
} catch (error) {
  prompts.close();
  if (!(error instanceof SetupStopped)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
