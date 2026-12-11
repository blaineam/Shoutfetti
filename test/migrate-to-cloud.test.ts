// The cloud migration script: arguments, the plan, the files it writes, and a whole run against a fake shell and a fake Hetzner.
// Nothing here touches a real server, the network or the NAS.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildPlan, checkDataFolder, diffManifests, execute, manifestOf, nextSteps, parseOptions, parseSha256sum, renderCloudInit, renderCompose, renderEnv, tunnelRoute, UsageError,
  type Deps, type Shell,
} from '../scripts/migrate-to-cloud.ts';

const TOKEN = 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5eiIsInMiOiJ4eXoifQ==';
const base = ['--provider', 'hetzner', '--origin', 'https://desk.example.com', '--from-container', 'me@nas.local:shoutfetti-shoutfetti-1'];

function dataFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sf-mig-data-'));
  writeFileSync(join(dir, 'keystore.json'), '{"sealed":true}');
  writeFileSync(join(dir, 'shoutfetti.db'), Buffer.from('ciphertext-not-sqlite'));
  mkdirSync(join(dir, 'social-media'));
  writeFileSync(join(dir, 'social-media', 'a.bin'), 'x');
  return dir;
}

test('arguments: required pieces, plain https origin, no secrets as options', () => {
  assert.throws(() => parseOptions([]), UsageError);
  assert.throws(() => parseOptions(['--provider', 'fly', '--origin', 'https://a.example.com', '--data', '/x']), /not scripted/);
  assert.throws(() => parseOptions([...base.slice(0, 2), '--origin', 'http://desk.example.com', ...base.slice(4)]), /https/);
  assert.throws(() => parseOptions([...base.slice(0, 2), '--origin', 'https://desk.example.com/path', ...base.slice(4)]), /no path/);
  assert.throws(() => parseOptions([...base, '--data', '/x']), /not both/);
  assert.throws(() => parseOptions(['--provider', 'hetzner', '--origin', 'https://a.example.com']), /Say where the data is/);
  assert.throws(() => parseOptions(['--provider', 'ssh', '--origin', 'https://a.example.com', '--data', '/x']), /--host/);
  assert.throws(() => parseOptions([...base, '--from-docker', 'rm -rf /']), /will not use/);
  assert.throws(() => parseOptions([...base, '--tunnel-token', 'abc']), UsageError);
  assert.throws(() => parseOptions([...base, '--hcloud-token', 'abc']), UsageError);
  const o = parseOptions([...base, '--dry-run', '--old-origin', 'https://old.example.com/']);
  assert.equal(o.dryRun, true);
  assert.equal(o.oldOrigin, 'https://old.example.com');
  assert.equal(o.serverType, 'cx23');
  assert.equal(o.remoteDir, '/opt/shoutfetti');
});

test('the plan never changes the old copy, and the only step that spends money is the server', () => {
  const plan = buildPlan(parseOptions(base));
  const text = JSON.stringify(plan);
  assert.ok(!/docker (stop|rm|rmi)|rm -rf|--delete/.test(text.replace('--delete', '')), 'no destructive step');
  assert.ok(plan.some((s) => s.id === 'provision'));
  assert.ok(!buildPlan(parseOptions(['--provider', 'ssh', '--host', '203.0.113.5', '--origin', 'https://a.example.com', '--data', '/x'])).some((s) => s.id === 'provision'));
  const only = buildPlan(parseOptions(['--provider', 'ssh', '--host', '203.0.113.5', '--origin', 'https://a.example.com', '--only-image']));
  assert.deepEqual(only.map((s) => s.id), ['preflight', 'ready', 'image', 'start', 'check']);
});

test('the compose file publishes no port, runs the tunnel and keeps data in a folder the script can verify', () => {
  const compose = renderCompose({ imageTag: 'shoutfetti:cloud' });
  assert.ok(!/\bports:/.test(compose));
  assert.match(compose, /image: shoutfetti:cloud/);
  assert.match(compose, /\.\/data:\/data/);
  assert.match(compose, /cap_drop: \[ALL\]/);
  assert.match(compose, /\/scratch:size=1g,mode=0700,uid=1000,gid=1000/);
  assert.match(compose, /command: tunnel --no-autoupdate run/);
  assert.match(compose, /env_file: \.env/);
  assert.ok(!compose.includes('TUNNEL_TOKEN='), 'the token is only in .env');
  assert.ok(!/PASSPHRASE|KEYFILE/.test(compose), 'nothing that unlocks it');
  assert.deepEqual(tunnelRoute({ origin: 'https://desk.example.com' }), { hostname: 'desk.example.com', service: 'http://shoutfetti:8787' });
  assert.equal(renderEnv({ origin: 'https://desk.example.com', timezone: 'America/Chicago' }, 'T'), 'SHOUTFETTI_ORIGIN=https://desk.example.com\nTZ=America/Chicago\nTUNNEL_TOKEN=T\n');
});

test('first boot installs Docker and allows only ssh in', () => {
  const init = renderCloudInit({ remoteDir: '/opt/shoutfetti', timezone: 'UTC' }, 'ssh-ed25519 AAAA test\n');
  assert.match(init, /^#cloud-config/);
  assert.match(init, /docker\.io/);
  assert.match(init, /ufw allow 22\/tcp/);
  assert.ok(!/ufw allow (80|443|8787)/.test(init));
  assert.match(init, /PasswordAuthentication no/);
});

test('next steps: passkeys survive only if the address is unchanged, and the rollback is stated', () => {
  const same = nextSteps(parseOptions([...base, '--old-origin', 'https://desk.example.com']), '203.0.113.9').join('\n');
  assert.match(same, /passkeys keep working/);
  const moved = nextSteps(parseOptions([...base, '--old-origin', 'https://shoutfetti.fort.wemiller.com']), '203.0.113.9').join('\n');
  assert.match(moved, /do not carry over/);
  assert.match(moved, /admin recovery-code/);
  assert.match(moved, /Rollback/);
  assert.match(moved, /desk\.example\.com {2}->/);
});

test('fingerprints catch a changed, missing or extra file', () => {
  const dir = dataFolder();
  const want = manifestOf(dir);
  assert.deepEqual(Object.keys(want).sort(), ['keystore.json', 'shoutfetti.db', 'social-media/a.bin']);
  const lines = Object.entries(want).map(([f, h]) => `${h}  ./${f}`).join('\n');
  assert.deepEqual(diffManifests(want, parseSha256sum(lines)), []);
  const bad = parseSha256sum(lines.replace(/^./, '0'));
  assert.equal(diffManifests(want, bad).length, 1);
  assert.equal(diffManifests(want, {}).length, 3);
  assert.equal(diffManifests({}, want).length, 3);
  rmSync(dir, { recursive: true });
});

test('a data folder is checked before anything is sent', () => {
  const dir = dataFolder();
  assert.deepEqual(checkDataFolder(dir), []);
  writeFileSync(join(dir, 'shoutfetti.db-wal'), 'x');
  assert.match(checkDataFolder(dir).join(), /was running/);
  rmSync(join(dir, 'shoutfetti.db-wal'));
  writeFileSync(join(dir, 'backup.key'), 'k');
  assert.match(checkDataFolder(dir).join(), /not encrypted/);
  rmSync(join(dir, 'keystore.json'));
  assert.match(checkDataFolder(dir).join(), /keystore\.json is missing/);
  assert.match(checkDataFolder('/no/such/folder').join(), /not a folder/);
  rmSync(dir, { recursive: true });
});

test('--dry-run prints the plan and the files and touches nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'sf-mig-home-'));
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/migrate-to-cloud.ts', ...base, '--old-origin', 'https://shoutfetti.fort.wemiller.com', '--dry-run'], {
    cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8', env: { PATH: '/nonexistent', HOME: home },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /DRY RUN/);
  assert.match(run.stdout, /image: shoutfetti:cloud/);
  assert.match(run.stdout, /<your tunnel token>/);
  assert.match(run.stdout, /desk\.example\.com -> http:\/\/shoutfetti:8787/);
  assert.ok(!existsSync(join(home, '.shoutfetti-migrate')), 'no state folder made');
  rmSync(home, { recursive: true });
});

/** A fake shell that plays the server, records every call, and refuses anything that would harm the old copy. */
function fakes(data: string, opts: { corrupt?: boolean; remoteHasData?: boolean } = {}) {
  const calls: Array<{ command: string; args: string[]; input?: string }> = [];
  const written: Record<string, string> = {};
  const state = mkdtempSync(join(tmpdir(), 'sf-mig-state-'));
  const want = manifestOf(data);
  const sh: Shell = async (command, args, extra = {}) => {
    calls.push({ command, args, input: extra.input === undefined ? undefined : String(extra.input) });
    const joined = [command, ...args].join(' ');
    if (command === 'sh' && args[1]?.startsWith('command -v')) return { code: 0, out: '' };
    if (command === 'ssh' && args.includes('me@nas.local')) {
      // The old copy: only a docker cp is allowed. Put the data where `tar -x` would.
      assert.match(args.at(-1)!, /^docker cp shoutfetti-shoutfetti-1:\/data -$/);
      mkdirSync(join(state, 'staging'), { recursive: true });
      const { cpSync } = await import('node:fs');
      cpSync(data, join(state, 'staging', 'data'), { recursive: true });
      return { code: 0, out: '' };
    }
    if (command === 'ssh') {
      const remote = args.at(-1)!;
      if (remote.startsWith('test -f /var/lib/shoutfetti-ready')) return { code: 0, out: '' };
      if (remote.startsWith('command -v docker')) return { code: 0, out: '' };
      if (remote === 'uname -m') return { code: 0, out: 'x86_64\n' };
      if (remote.includes('keystore.json')) return { code: opts.remoteHasData ? 0 : 1, out: '' };
      if (remote.includes('sha256sum')) {
        const got = { ...want };
        if (opts.corrupt) got['shoutfetti.db'] = 'f'.repeat(64);
        return { code: 0, out: Object.entries(got).map(([f, h]) => `${h}  ./${f}`).join('\n') };
      }
      if (remote.startsWith('cat >') || remote.startsWith('umask 077 && cat >')) written[remote.split('>').at(-1)!.trim()] = String(extra.input);
      if (remote.includes('exec -T shoutfetti')) {
        if (remote.includes('/healthz')) return { code: 0, out: '200 {"ok":true,"state":"locked"}\n' };
        if (remote.includes('/api/vault/status')) return { code: 0, out: '200 {"state":"locked","passkeys":[]}\n' };
        return { code: 0, out: '200 text/html; charset=utf-8 true\n' };
      }
      if (remote.includes('logs --tail 100 tunnel')) return { code: 0, out: 'INF Registered tunnel connection connIndex=0' };
      return { code: 0, out: '' };
    }
    assert.ok(!/\bdocker stop\b|\brm\b.*nas|--delete.*nas/.test(joined) || command === 'rm', `unexpected: ${joined}`);
    return { code: 0, out: '' };
  };
  const hetzner: Array<{ method: string; url: string; body?: any; auth?: string }> = [];
  const fetchFake = (async (url: string, init: any = {}) => {
    if (!String(url).startsWith('https://api.hetzner.cloud/v1')) return new Response('ok', { status: 200 });
    const path = String(url).slice('https://api.hetzner.cloud/v1'.length);
    hetzner.push({ method: init.method, url: path, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (path.startsWith('/server_types')) return json({ server_types: [{ name: 'cx23', cores: 2, memory: 4, disk: 40, architecture: 'x86', prices: [{ location: 'nbg1', price_monthly: { gross: '4.99' } }] }] });
    if (path.startsWith('/ssh_keys?')) return json({ ssh_keys: [] });
    if (path === '/ssh_keys') return json({ ssh_key: { id: 7 } });
    if (path === '/servers') return json({ server: { id: 99, public_net: { ipv4: { ip: '203.0.113.9' } } } });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const said: string[] = [];
  const asked: string[] = [];
  const keyDir = mkdtempSync(join(tmpdir(), 'sf-mig-key-'));
  writeFileSync(join(keyDir, 'id'), 'private');
  writeFileSync(join(keyDir, 'id.pub'), 'ssh-ed25519 AAAAtest me@here');
  const deps: Deps = {
    sh, fetch: fetchFake, say: (l) => said.push(l), sleep: async () => {}, stateDir: state,
    secret: async (name) => (name === 'TUNNEL_TOKEN' ? TOKEN : 'hcloud-secret-token'),
    confirm: async (q) => { asked.push(q); return true; },
    readFile: (p) => readFileSync(p, 'utf8'),
  };
  return { deps, calls, written, hetzner, said, asked, keyPath: join(keyDir, 'id'), state };
}

test('a whole run against fakes: copies as-is, verifies, starts locked, never shows or sends a secret on a command line', async () => {
  const data = dataFolder();
  const f = fakes(data);
  const opts = parseOptions([...base, '--skip-build', '--ssh-key', f.keyPath, '--old-origin', 'https://shoutfetti.fort.wemiller.com']);
  await execute(opts, f.deps);
  // The price was shown and confirmed before the server was made.
  assert.ok(f.said.some((l) => /4\.99/.test(l)));
  assert.equal(f.asked.length, 2, 'asked about the stopped source and the server');
  const made = f.hetzner.find((h) => h.url === '/servers')!;
  assert.equal(made.body.server_type, 'cx23');
  assert.match(made.body.user_data, /ufw allow 22\/tcp/);
  assert.equal(made.auth, 'Bearer hcloud-secret-token');
  // Secrets never appear in an argument list or the output.
  for (const call of f.calls) for (const arg of call.args) assert.ok(!arg.includes(TOKEN) && !arg.includes('hcloud-secret-token'), `secret in argv: ${arg}`);
  assert.ok(!f.said.join('\n').includes(TOKEN));
  // The token goes only into .env, on standard input.
  assert.match(f.written['/opt/shoutfetti/.env']!, new RegExp(`TUNNEL_TOKEN=${TOKEN}`));
  assert.ok(!f.written['/opt/shoutfetti/compose.yaml']!.includes(TOKEN));
  // The old copy is only ever read: its only call is `docker cp`.
  const nas = f.calls.filter((c) => c.args.includes('me@nas.local'));
  assert.equal(nas.length, 1);
  // The data went by rsync, as-is, and nothing here asked for a passphrase.
  assert.ok(f.calls.some((c) => c.command === 'rsync' && c.args.includes('--numeric-owner')));
  assert.ok(!JSON.stringify(f.calls).match(/passphrase/i));
  const out = f.said.join('\n');
  assert.match(out, /Identical/);
  assert.match(out, /It is locked/);
  assert.match(out, /lock page is served/);
  assert.match(out, /tunnel is connected/);
  assert.match(out, /do not carry over/);
  // A second run reuses the server it made.
  const again = fakes(data);
  again.deps.stateDir = f.state;
  await execute(parseOptions([...base, '--yes', '--skip-build', '--ssh-key', f.keyPath]), again.deps);
  assert.ok(!again.hetzner.some((h) => h.method === 'POST'), 'no second server');
  rmSync(data, { recursive: true });
});

test('a copy that differs on the server stops the run before anything starts', async () => {
  const data = dataFolder();
  const f = fakes(data, { corrupt: true });
  await assert.rejects(execute(parseOptions([...base, '--yes', '--skip-build', '--ssh-key', f.keyPath]), f.deps), /not identical[\s\S]*shoutfetti\.db/);
  assert.ok(!f.calls.some((c) => c.args.at(-1)?.includes('compose up')));
  rmSync(data, { recursive: true });
});

test('data already on the server is never overwritten without --replace-remote-data', async () => {
  const data = dataFolder();
  const f = fakes(data, { remoteHasData: true });
  await execute(parseOptions([...base, '--yes', '--skip-build', '--ssh-key', f.keyPath]), f.deps);
  assert.ok(!f.calls.some((c) => c.command === 'rsync'));
  assert.ok(f.said.some((l) => /already holds data/.test(l)));
  rmSync(data, { recursive: true });
});

test('declining the stopped-source question stops before anything is copied', async () => {
  const data = dataFolder();
  const f = fakes(data);
  f.deps.confirm = async () => false;
  await assert.rejects(execute(parseOptions([...base, '--skip-build', '--ssh-key', f.keyPath]), f.deps), /Stop the old one first/);
  assert.ok(!f.calls.some((c) => c.args.includes('me@nas.local')));
  assert.equal(f.hetzner.length, 0);
  rmSync(data, { recursive: true });
});
