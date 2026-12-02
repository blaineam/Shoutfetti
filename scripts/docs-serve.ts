// "npm run docs:serve": builds the documentation site and shows it at http://localhost:8788.
// Only this computer can open it. Press Control-C to stop.
//
//   node scripts/docs-serve.ts [--port 8788]
import { spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const site = join(root, 'dist-docs');
const portArg = process.argv.includes('--port') ? Number(process.argv[process.argv.indexOf('--port') + 1]) : 8788;
const port = Number.isInteger(portArg) && portArg > 0 && portArg < 65536 ? portArg : 8788;

const build = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(root, 'scripts', 'docs.ts')], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json',
};

createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    let file = normalize(join(site, path));
    if (file !== site && !file.startsWith(site + sep)) { response.writeHead(403).end('No'); return; }
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' }).end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`Documentation at http://localhost:${port}/ (Control-C to stop)`));
