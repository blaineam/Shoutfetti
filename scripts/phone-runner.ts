// "npm run phone-runner": has this Mac run the Shoutfetti shortcut every minute, so texts from a campaign go out from your
// own number without anyone tapping anything. The Mac needs Messages signed in, and your iPhone needs Text Message Forwarding
// turned on for this Mac (Settings, Apps, Messages, Text Message Forwarding), or texts to people without iMessage cannot go.
// The iPhone's own message automations still handle replies, JOIN, YES and STOP.
//
//   npm run phone-runner -- --shortcut "Shoutfetti" [--seconds 60]     show what would be installed
//   npm run phone-runner -- --shortcut "Shoutfetti" --install          install it
//   npm run phone-runner -- --remove
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { RUNNER_LABEL, RUNNER_MIN_SECONDS, runnerAgent } from '../src/setup/service.ts';

const args = process.argv.slice(2);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const home = homedir();
const file = join(home, 'Library/LaunchAgents', `${RUNNER_LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? 501}`;

if (process.platform !== 'darwin') {
  console.error('This is for a Mac. On a Linux or Windows computer, use your phone for sending (see docs/PHONE.md).');
  process.exit(2);
}
if (args.includes('--remove')) {
  spawnSync('launchctl', ['bootout', `${domain}/${RUNNER_LABEL}`], { stdio: 'ignore' });
  rmSync(file, { force: true });
  console.log('Removed. The Mac no longer runs the shortcut by itself.');
  process.exit(0);
}
const shortcut = value('--shortcut') ?? 'Shoutfetti';
const seconds = Number(value('--seconds') ?? 60);
if (!Number.isFinite(seconds) || seconds < RUNNER_MIN_SECONDS) {
  console.error(`Choose at least ${RUNNER_MIN_SECONDS} seconds.`);
  process.exit(2);
}
const plist = runnerAgent(shortcut, seconds, join(home, 'Library/Logs/Shoutfetti/phone-runner.log'));
if (!args.includes('--install')) {
  console.log(`This would make your Mac run the shortcut "${shortcut}" every ${seconds} seconds, and at sign-in:\n\n${plist}\nAdd --install to do it.`);
  process.exit(0);
}
mkdirSync(join(home, 'Library/Logs/Shoutfetti'), { recursive: true });
mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
writeFileSync(file, plist, { mode: 0o644 });
spawnSync('launchctl', ['bootout', `${domain}/${RUNNER_LABEL}`], { stdio: 'ignore' });
const result = spawnSync('launchctl', ['bootstrap', domain, file], { encoding: 'utf8' });
if (result.status !== 0) {
  console.error(`Could not start it: ${result.stderr.trim()}`);
  process.exit(3);
}
console.log(`Installed. The shortcut "${shortcut}" runs every ${seconds} seconds. Log: ~/Library/Logs/Shoutfetti/phone-runner.log\nRemove it with: npm run phone-runner -- --remove`);
