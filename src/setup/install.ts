// Installs, replaces and removes the background service. It reaches the computer only through
// `Host`, so every step can be tested without touching a real one.
import { join } from 'node:path';
import { appFolder, logFile, serverAgent, serverLabel, systemdUnit } from './service.ts';

export interface Host {
  platform: string;
  home: string;
  /** The account's own home folder, whatever HOME says. */
  accountHome: string;
  userId: number;
  run(command: string, args: string[]): Promise<{ ok: boolean; output: string }>;
  write(path: string, content: string): void;
  remove(path: string): void;
  /** Copies what the app needs to run into an empty folder. */
  copyApp(from: string, to: string): void;
  /** Puts one folder in another's place. */
  replace(from: string, to: string): void;
  dataInUse(dataDir: string): boolean;
  portBusy(port: number): Promise<boolean>;
  healthy(port: number, seconds: number): Promise<boolean>;
  wait(ms: number): Promise<void>;
}

export class InstallProblem extends Error {}

export interface Wanted {
  /** Where the Shoutfetti code is. */
  root: string;
  dataDir: string;
  port: number;
  node: string;
  env: Record<string, string>;
}

export interface Installed {
  label: string;
  /** Where to look if something goes wrong. */
  log: string;
}

/** Why this computer cannot run Shoutfetti in the background, or nothing if it can. */
export async function cannotInstall(host: Host): Promise<string> {
  // Tests use a made-up home folder. The system's service manager would not, so nothing is installed.
  if (host.home !== host.accountHome) return 'HOME is not your own home folder, so no background service is installed.';
  if (host.platform === 'darwin') return '';
  if (host.platform === 'linux' && (await host.run('systemctl', ['--user', 'show-environment'])).ok) return '';
  return 'This computer has no background service that Shoutfetti can set up.';
}

const agentFile = (host: Host, label: string) => join(host.home, 'Library/LaunchAgents', `${label}.plist`);
const unitFile = (host: Host, label: string) => join(host.home, '.config/systemd/user', `${label}.service`);

async function loaded(host: Host, label: string): Promise<boolean> {
  return host.platform === 'darwin'
    ? (await host.run('launchctl', ['print', `gui/${host.userId}/${label}`])).ok
    : (await host.run('systemctl', ['--user', 'is-active', `${label}.service`])).ok;
}

/** Safe to run again: that is how an update reaches the background copy. */
export async function installService(host: Host, wanted: Wanted): Promise<Installed> {
  const reason = await cannotInstall(host);
  if (reason) throw new InstallProblem(reason);
  const label = serverLabel(wanted.dataDir, host.home);
  const log = logFile(host.home, label);
  const running = await loaded(host, label);
  // Checked before anything changes, so a refusal leaves the computer as it was.
  if (!running) {
    if (host.dataInUse(wanted.dataDir)) {
      throw new InstallProblem('Shoutfetti is running in a Terminal window. Press Control-C there, then run this again.');
    }
    if (await host.portBusy(wanted.port)) {
      throw new InstallProblem(`Another program is using port ${wanted.port}. Choose another, for example: SHOUTFETTI_PORT=8795 npm start`);
    }
  }
  const required = async (command: string, args: string[]) => {
    const done = await host.run(command, args);
    if (!done.ok) throw new InstallProblem(`The computer would not start Shoutfetti.\n${done.output.trim()}`);
  };

  if (host.platform === 'darwin') {
    const folder = appFolder(host.home, label);
    // The new copy is made while the old one still runs.
    host.remove(`${folder}.new`);
    host.copyApp(wanted.root, `${folder}.new`);
    const domain = `gui/${host.userId}`;
    if (running) {
      await host.run('launchctl', ['bootout', `${domain}/${label}`]);
      for (let i = 0; i < 40 && host.dataInUse(wanted.dataDir); i++) await host.wait(500);
    }
    host.replace(`${folder}.new`, folder);
    host.write(join(log, '..', '.keep'), '');
    host.write(agentFile(host, label), serverAgent(label, wanted.env, wanted.node, folder, log));
    // Fails for a moment after "bootout", while the old one is still being cleared away.
    let started = { ok: false, output: '' };
    for (let i = 0; i < 10 && !started.ok; i++) {
      if (i) await host.wait(1000);
      started = await host.run('launchctl', ['bootstrap', domain, agentFile(host, label)]);
    }
    if (!started.ok) throw new InstallProblem(`macOS would not start Shoutfetti.\n${started.output.trim()}`);
  } else {
    host.write(unitFile(host, label), systemdUnit(wanted.env, wanted.node, wanted.root));
    await required('systemctl', ['--user', 'daemon-reload']);
    await required('systemctl', ['--user', 'enable', `${label}.service`]);
    await required('systemctl', ['--user', 'restart', `${label}.service`]);
  }

  if (!await host.healthy(wanted.port, 45)) {
    throw new InstallProblem(`Shoutfetti did not start. ${host.platform === 'darwin' ? `Look at ${log}` : `Look at: journalctl --user -u ${label}`}`);
  }
  return { label, log };
}

/** Stops it and keeps it from starting again. Data is not touched. */
export async function removeService(host: Host, label: string): Promise<boolean> {
  const reason = await cannotInstall(host);
  if (reason) throw new InstallProblem(reason);
  const running = await loaded(host, label);
  if (host.platform === 'darwin') {
    await host.run('launchctl', ['bootout', `gui/${host.userId}/${label}`]);
    host.remove(agentFile(host, label));
    host.remove(appFolder(host.home, label));
  } else {
    await host.run('systemctl', ['--user', 'disable', '--now', `${label}.service`]);
    host.remove(unitFile(host, label));
  }
  return running;
}
