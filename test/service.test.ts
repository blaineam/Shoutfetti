import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cannotInstall, type Host, installService, removeService } from '../src/setup/install.ts';
import { serverLabel, systemdUnit } from '../src/setup/service.ts';

const HOME = '/Users/ana';
const DATA = `${HOME}/.shoutfetti`;
const wanted = { root: `${HOME}/Documents/shoutfetti`, dataDir: DATA, port: 8787, node: '/opt/homebrew/bin/node', env: { SHOUTFETTI_DATA: DATA } };

function computer(more: { platform?: string; home?: string; loaded?: boolean; inUse?: boolean; busy?: boolean; healthy?: boolean; bootstrapFailures?: number } = {}) {
  const log: string[] = [];
  const files = new Map<string, string>();
  let held = more.inUse ?? more.loaded ?? false;
  let failures = more.bootstrapFailures ?? 0;
  const host: Host = {
    platform: more.platform ?? 'darwin', home: more.home ?? HOME, accountHome: HOME, userId: 501,
    run: async (command, args) => {
      log.push([command, ...args].join(' '));
      if (args[0] === 'print' || args.includes('is-active')) return { ok: more.loaded ?? false, output: '' };
      if (args[0] === 'bootout') held = false;
      if (args[0] === 'bootstrap' && failures-- > 0) return { ok: false, output: 'Input/output error' };
      return { ok: true, output: '' };
    },
    write: (path, content) => { log.push(`write ${path}`); files.set(path, content); },
    remove: (path) => log.push(`remove ${path}`),
    copyApp: (from, to) => log.push(`copy ${from} -> ${to}`),
    replace: (from, to) => log.push(`replace ${from} -> ${to}`),
    dataInUse: () => held,
    portBusy: async () => more.busy ?? false,
    healthy: async () => more.healthy ?? true,
    wait: async () => {},
  };
  return { host, log, files, changed: () => log.filter((line) => /^(write|remove|copy|replace)|bootstrap|bootout|enable|restart/.test(line)) };
}

test('background: a Mac runs a copy outside Documents, at sign-in, restarted if it stops', async () => {
  const c = computer();
  await installService(c.host, wanted);
  const copy = `${HOME}/Library/Application Support/Shoutfetti/com.shoutfetti.server`;
  assert.ok(c.log.includes(`copy ${wanted.root} -> ${copy}.new`));
  const agent = c.files.get(`${HOME}/Library/LaunchAgents/com.shoutfetti.server.plist`)!;
  assert.match(agent, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(agent, /<key>KeepAlive<\/key><true\/>/);
  assert.ok(agent.includes(`${copy}/src/server/index.ts`));
  assert.ok(!agent.includes('/Documents/'));
  assert.match(agent, /caffeinate<\/string><string>-s<\/string><string>\/opt/, 'holds off sleep only on mains power');
});

test('background: an update copies first, then stops the old one, and waits out a slow restart', async () => {
  const c = computer({ loaded: true, busy: true, bootstrapFailures: 3 });
  await installService(c.host, wanted);
  const at = (part: string) => c.log.findIndex((line) => line.includes(part));
  assert.ok(at('copy ') < at('bootout') && at('bootout') < at('replace ') && at('replace ') < at('bootstrap'));
  assert.equal(c.log.filter((line) => line.includes('bootstrap')).length, 4);
});

test('background: nothing changes beside a copy in a window, or on a taken port', async () => {
  for (const [more, message] of [[{ inUse: true }, /Terminal window/], [{ busy: true }, /port 8787/]] as const) {
    const c = computer(more);
    await assert.rejects(installService(c.host, wanted), message);
    assert.deepEqual(c.changed(), []);
  }
  await assert.rejects(installService(computer({ healthy: false }).host, wanted), /did not start/);
});

test('background: never installed for a made-up home folder, as tests use', async () => {
  const c = computer({ home: '/tmp/pretend' });
  await assert.rejects(installService(c.host, wanted), /not your own home/);
  await assert.rejects(removeService(c.host, 'com.shoutfetti.server'), /not your own home/);
  assert.deepEqual(c.log, []);
  assert.match(await cannotInstall(computer({ platform: 'win32' }).host), /no background service/);
});

test('background: Linux gets a user service that restarts, and stopping removes it', async () => {
  const c = computer({ platform: 'linux' });
  await installService(c.host, wanted);
  assert.match(c.files.get(`${HOME}/.config/systemd/user/com.shoutfetti.server.service`)!, /Restart=always/);
  assert.ok(c.log.includes('systemctl --user enable com.shoutfetti.server.service'));
  await removeService(c.host, 'com.shoutfetti.server');
  assert.ok(c.log.includes('systemctl --user disable --now com.shoutfetti.server.service'));
  assert.match(systemdUnit({ A: 'x "y" 100%' }, '/n', '/f'), /Environment="A=x \\"y\\" 100%%"/);
});

test('background: another data folder gets its own service', () => {
  assert.equal(serverLabel(DATA, HOME), 'com.shoutfetti.server');
  assert.equal(serverLabel(`${HOME}/.shoutfetti-apps`, HOME), 'com.shoutfetti.server.shoutfetti-apps');
});
