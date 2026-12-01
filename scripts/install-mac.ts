// Sets Shoutfetti up to start by itself on a Mac and restart if it stops.
// Without --install it only shows what it would do.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/server/config.ts';

const LABEL = 'com.shoutfetti.server';
const root = resolve(import.meta.dirname, '..');

const xml = (value: string) => value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

export function plist(env: Record<string, string>, node: string, folder: string, logs: string): string {
  const string = (value: string) => `<string>${xml(value)}</string>`;
  // caffeinate keeps the Mac from sleeping while Shoutfetti runs (on mains power, lid open).
  const command = ['/usr/bin/caffeinate', '-is', node, '--disable-warning=ExperimentalWarning', join(folder, 'src/server/index.ts')];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(LABEL)}
  <key>ProgramArguments</key><array>${command.map(string).join('')}</array>
  <key>WorkingDirectory</key>${string(folder)}
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key>${string(v)}`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${string(join(logs, 'server.log'))}
  <key>StandardErrorPath</key>${string(join(logs, 'server.log'))}
</dict></plist>
`;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { origin: { type: 'string' }, install: { type: 'boolean' }, uninstall: { type: 'boolean' } },
  });
  const agents = join(homedir(), 'Library/LaunchAgents');
  const target = join(agents, `${LABEL}.plist`);
  const logs = join(homedir(), 'Library/Logs/Shoutfetti');
  const domain = `gui/${process.getuid!()}`;
  const stop = () => {
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
    } catch {
      // It was not running.
    }
  };

  if (values.uninstall) {
    stop();
    rmSync(target, { force: true });
    console.log('Shoutfetti will no longer start by itself. Your data was not touched.');
  } else {
    if (!values.origin) throw new Error('Say your public address: --origin https://desk.example.com');
    const env: Record<string, string> = { SHOUTFETTI_ORIGIN: loadConfig({ SHOUTFETTI_ORIGIN: values.origin }).origin };
    for (const key of ['SHOUTFETTI_DATA', 'SHOUTFETTI_BACKUPS', 'SHOUTFETTI_PORT']) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    const content = plist(env, process.execPath, root, logs);
    if (!values.install) {
      console.log(content);
      console.log(`Preview only. With --install this is saved to ${target} and started.`);
    } else {
      if (process.platform !== 'darwin') throw new Error('This installer is for macOS. On Linux, see docs/INSTALL.md.');
      if (!existsSync(join(root, 'web/dist/index.html'))) throw new Error('Run "npm run build" first.');
      if (/\/(Documents|Desktop|Downloads|Library\/Mobile Documents)\//.test(`${root}/`)) {
        throw new Error('Move the Shoutfetti folder out of Documents, Desktop, Downloads or iCloud first (for example to ~/shoutfetti). macOS may block background programs there.');
      }
      mkdirSync(agents, { recursive: true });
      mkdirSync(logs, { recursive: true, mode: 0o700 });
      stop();
      writeFileSync(target, content, { mode: 0o600 });
      execFileSync('launchctl', ['bootstrap', domain, target], { stdio: 'inherit' });
      console.log(`Installed and started. Log (it holds the first-time setup code): ${join(logs, 'server.log')}`);
    }
  }
}
