// The real computer behind the background service. The steps are in install.ts.
import { execFile } from 'node:child_process';
import { accessSync, chmodSync, constants, cpSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { isInUse } from '../server/lock.ts';
import type { Host } from './install.ts';

/** What the app reads while running. */
export const APP_PARTS = ['package.json', 'node_modules', 'src', 'web/dist', 'i18n', 'bin'];

export function copyApp(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const part of APP_PARTS) cpSync(join(from, part), join(to, part), { recursive: true, verbatimSymlinks: true });
}

export async function answersOk(url: string, seconds: number): Promise<boolean> {
  const until = Date.now() + seconds * 1000;
  do {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.ok && (await response.text()) === 'ok') return true;
    } catch {
      // Not up yet.
    }
    await new Promise((done) => setTimeout(done, 1000));
  } while (Date.now() < until);
  return false;
}

/** The "node" people run, which stays put when Node is updated, if it is the one running now. */
export function steadyNode(): string {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const path = join(folder, 'node');
    try {
      accessSync(path, constants.X_OK);
      if (!folder.includes('node_modules') && realpathSync(path) === realpathSync(process.execPath)) return path;
    } catch {
      // Not in this folder.
    }
  }
  return process.execPath;
}

export const realHost = (): Host => ({
  platform: process.platform,
  home: homedir(),
  accountHome: userInfo().homedir,
  userId: process.getuid?.() ?? 0,
  // Arguments are passed as a list, never through a shell.
  run: (command, args) => new Promise((done) => {
    execFile(command, args, (error, stdout, stderr) => done({ ok: !error, output: `${stdout}${stderr}` }));
  }),
  write: (path, content) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
    chmodSync(path, 0o600);
  },
  remove: (path) => rmSync(path, { recursive: true, force: true }),
  copyApp,
  replace: (from, to) => {
    rmSync(to, { recursive: true, force: true });
    renameSync(from, to);
  },
  dataInUse: isInUse,
  portBusy: (port) => new Promise((done) => {
    const socket = connect({ port, host: 'localhost' });
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => done(false));
  }),
  healthy: (port, seconds) => answersOk(`http://localhost:${port}/healthz`, seconds),
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
});
