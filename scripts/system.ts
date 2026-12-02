// The real computer behind "npm run setup" and "npm run edge". The conversation is in src/setup/wizard.ts.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { realHost, steadyNode } from '../src/setup/host.ts';
import { cannotInstall, InstallProblem, installService } from '../src/setup/install.ts';
import { newSetupCode } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import { SetupStopped, type System } from '../src/setup/wizard.ts';
import { dataDirFrom } from '../src/server/config.ts';
import type { Interface } from 'node:readline/promises';

export const root = resolve(import.meta.dirname, '..');
export const dataDir = dataDirFrom();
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

export const makeSystem = (prompts: Interface): System => ({
  platform: process.platform,
  nodeVersion: process.version,
  nodePath: process.execPath,
  home: homedir(),
  root,
  dataDir,
  userId,
  say: (text) => console.log(text),
  ask: (question) => prompts.question(question),
  run: (command, args, show = false, env = {}) => new Promise((done) => {
    // Arguments are passed as a list, never through a shell.
    const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: show ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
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
  remove: (path) => rmSync(path, { force: true }),
  newKey: () => randomBytes(32).toString('base64url'),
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
});

