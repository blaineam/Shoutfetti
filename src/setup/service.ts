// The files that have the operating system start Shoutfetti when you sign in and restart it if
// it stops: a "launch agent" on a Mac, a user service on Linux.
import { basename, join } from 'node:path';

export const SERVER_LABEL = 'com.shoutfetti.server';
export const TUNNEL_LABEL = 'com.shoutfetti.tunnel';

/** The usual data folder gets the plain name. Another folder gets its own service beside it. */
export function serverLabel(dataDir: string, home: string): string {
  if (dataDir === join(home, '.shoutfetti')) return SERVER_LABEL;
  const name = basename(dataDir).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return `${SERVER_LABEL}.${name || 'data'}`;
}

/** A Mac may stop background programs reading Documents or iCloud, so it runs a copy kept here. */
export const appFolder = (home: string, label: string) => join(home, 'Library/Application Support/Shoutfetti', label);

export const logFile = (home: string, label: string) =>
  join(home, 'Library/Logs/Shoutfetti', `${label.slice(SERVER_LABEL.length + 1) || 'server'}.log`);

const xml = (value: string) => value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

export function launchAgent(label: string, command: string[], folder: string, log: string, env: Record<string, string> = {}): string {
  const string = (value: string) => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key><array>${command.map(string).join('')}</array>
  <key>WorkingDirectory</key>${string(folder)}
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key>${string(v)}`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${string(log)}
  <key>StandardErrorPath</key>${string(log)}
</dict></plist>
`;
}

export const RUNNER_LABEL = 'com.shoutfetti.phone-runner';
export const RUNNER_MIN_SECONDS = 30;

/** Runs a Shortcuts shortcut on a timer, so texts from a campaign go out without anyone tapping anything. */
export function runnerAgent(shortcut: string, seconds: number, log: string): string {
  if (!shortcut.trim() || /[\u0000-\u001f]/.test(shortcut)) throw new Error('A shortcut name is needed.');
  const every = Math.max(RUNNER_MIN_SECONDS, Math.floor(seconds));
  const string = (value: string) => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(RUNNER_LABEL)}
  <key>ProgramArguments</key><array>${['/usr/bin/shortcuts', 'run', shortcut].map(string).join('')}</array>
  <key>StartInterval</key><integer>${every}</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key>${string('Background')}
  <key>StandardOutPath</key>${string(log)}
  <key>StandardErrorPath</key>${string(log)}
</dict></plist>
`;
}

/** "caffeinate -s" holds off sleep while plugged in. On battery the Mac sleeps as usual. */
export const serverAgent = (label: string, env: Record<string, string>, node: string, folder: string, log: string) =>
  launchAgent(label, ['/usr/bin/caffeinate', '-s', node, '--disable-warning=ExperimentalWarning', join(folder, 'src/server/index.ts')],
    folder, log, env);

const quoted = (value: string) => `"${value.replace(/["\\]/g, '\\$&').replace(/%/g, '%%')}"`;

export const systemdUnit = (env: Record<string, string>, node: string, folder: string) => `[Unit]
Description=Shoutfetti

[Service]
WorkingDirectory=${folder.replace(/%/g, '%%')}
ExecStart=${[node, '--disable-warning=ExperimentalWarning', join(folder, 'src/server/index.ts')].map(quoted).join(' ')}
${Object.entries(env).map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}`).join('\n')}
Restart=always
RestartSec=15
UMask=0077

[Install]
WantedBy=default.target
`;
