// Gets everything the desktop app carries ready, for the computer it is run on (the installers are built on the system they are for):
//   desktop/src-tauri/binaries/shoutfetti-node-<target>   the Node runtime, checked against Node's published checksums
//   desktop/stage/app/                                    the server, the built web app and its production packages
// Why Node and not a single executable: the server runs TypeScript directly on node:sqlite (built into Node 24), and sharp loads a
// native library next to its package. Node's single-executable bundles cannot carry that library, and rewriting the server to a
// bundler's runtime would put the reliable path (the same Node the Docker image uses) at risk. The cost is about 100 MB.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { writeNotices } from './third-party-notices.ts';

const NODE = '24.24.0';
const root = resolve(import.meta.dirname, '..');
const desktop = join(root, 'desktop');
const stage = join(desktop, 'stage');
const bins = join(desktop, 'src-tauri', 'binaries');

const arch = process.env.DESKTOP_ARCH ?? process.arch;
const target = process.platform === 'darwin' && arch === 'arm64' ? { triple: 'aarch64-apple-darwin', node: 'darwin-arm64', ext: 'tar.gz', exe: '' }
  : process.platform === 'win32' && arch === 'x64' ? { triple: 'x86_64-pc-windows-msvc', node: 'win-x64', ext: 'zip', exe: '.exe' }
  : process.platform === 'linux' && arch === 'x64' ? { triple: 'x86_64-unknown-linux-gnu', node: 'linux-x64', ext: 'tar.xz', exe: '' }
  : process.platform === 'linux' && arch === 'arm64' ? { triple: 'aarch64-unknown-linux-gnu', node: 'linux-arm64', ext: 'tar.xz', exe: '' }
  : null;
if (!target) throw new Error(`The desktop app is built for macOS on Apple silicon, Windows x64 and Linux (x64 and arm64), not ${process.platform} ${arch}.`);

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed.`);
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function nodeRuntime(): Promise<void> {
  const out = join(bins, `shoutfetti-node-${target!.triple}${target!.exe}`);
  mkdirSync(bins, { recursive: true });
  if (existsSync(out) && existsSync(`${out}.license`) && existsSync(`${out}.version`) && readFileSync(`${out}.version`, 'utf8') === NODE) return;
  const base = `https://nodejs.org/dist/v${NODE}`;
  const name = `node-v${NODE}-${target!.node}.${target!.ext}`;
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
  const want = sums.split('\n').find((l) => l.endsWith(`  ${name}`))?.split(' ')[0];
  if (!want) throw new Error(`No checksum for ${name}.`);
  const archive = await download(`${base}/${name}`);
  if (createHash('sha256').update(archive).digest('hex') !== want) throw new Error(`${name} does not match Node's published checksum.`);
  const work = join(stage, 'node-download');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const file = join(work, name);
  writeFileSync(file, archive);
  // bsdtar (macOS, and the one Windows ships) reads both kinds.
  run('tar', ['-xf', file, '-C', work], work);
  cpSync(join(work, name.replace(/\.(tar\.gz|tar\.xz|zip)$/, ''), `${target!.exe ? 'node.exe' : 'bin/node'}`), out);
  if (!target!.exe) chmodSync(out, 0o755);
  // Node's own license (and that of everything built into it) goes with the binary, through the notices below.
  cpSync(join(work, name.replace(/\.(tar\.gz|tar\.xz|zip)$/, ''), 'LICENSE'), `${out}.license`);
  writeFileSync(`${out}.version`, NODE);
  rmSync(work, { recursive: true, force: true });
}

async function app(): Promise<void> {
  const dir = join(stage, 'app');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(root, 'web', 'dist', 'index.html'))) run('npm', ['run', 'build'], root);
  for (const part of ['LICENSE', 'src', 'assets', 'i18n', 'package.json', 'package-lock.json']) cpSync(join(root, part), join(dir, part), { recursive: true });
  cpSync(join(root, 'web', 'dist'), join(dir, 'web', 'dist'), { recursive: true });
  // Only what the server needs, built for this system. The server's own source finds the web app at ../../web/dist.
  run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], dir, { ...process.env, npm_config_cache: join(stage, '.npm-cache') });
  // The database package ships a native library for every system. Only this system's is carried: the others are dead weight, and the
  // Linux AppImage tool refuses the musl ones (it cannot find their libc).
  const prebuilds = join(dir, 'node_modules', 'better-sqlite3-multiple-ciphers', 'prebuilds');
  if (existsSync(prebuilds)) {
    const keep = `${process.platform}-${arch}.node`;
    for (const file of readdirSync(prebuilds)) if (file.endsWith('.node') && file !== keep) rmSync(join(prebuilds, file));
    if (!existsSync(join(prebuilds, keep))) throw new Error(`The database package has no library for ${keep}.`);
  }
  // The same for packages built for musl (Alpine) systems, wherever they ended up.
  for (const entry of readdirSync(join(dir, 'node_modules'), { recursive: true, encoding: 'utf8' })) {
    if (/musl/i.test(entry.split(/[\\/]/).pop() ?? '') && existsSync(join(dir, 'node_modules', entry))) rmSync(join(dir, 'node_modules', entry), { recursive: true, force: true });
  }
  writeNotices(dir, join(dir, 'THIRD-PARTY-NOTICES.txt'), {
    cargo: join(desktop, 'src-tauri', 'Cargo.toml'),
    extra: [{ name: 'Node.js', version: NODE, license: 'MIT', text: readFileSync(join(bins, `shoutfetti-node-${target!.triple}${target!.exe}.license`), 'utf8') }],
  });
  // A packaged app is one version at a time; the tests, docs and maps are not carried.
  rmSync(join(dir, 'package-lock.json'), { force: true });
}

await nodeRuntime();
await app();
console.log('Desktop app staged for', target.triple);
