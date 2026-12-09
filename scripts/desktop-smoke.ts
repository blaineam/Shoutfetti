// Runs the staged desktop server exactly as the shell does (bundled Node, its own data folder, a secret) and checks the doors:
// shut without the secret, open with it, the web app is served, it stops cleanly when asked, and the data survives a restart.
// Run after "npm run desktop:stage". Works on macOS and Windows, so CI runs it on both.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const desktop = resolve(import.meta.dirname, '..', 'desktop');
const exe = readdirSync(join(desktop, 'src-tauri', 'binaries')).find((f) => /^shoutfetti-node-.*(?<!version)$/.test(f) && !f.endsWith('.version'));
assert.ok(exe, 'Run "npm run desktop:stage" first.');
const node = join(desktop, 'src-tauri', 'binaries', exe);
const app = join(desktop, 'stage', 'app');
const token = 'smoke'.repeat(10);

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); });
});

const data = mkdtempSync(join(tmpdir(), 'sf-desktop-smoke-'));

async function launch(port: number): Promise<{ child: ChildProcess; output: () => string; exited: Promise<number | null> }> {
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], {
    cwd: app, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USERPROFILE: process.env.USERPROFILE ?? '', SystemRoot: process.env.SystemRoot ?? '',
      TEMP: process.env.TEMP ?? '', NODE_ENV: 'production', SHOUTFETTI_DATA: data, SHOUTFETTI_PORT: String(port),
      SHOUTFETTI_ORIGIN: `http://localhost:${port}`, SHOUTFETTI_HOST: '127.0.0.1', SHOUTFETTI_DESKTOP_TOKEN: token,
    },
  });
  let out = '';
  child.stdout!.on('data', (d) => { out += d; });
  child.stderr!.on('data', (d) => { out += d; });
  const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const up = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { 'x-shoutfetti-app': token } }).then((r) => r.ok, () => false);
    if (up) return { child, output: () => out, exited };
  }
  throw new Error(`The server did not start:\n${out}`);
}

// fetch cannot choose its Host header, and the Host is what is being tested.
const ask = (port: number, path: string, headers: Record<string, string> = {}, method = 'GET', host = `localhost:${port}`) =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { ...headers, host } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on('error', fail);
    req.end();
  });

try {
  const port = await freePort();
  const first = await launch(port);
  assert.equal((await ask(port, '/api/auth/status')).status, 403, 'a request without the secret is refused');
  assert.equal((await ask(port, '/', { 'x-shoutfetti-app': token }, 'GET', 'evil.example')).status, 421, 'a rebound host is refused');
  const enter = await ask(port, `/__desktop/enter?t=${token}`);
  assert.equal(enter.status, 302);
  const cookie = String((enter.headers['set-cookie'] as string[])[0]).split(';')[0]!;
  const page = await ask(port, '/', { cookie });
  assert.ok([200, 503].includes(page.status), 'the page answers (a new or locked install shows the passphrase page with 503)');
  assert.match(page.text, /<div id="root">|id="setup"|passphrase|locked/i, `the web app or passphrase page is served: ${page.text.slice(0, 200)}`);
  const status = await ask(port, '/__desktop/status', { cookie });
  assert.equal(status.status, 200);
  assert.match(first.output(), /code: ([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}|\d{8})/, 'the first run prints the code the shell passes on');
  const stop = await ask(port, '/__desktop/stop', { 'x-shoutfetti-app': token }, 'POST');
  assert.equal(stop.status, 200);
  assert.equal(await first.exited, 0, 'it stops cleanly when asked');
  assert.ok(readdirSync(data).length > 0, 'the server keeps its files in the app folder');

  const again = await launch(port);
  assert.equal((await ask(port, '/__desktop/status', { 'x-shoutfetti-app': token })).status, 200, 'it starts again on the same data');
  // Closing its input (what happens if the app is killed) stops it too.
  again.child.stdin!.end();
  assert.equal(await again.exited, 0, 'it stops by itself when the app disappears');
  console.log('Desktop server smoke test passed.');
} finally {
  rmSync(data, { recursive: true, force: true });
}
