// Keeps the documentation honest: links, pictures, headings, scripts, commands and settings must exist.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const files = [
  ...readdirSync(root).filter((f) => f.endsWith('.md')).map((f) => join(root, f)),
  ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => join(root, 'docs', f)),
];
const read = (file: string) => readFileSync(file, 'utf8');
/** The anchor GitHub makes for a heading. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const anchors = (file: string) => new Set([...read(file).replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6}\s+(.*)$/gm)].map((m) => slug(m[1]!)));

test('every link, picture and heading anchor in the docs exists', () => {
  const broken: string[] = [];
  for (const file of files) {
    const text = read(file);
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/(?:src|srcset)="([^"]+)"/g)].map((m) => m[1]!);
    for (const target of targets) {
      if (/^(https?:|mailto:)/.test(target)) continue;
      const [path, anchor] = target.split('#');
      const to = path ? resolve(dirname(file), path) : file;
      if (!existsSync(to)) broken.push(`${file}: ${target}`);
      else if (anchor && !anchors(to).has(anchor)) broken.push(`${file}: missing heading ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every npm script and command-line command in the docs is real', () => {
  const scripts = Object.keys(JSON.parse(read(join(root, 'package.json'))).scripts);
  const help = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'bin/shoutfetti.js', '--help'], { cwd: root, encoding: 'utf8' }).stdout;
  const known: Record<string, string[]> = {
    login: [], contacts: ['import', 'update', 'tag', 'delete', 'export'], consent: ['opt-out'], template: ['import', 'update', 'tag', 'delete', 'opt-out'],
    campaigns: ['list', 'send', 'practice'], runs: ['list', 'pause', 'resume', 'cancel'], flyers: ['list', 'render'], labels: ['sheets', 'themes', 'return', 'shipping', 'template'],
    social: ['accounts', 'posts', 'upload', 'template', 'drafts', 'schedule', 'cancel', 'releases', 'auto'],
    unlock: [], admin: ['setup-code', 'recovery-code', 'backup', 'key-path', 'verify', 'restore'],
  };
  for (const [group, commands] of Object.entries(known)) {
    for (const word of [group, ...commands]) assert.ok(help.includes(word), `--help does not mention ${word}`);
  }
  const wrong: string[] = [];
  for (const file of files) {
    const text = read(file);
    for (const [, name] of text.matchAll(/npm run ([a-z0-9:-]+)/g)) if (!scripts.includes(name!)) wrong.push(`${file}: npm run ${name}`);
    const code = [...text.matchAll(/```[a-z]*\n([\s\S]*?)```|`([^`\n]+)`/g)].map((m) => m[1] ?? m[2]!).join('\n');
    for (const match of code.matchAll(/(?:^\s*shoutfetti|npm run cli --|bin\/shoutfetti\.js)[ \t]+([a-z-]+)(?:[ \t]+([a-z][a-z-]*))?/gm)) {
      const [, group, command] = match;
      if (group!.startsWith('-')) continue;
      if (!Object.hasOwn(known, group!) || (command && known[group!]!.length && !known[group!]!.includes(command))) {
        wrong.push(`${file}: ${group} ${command ?? ''}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('every setting in the docs is one the app reads, and every one the app reads is documented', () => {
  const source = ['config.ts', 'runtime.ts', 'vault/notice.ts', 'vault/storage.ts', 'managed/mode.ts', 'managed/controlplane/config.ts', 'managed/controlplane/licensing.ts'].map((f) => read(join(root, 'src/server', f))).join('\n');
  const used = new Set([...source.matchAll(/env\.(SHOUTFETTI_[A-Z_]+)/g)].map((m) => m[1]!));
  const install = read(join(root, 'docs/INSTALL.md'));
  for (const name of used) assert.ok(install.includes(`\`${name}\``), `INSTALL.md does not document ${name}`);
  // Read by the command line, the development scripts, a workspace process or the send worker, not by the files above.
  const clientOnly = new Set(['SHOUTFETTI_TOKEN', 'SHOUTFETTI_URL', 'SHOUTFETTI_DEMO_DATA', 'SHOUTFETTI_LOOK', 'SHOUTFETTI_DESKTOP_VERSION', 'SHOUTFETTI_IMPORT_DIR', 'SHOUTFETTI_LEGACY_DATA', 'SHOUTFETTI_CP_URL', 'SHOUTFETTI_CP_LINK', 'SHOUTFETTI_MOVE_PASSPHRASE', 'SHOUTFETTI_WORKSPACE_PASSPHRASE', 'SHOUTFETTI_LAN_BIND', 'SHOUTFETTI_BROKER', 'SHOUTFETTI_SHARED_APPS', 'SHOUTFETTI_SEND_QUEUE', 'SHOUTFETTI_SEND_KEY_FILE']);
  for (const file of files) {
    for (const [name] of read(file).matchAll(/SHOUTFETTI_[A-Z_]+/g)) assert.ok(used.has(name) || clientOnly.has(name), `${file}: ${name}`);
  }
});
