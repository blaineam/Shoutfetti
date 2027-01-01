// Writes the notices for everything Shoutfetti ships that someone else wrote: the production packages of the npm lockfile (the web
// app is built from them too) and, for the desktop app, the Rust crates. It runs where something is built (Docker image, desktop app)
// so the file always matches what is inside, and in CI so a dependency with a missing or unsuitable license fails the check.
//
//   node scripts/third-party-notices.ts <out file> [path/to/Cargo.toml]
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Licenses that can be shipped inside an AGPL-3.0-or-later program. */
const ALLOWED = new Set([
  '0BSD', 'AGPL-3.0-or-later', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'CC0-1.0', 'CDLA-Permissive-2.0', 'EUPL-1.2', 'ISC',
  'LGPL-2.1-or-later', 'LGPL-3.0-or-later', 'MIT', 'MIT-0', 'MPL-2.0', 'OFL-1.1', 'Unicode-3.0', 'Unlicense', 'Zlib',
]);

/** An SPDX expression is suitable if, for at least one of its choices, every part is. */
export function suitable(expression: string): boolean {
  const tokens = expression.replace(/\s*\/\s*/g, ' OR ').replace(/ WITH [\w.-]+/g, '').match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const either = (): boolean => {
    let ok = both();
    while (tokens[at] === 'OR') { at++; ok = both() || ok; }
    return ok;
  };
  const both = (): boolean => {
    let ok = one();
    while (tokens[at] === 'AND') { at++; ok = one() && ok; }
    return ok;
  };
  const one = (): boolean => {
    const token = tokens[at++] ?? '';
    if (token !== '(') return ALLOWED.has(token);
    const ok = either();
    at++;
    return ok;
  };
  return either() && at === tokens.length;
}

export interface Notice { name: string; version: string; license: string; text: string }

const licenseFiles = (dir: string): string => readdirSync(dir)
  .filter((f) => /^(licen[cs]e|copying|notice|copyright|third.?party)/i.test(f) && statSync(join(dir, f)).isFile())
  .sort()
  .map((f) => readFileSync(join(dir, f), 'utf8').trim())
  .join('\n\n');

function npmNotices(root: string): Notice[] {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version: string; license?: string; dev?: boolean; optional?: boolean }>;
  };
  const out: Notice[] = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue;
    const dir = join(root, path);
    const installed = existsSync(join(dir, 'package.json'));
    // A package built for another system is not installed here, and so is not in what is being built.
    if (!installed && entry.optional) continue;
    if (!installed) throw new Error(`${path} is in the lockfile but not installed. Run npm ci first.`);
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    // The libvips packages carry no license file: their README lists every library inside and its license.
    const text = name.startsWith('@img/sharp-libvips-')
      ? `${readFileSync(join(dir, 'README.md'), 'utf8').trim()}\n\nLGPL: https://www.gnu.org/licenses/lgpl-3.0.html and https://www.gnu.org/licenses/gpl-3.0.html\nSource and build scripts: https://github.com/lovell/sharp-libvips`
      : licenseFiles(dir);
    out.push({ name, version: entry.version, license: entry.license ?? '', text });
  }
  return out;
}

function crateNotices(manifest: string): Notice[] {
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--manifest-path', manifest], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) as {
    workspace_members: string[];
    packages: Array<{ id: string; name: string; version: string; license: string | null; manifest_path: string }>;
  };
  return meta.packages.filter((p) => !meta.workspace_members.includes(p.id))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? '', text: licenseFiles(dirname(p.manifest_path)) }));
}

export function writeNotices(root: string, out: string, o: { cargo?: string; extra?: Notice[] } = {}): void {
  const all = [...npmNotices(root), ...(o.cargo ? crateNotices(o.cargo) : []), ...(o.extra ?? [])];
  const bad = all.filter((n) => !suitable(n.license));
  if (bad.length) throw new Error(`No suitable license: ${bad.map((n) => `${n.name} ${n.version} (${n.license || 'none'})`).join(', ')}`);
  all.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'));
  const parts = all.map((n) => `${'='.repeat(78)}\n${n.name} ${n.version}\nLicense: ${n.license}\n\n${n.text || `The package carries no license file of its own. Its text: https://spdx.org/licenses/`}\n`);
  writeFileSync(out, `Shoutfetti is AGPL-3.0-or-later (see LICENSE). It includes the following software by others.\n\n${parts.join('\n')}`);
  console.log(`Notices for ${all.length} packages written to ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [out, cargo] = process.argv.slice(2);
  if (!out) throw new Error('Say where to write the notices.');
  writeNotices(resolve(import.meta.dirname, '..'), resolve(out), { cargo: cargo && resolve(cargo) });
}
