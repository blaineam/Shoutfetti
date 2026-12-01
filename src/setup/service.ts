// macOS "launch agent" files, which start a program at sign-in and restart it if it stops.
import { join } from 'node:path';

export const SERVER_LABEL = 'com.shoutfetti.server';
export const TUNNEL_LABEL = 'com.shoutfetti.tunnel';

const xml = (value: string) => value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

export function launchAgent(label: string, command: string[], folder: string, logFile: string, env: Record<string, string> = {}): string {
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
  <key>StandardOutPath</key>${string(logFile)}
  <key>StandardErrorPath</key>${string(logFile)}
</dict></plist>
`;
}

/** caffeinate keeps the Mac from sleeping while Shoutfetti runs (on mains power, lid open). */
export const serverAgent = (env: Record<string, string>, node: string, folder: string, logs: string) =>
  launchAgent(SERVER_LABEL, ['/usr/bin/caffeinate', '-is', node, '--disable-warning=ExperimentalWarning', join(folder, 'src/server/index.ts')],
    folder, join(logs, 'server.log'), env);

/** macOS may stop background programs from reading these places. */
export const isProtectedFolder = (folder: string) => /\/(Documents|Desktop|Downloads|Library\/Mobile Documents)\//.test(`${folder}/`);
