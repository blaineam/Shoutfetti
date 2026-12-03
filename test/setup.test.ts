import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE, startFakeTwilio } from '../scripts/fake-twilio.ts';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { getSettings, saveSettings } from '../src/server/settings.ts';
import { connectWebhook, findNumbers, webhookState } from '../src/server/texting/connect.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { saveCredentials } from '../src/server/texting/settings.ts';
import { makeContext } from '../src/server/texting/status.ts';
import { addressStatus, saveWizard, wizardState } from '../src/server/wizard.ts';
import { cleanWorkerAddress, cleanWorkerName, deployedAddress } from '../src/setup/edge.ts';
import { cleanHostname, cleanTunnelName, parseTunnelList, tunnelConfig } from '../src/setup/tunnel.ts';
import { finishSetup, runMigrate, runSetup, SetupStopped, type System } from '../src/setup/wizard.ts';
import { stepsFor } from '../src/shared/wizard.ts';

const ID = '11111111-2222-3333-4444-555555555555';

interface Fake {
  answers: string[];
  files?: Record<string, string>;
  programs?: string[];
  tunnels?: Array<{ id: string; name: string }>;
  fail?: string;
  platform?: string;
  root?: string;
  passkey?: boolean;
  up?: (url: string) => boolean;
  running?: boolean;
  blocked?: string;
  /** What Cloudflare already has for this person. */
  cloudflare?: { signedIn?: boolean; databases?: Array<{ uuid: string; name: string }>; namespaces?: Array<{ id: string; title: string }>; address?: string };
}

/** A pretend computer. It records everything setup would have done. */
function computer({ answers, files = {}, programs = ['cloudflared', 'brew', 'npx'], tunnels = [], fail = '', platform = 'darwin', root = '/Users/ana/shoutfetti', passkey = false, up = () => true, running = false, blocked = '', cloudflare = {} }: Fake) {
  const cf = { signedIn: true, databases: [] as Array<{ uuid: string; name: string }>, namespaces: [] as Array<{ id: string; title: string }>, address: 'https://shoutfetti.ana.workers.dev', ...cloudflare };
  const secrets: string[] = [];
  const envs: Array<Record<string, string> | undefined> = [];
  const disk = new Map(Object.entries(files));
  const ran: string[] = [];
  const said: string[] = [];
  const opened: string[] = [];
  const written: string[] = [];
  const installed = new Set(programs);
  const system: System = {
    platform, root, nodeVersion: 'v24.1.0', nodePath: '/usr/local/bin/node', home: '/Users/ana', dataDir: '/Users/ana/.shoutfetti', userId: 501,
    say: (text) => said.push(text),
    ask: async (question) => {
      said.push(question);
      const answer = answers.shift();
      assert.notEqual(answer, undefined, `unexpected question: ${question}`);
      return answer!;
    },
    run: async (command, args, _show, env) => {
      const line = [command.split('/').at(-1), ...args].join(' ');
      ran.push(line);
      envs.push(env);
      if (line.startsWith('npx --yes wrangler@4 ')) {
        const sub = args.slice(2).join(' ');
        if (fail && line.includes(fail)) return { ok: false, output: 'it failed' };
        if (sub === 'whoami') return { ok: true, output: cf.signedIn ? 'You are logged in with an OAuth Token' : 'You are not authenticated. Please run `wrangler login`.' };
        if (sub === 'login') { cf.signedIn = true; return { ok: true, output: '' }; }
        if (sub === 'd1 list --json') return { ok: true, output: JSON.stringify(cf.databases) };
        if (sub.startsWith('d1 create ')) cf.databases.push({ uuid: 'db-1', name: args.at(-1)! });
        if (sub === 'kv namespace list') return { ok: true, output: JSON.stringify(cf.namespaces) };
        if (sub.startsWith('kv namespace create ')) cf.namespaces.push({ id: 'kv-1', title: args.at(-1)! });
        if (sub.startsWith('deploy') && env?.WRANGLER_OUTPUT_FILE_PATH && cf.address) {
          disk.set(env.WRANGLER_OUTPUT_FILE_PATH, `${JSON.stringify({ type: 'wrangler-session' })}\n${JSON.stringify({ type: 'deploy', targets: [cf.address] })}\n`);
        }
        if (sub.startsWith('secret bulk ')) secrets.push(disk.get(args[4]!) ?? '');
        return { ok: true, output: '' };
      }
      if (fail && line.includes(fail)) return { ok: false, output: 'it failed' };
      if (line === 'brew install cloudflared') installed.add('cloudflared');
      if (line === 'cloudflared tunnel login') disk.set('/Users/ana/.cloudflared/cert.pem', 'cert');
      if (line.startsWith('cloudflared tunnel create ')) {
        tunnels.push({ id: ID, name: args.at(-1)! });
        disk.set(`/Users/ana/.cloudflared/${ID}.json`, '{}');
      }
      return { ok: true, output: line.startsWith('cloudflared tunnel list') ? JSON.stringify(tunnels) : '' };
    },
    find: (command) => (installed.has(command) ? `/opt/bin/${command}` : null),
    exists: (path) => disk.has(path),
    read: (path) => disk.get(path) ?? null,
    write: (path, content) => {
      written.push(path);
      disk.set(path, content);
    },
    remove: (path) => { disk.delete(path); },
    newKey: () => 'KEYKEYKEY',
    reachable: async (url) => up(url),
    setupCode: () => (passkey ? null : 'ABCD-EFGH-JKMN'),
    cannotRunInBackground: async () => blocked,
    installServer: async (port) => {
      if (running) throw new SetupStopped('Shoutfetti is running in a Terminal window.');
      ran.push(`install server on ${port}`);
    },
    openBrowser: (url) => opened.push(url),
  };
  return { system, disk, ran, said, opened, written, secrets, envs, cf, text: () => said.join('\n') };
}

const config = (c: ReturnType<typeof computer>) => JSON.parse(c.disk.get('/Users/ana/.shoutfetti/config.json')!);

test('setup: trying it on one computer touches nothing outside Shoutfetti', async () => {
  const c = computer({ answers: ['1', 'n'] });
  const outcome = await runSetup(c.system);
  assert.deepEqual(config(c), { origin: 'http://localhost:8787', port: 8787 });
  assert.deepEqual(c.ran, ['npm run build']);
  assert.deepEqual(c.written, ['/Users/ana/.shoutfetti/config.json']);
  assert.equal(outcome.background, false);
  await finishSetup(c.system, outcome);
  assert.deepEqual(c.opened, ['http://localhost:8787/#setup=ABCD-EFGH-JKMN']);
});

test('setup: a real address gets its own tunnel and starts in the background', async () => {
  const other = 'tunnel: someone-elses\n';
  const c = computer({ answers: ['3', 'https://Desk.Example.com/', 'y', ''], programs: ['brew'], files: { '/Users/ana/.cloudflared/config.yml': other } });
  const outcome = await runSetup(c.system);
  assert.deepEqual(c.ran.filter((line) => !line.startsWith('launchctl')), [
    'brew install cloudflared', 'cloudflared tunnel login', 'cloudflared tunnel list --output json',
    'cloudflared tunnel create shoutfetti', 'cloudflared tunnel list --output json',
    `cloudflared tunnel route dns ${ID} desk.example.com`, 'npm run build', 'install server on 8787',
  ]);
  assert.ok(!c.ran.some((line) => line.includes('--overwrite-dns') || line.includes('-f ') || line.includes('delete')));
  assert.equal(c.disk.get('/Users/ana/.cloudflared/config.yml'), other, 'a tunnel already set up here is left alone');
  const settings = c.disk.get('/Users/ana/.cloudflared/shoutfetti.yml')!;
  assert.match(settings, /hostname: desk\.example\.com\n {4}service: http:\/\/localhost:8787\n {2}- service: http_status:404/);
  assert.equal(config(c).origin, 'https://desk.example.com');
  assert.match(c.disk.get('/Users/ana/Library/LaunchAgents/com.shoutfetti.tunnel.plist')!, /shoutfetti\.yml/);
  assert.ok(c.ran.indexOf('install server on 8787') > c.ran.indexOf('npm run build'), 'built, then installed');
  assert.ok(c.ran.includes('launchctl bootstrap gui/501 /Users/ana/Library/LaunchAgents/com.shoutfetti.tunnel.plist'));
  assert.equal(outcome.tunnelCommand, null);
  await finishSetup(c.system, outcome);
  assert.deepEqual(c.opened, ['https://desk.example.com/#setup=ABCD-EFGH-JKMN']);
});

const WORKER = '/Users/ana/.shoutfetti';

test('setup: the Cloudflare Worker gets its database, storage, code and key, and no tunnel', async () => {
  const c = computer({ answers: ['2', '', '1', 'n'] });
  const outcome = await runSetup(c.system);
  assert.deepEqual(c.ran, [
    'npx --yes wrangler@4 whoami', 'npx --yes wrangler@4 d1 list --json', 'npx --yes wrangler@4 d1 create shoutfetti-queue', 'npx --yes wrangler@4 d1 list --json',
    'npx --yes wrangler@4 kv namespace list', 'npx --yes wrangler@4 kv namespace create shoutfetti-pictures', 'npx --yes wrangler@4 kv namespace list',
    `npx --yes wrangler@4 deploy --config ${WORKER}/edge/wrangler.jsonc`,
    `npx --yes wrangler@4 secret bulk ${WORKER}/edge/secrets.json --config ${WORKER}/edge/wrangler.jsonc`, 'npm run build',
  ]);
  assert.ok(!c.ran.some((line) => line.includes('cloudflared')), 'no tunnel');
  assert.match(c.envs[c.ran.findIndex((l) => l.includes(' deploy '))]!.WRANGLER_OUTPUT_FILE_PATH!, /deploy-report/);
  const wrangler = JSON.parse(c.disk.get(`${WORKER}/edge/wrangler.jsonc`)!);
  assert.equal(wrangler.name, 'shoutfetti');
  assert.equal(wrangler.main, '/Users/ana/shoutfetti/edge/worker.ts');
  assert.equal(wrangler.workers_dev, true);
  assert.deepEqual(wrangler.d1_databases, [{ binding: 'DB', database_name: 'shoutfetti-queue', database_id: 'db-1' }]);
  assert.deepEqual(wrangler.kv_namespaces, [{ binding: 'FILES', id: 'kv-1' }]);
  assert.deepEqual(JSON.parse(c.secrets[0]!), { EDGE_KEY: 'KEYKEYKEY' }, 'the key went to Cloudflare');
  assert.equal(c.disk.has(`${WORKER}/edge/secrets.json`), false, 'and the file that carried it is gone');
  assert.equal(c.disk.get(`${WORKER}/edge.key`), 'KEYKEYKEY\n');
  assert.deepEqual(config(c), { origin: 'http://localhost:8787', port: 8787, edge: { url: 'https://shoutfetti.ana.workers.dev', name: 'shoutfetti' } });
  assert.equal(outcome.edge, 'https://shoutfetti.ana.workers.dev');
  await finishSetup(c.system, outcome);
  assert.deepEqual(c.opened, ['http://localhost:8787/#setup=ABCD-EFGH-JKMN']);
  assert.match(c.text(), /Sign-up page {2}https:\/\/shoutfetti\.ana\.workers\.dev\/join/);
});

test('setup: Cloudflare sign-in happens only when needed, and an own address becomes a custom domain', async () => {
  const c = computer({ answers: ['2', 'my-shop', '2', 'https://Join.Example.com/', 'n'], cloudflare: { signedIn: false, address: 'https://my-shop.ana.workers.dev' } });
  const outcome = await runSetup(c.system);
  assert.ok(c.ran.includes('npx --yes wrangler@4 login'));
  const wrangler = JSON.parse(c.disk.get(`${WORKER}/edge/wrangler.jsonc`)!);
  assert.equal(wrangler.workers_dev, false);
  assert.deepEqual(wrangler.routes, [{ pattern: 'join.example.com', custom_domain: true }]);
  assert.equal(outcome.edge, 'https://join.example.com', 'customers see their own address');
});

test('setup: running again updates the same Worker and keeps its key', async () => {
  const c = computer({
    answers: ['2', '', '1', 'n'],
    cloudflare: { databases: [{ uuid: 'db-9', name: 'shoutfetti-queue' }], namespaces: [{ id: 'kv-9', title: 'shoutfetti-pictures' }] },
    files: { [`${WORKER}/edge.key`]: 'OLDKEY\n', [`${WORKER}/config.json`]: '{"origin":"http://localhost:8787","port":8787,"edge":{"url":"https://shoutfetti.ana.workers.dev"}}' },
  });
  await runSetup(c.system);
  assert.ok(!c.ran.some((l) => l.includes('d1 create') || l.includes('namespace create')), 'nothing is made twice');
  assert.deepEqual(JSON.parse(c.secrets[0]!), { EDGE_KEY: 'OLDKEY' });
  assert.equal(JSON.parse(c.disk.get(`${WORKER}/edge/wrangler.jsonc`)!).d1_databases[0].database_id, 'db-9');
});

test('setup: if Cloudflare’s output cannot be read, the address is asked for; a failed deploy stops before anything is saved', async () => {
  const c = computer({ answers: ['2', '', '1', 'not an address', 'https://shoutfetti.ana.workers.dev/', 'n'], cloudflare: { address: '' } });
  const outcome = await runSetup(c.system);
  assert.equal(outcome.edge, 'https://shoutfetti.ana.workers.dev');
  const broken = computer({ answers: ['2', '', '1'], fail: ' deploy ' });
  await assert.rejects(runSetup(broken.system), /would not take the Worker/);
  assert.equal(broken.disk.has(`${WORKER}/config.json`), false);
  assert.equal(broken.disk.has(`${WORKER}/edge.key`), false);
});

test('setup: an address already in use is never taken over', async () => {
  const c = computer({ answers: ['3', 'www.example.com', ''], fail: 'route dns', files: { '/Users/ana/.cloudflared/cert.pem': 'x' } });
  await assert.rejects(runSetup(c.system), /not used yet/);
  assert.equal(c.disk.has('/Users/ana/.shoutfetti/config.json'), false);
  assert.ok(!c.ran.includes('npm run build'));
  assert.equal(c.disk.has('/Users/ana/.cloudflared/shoutfetti.yml'), false);
});

test('setup: a tunnel whose key is elsewhere is not reused, and running again reuses its own', async () => {
  const stranger = { id: '99999999-2222-3333-4444-555555555555', name: 'shoutfetti' };
  const c = computer({ answers: ['3', 'desk.example.com', 'Bad Name!', 'shoutfetti-two', 'n'], tunnels: [stranger], files: { '/Users/ana/.cloudflared/cert.pem': 'x' } });
  await runSetup(c.system);
  assert.ok(c.ran.includes('cloudflared tunnel create shoutfetti-two'));
  assert.ok(!c.ran.includes('cloudflared tunnel login'));
  const again = computer({ answers: ['3', '', 'n'], tunnels: [{ id: ID, name: 'shoutfetti' }], files: {
    '/Users/ana/.cloudflared/cert.pem': 'x', [`/Users/ana/.cloudflared/${ID}.json`]: '{}',
    '/Users/ana/.shoutfetti/config.json': '{"origin":"https://desk.example.com","port":9000}',
  } });
  const outcome = await runSetup(again.system);
  assert.ok(!again.ran.some((line) => line.includes('create')));
  assert.equal(outcome.origin, 'https://desk.example.com');
  assert.equal(outcome.port, 9000);
  assert.match(outcome.tunnelCommand!, /--config .*shoutfetti\.yml run/);
});

test('setup: changing the address after sign-ins exist needs a clear yes', async () => {
  const files = { '/Users/ana/.shoutfetti/config.json': '{"origin":"https://old.example.com","port":8787}' };
  const c = computer({ answers: ['3', 'new.example.com', ''], passkey: true, files });
  await assert.rejects(runSetup(c.system), /Nothing was changed/);
  assert.deepEqual(c.ran, []);
  assert.deepEqual(c.written, []);
  assert.match(c.text(), /recovery code/);
});

test('setup: no background service where it cannot work, or beside a copy in a window', async () => {
  const blocked = computer({ answers: ['1'], blocked: 'No background service here.' });
  assert.equal((await runSetup(blocked.system)).background, false);
  assert.match(blocked.text(), /No background service here/);
  const running = computer({ answers: ['1', ''], running: true });
  await assert.rejects(runSetup(running.system), /Terminal window/);
});

test('setup: clear stops for an old Node, a missing tunnel program, a failed build and a server that will not start', async () => {
  const old = computer({ answers: [] });
  old.system.nodeVersion = 'v22.9.0';
  await assert.rejects(runSetup(old.system), /Node\.js 24/);
  const without = computer({ answers: ['3', 'desk.example.com'], programs: [], platform: 'linux' });
  await assert.rejects(runSetup(without.system), (error: Error) => error.message.includes('developers.cloudflare.com'));
  const broken = computer({ answers: ['1'], platform: 'linux', fail: 'npm run build' });
  await assert.rejects(runSetup(broken.system), SetupStopped);
  const dead = computer({ answers: ['1'], platform: 'linux', up: () => false });
  await assert.rejects(finishSetup(dead.system, await runSetup(dead.system)), /did not start/);
  assert.deepEqual(dead.opened, []);
  const later = computer({ answers: ['1'], platform: 'linux', passkey: true });
  await finishSetup(later.system, await runSetup(later.system));
  assert.deepEqual(later.opened, ['http://localhost:8787'], 'no code once someone can sign in');
});

test('setup: addresses, tunnel names and lists are read carefully', () => {
  assert.equal(cleanHostname(' HTTPS://desk.my-shop.co.uk/ '), 'desk.my-shop.co.uk');
  for (const bad of ['localhost', 'shop', 'a b.com', 'x.trycloudflare.com', 'desk.example.com/path', 'evil.com\n  - service: x', '10.0.0.1', "a'.com", '-a.com']) {
    assert.equal(cleanHostname(bad), null, bad);
  }
  assert.equal(cleanTunnelName('My-Tunnel'), 'my-tunnel');
  assert.equal(cleanTunnelName('--config=/etc/x'), null);
  assert.deepEqual(parseTunnelList('[{"id":"a","name":"b","deleted_at":"0001-01-01T00:00:00Z"},{"id":"c","name":"d","deleted_at":"2026-01-01T00:00:00Z"}]'), [{ id: 'a', name: 'b' }]);
  assert.deepEqual(parseTunnelList('null'), []);
  assert.match(tunnelConfig('i', "/Users/o'neil/x.json", 'a.example.com', 8787), /'\/Users\/o''neil\/x\.json'/);
});

test('what setup chose is used by the app, environment settings win, and damage is reported', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(loadConfig({ SHOUTFETTI_DATA: dir }).origin, 'http://localhost:8787');
  writeFileSync(join(dir, 'config.json'), '{"origin":"https://desk.example.com","port":9100}');
  const chosen = loadConfig({ SHOUTFETTI_DATA: dir });
  assert.deepEqual([chosen.origin, chosen.port, chosen.rpID], ['https://desk.example.com', 9100, 'desk.example.com']);
  assert.equal(loadConfig({ SHOUTFETTI_DATA: dir, SHOUTFETTI_ORIGIN: 'http://localhost:1', SHOUTFETTI_PORT: '1' }).origin, 'http://localhost:1');
  writeFileSync(join(dir, 'config.json'), '{"origin":');
  assert.throws(() => loadConfig({ SHOUTFETTI_DATA: dir }), /damaged/);
});

async function twilioWorld(t: TestContext) {
  const carrier = await startFakeTwilio();
  const db = openDb(':memory:');
  const box = new SecretBox(randomBytes(32));
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent', SHOUTFETTI_TWILIO_API: carrier.origin });
  const ctx = makeContext(db, config, box, receive);
  t.after(async () => {
    db.close();
    await carrier.close();
  });
  const save = (number = FAKE.number) => saveCredentials(db, box, { accountSid: FAKE.accountSid, authToken: FAKE.authToken, number }, 't');
  return { carrier, db, box, config, ctx, save };
}

test('numbers are listed from typed details, and a saved token is only used for its own account', async (t) => {
  const w = await twilioWorld(t);
  const found = await findNumbers(w.ctx, { accountSid: FAKE.accountSid, authToken: FAKE.authToken });
  assert.deepEqual(found.map((n) => [n.number, n.mms]), [['+12025550199', true], ['+12025550198', false]]);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM texting').get()!.n, 0, 'listing saves nothing');
  await assert.rejects(findNumbers(w.ctx, { accountSid: FAKE.accountSid }), /Auth Token/);
  w.save();
  assert.equal((await findNumbers(w.ctx, { accountSid: FAKE.accountSid })).length, 2);
  const before = w.carrier.state.requests;
  await assert.rejects(findNumbers(w.ctx, { accountSid: `AC${'f'.repeat(32)}` }), /Auth Token/);
  assert.equal(w.carrier.state.requests, before, 'the saved token is not sent for another account');
});

test('connecting incoming texts never replaces another address unseen', async (t) => {
  const w = await twilioWorld(t);
  w.save('+12025550198');
  const state = await webhookState(w.ctx);
  assert.equal(state.current, 'https://other.example/incoming');
  assert.equal(state.target, `${w.config.origin}/hooks/twilio/inbound`);
  assert.equal(state.connected, false);
  for (const replacing of [undefined, '', 'https://guess.example']) {
    await assert.rejects(connectWebhook(w.ctx, replacing, 't'), /changed/);
  }
  assert.equal(w.carrier.state.webhookChanges.length, 0);
  assert.equal((await connectWebhook(w.ctx, state.current, 't')).connected, true);
  assert.deepEqual(w.carrier.state.webhookChanges, [{ sid: `PN${'2'.repeat(32)}`, form: { SmsUrl: state.target, SmsMethod: 'POST' } }], 'only this number, and nothing else on it');
  await connectWebhook(w.ctx, 'anything', 't');
  assert.equal(w.carrier.state.webhookChanges.length, 1, 'already connected: nothing to change');
});

test('connecting is refused when it could not work', async (t) => {
  const w = await twilioWorld(t);
  w.save();
  w.carrier.state.numbers[0]!.sms_application_sid = `AP${'1'.repeat(32)}`;
  assert.match((await webhookState(w.ctx)).blocked, /application/);
  await assert.rejects(connectWebhook(w.ctx, '', 't'), /application/);
  w.carrier.state.numbers[0]!.sms_application_sid = null;
  // Pointed at real Twilio, a localhost address could never receive anything.
  const real = { ...w.ctx, config: { ...w.config, simulated: false } };
  await assert.rejects(connectWebhook(real, '', 't'), /public https/);
  w.save('+12025550111');
  await assert.rejects(webhookState(w.ctx), /not on this Twilio account/);
  assert.equal(w.carrier.state.webhookChanges.length, 0);
});

test('the wizard keeps its place without becoming a business setting, and only a signed-in person can use it', async (t) => {
  const w = await twilioWorld(t);
  assert.deepEqual(wizardState(w.db), { finished: false, step: 'welcome', uses: ['social', 'email', 'texting'] });
  saveWizard(w.db, { step: 'email', uses: ['email', 'nonsense' as never] }, 't');
  assert.deepEqual(wizardState(w.db), { finished: false, step: 'email', uses: ['email'] });
  assert.deepEqual(stepsFor(['email']), ['welcome', 'business', 'contacts', 'email', 'done']);
  assert.throws(() => saveWizard(w.db, { step: 'hack' as never }, 't'));
  saveSettings(w.db, { businessName: 'Test Co' }, 't');
  assert.ok(!('wizard' in getSettings(w.db)));
  assert.equal(wizardState(w.db).step, 'email', 'saving business settings keeps the place');

  const app = createApp(w.db, w.config, w.box, w.ctx);
  const { token } = createToken(w.db, { name: 'all', scopes: ['read', 'edit', 'send'] });
  const headers = { host: new URL(w.config.origin).host, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  for (const [path, method] of [['/api/wizard', 'GET'], ['/api/wizard', 'PUT'], ['/api/texting/numbers', 'POST'], ['/api/texting/webhook', 'GET'], ['/api/texting/webhook', 'POST']] as const) {
    const response = await app.request(path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify({ accountSid: FAKE.accountSid, authToken: FAKE.authToken }) });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
  assert.equal(w.carrier.state.requests, 0);
});

test('only this installation’s own address is ever checked', async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(String(url));
    return new Response('ok');
  });
  const base = loadConfig({ SHOUTFETTI_DATA: '/nonexistent' });
  assert.deepEqual(await addressStatus(base, true), { origin: base.origin, public: false, reachable: null });
  const open = { ...base, origin: 'https://desk.example.com', publicOrigin: 'https://desk.example.com' };
  assert.equal((await addressStatus(open, false)).reachable, null);
  assert.equal((await addressStatus(open, true)).reachable, true);
  assert.deepEqual(asked, ['https://desk.example.com/healthz']);
});

test('setup: Worker names, addresses and Cloudflare’s output are read carefully', () => {
  assert.equal(cleanWorkerName(' My-Shop '), 'my-shop');
  assert.equal(cleanWorkerName('bad name'), null);
  assert.equal(cleanWorkerName('-x'), null);
  assert.equal(cleanWorkerAddress('shoutfetti.a.workers.dev/join'), 'https://shoutfetti.a.workers.dev');
  assert.equal(cleanWorkerAddress('http://x.example.com'), null, 'only https');
  assert.equal(cleanWorkerAddress('nonsense'), null);
  const report = `${JSON.stringify({ type: 'wrangler-session', version: 1 })}\nnot json\n${JSON.stringify({ type: 'deploy', targets: ['https://a.b.workers.dev'] })}\n`;
  assert.equal(deployedAddress(report, null), 'https://a.b.workers.dev');
  assert.equal(deployedAddress(report, 'join.example.com'), 'https://join.example.com');
  assert.equal(deployedAddress('', null), null);
});

test('migrating: an existing install moves to a Worker and keeps its own address, data and passkeys', async () => {
  const c = computer({ answers: ['', '1', 'y'], files: { [`${WORKER}/config.json`]: '{"origin":"https://desk.example.com","port":9000}' } });
  const done = await runMigrate(c.system);
  assert.deepEqual(config(c), { origin: 'https://desk.example.com', port: 9000, edge: { url: 'https://shoutfetti.ana.workers.dev', name: 'shoutfetti' } });
  assert.ok(!c.ran.includes('npm run build') && !c.ran.some((l) => l.includes('cloudflared')), 'nothing else is touched');
  assert.ok(c.ran.includes('install server on 9000'), 'the background service is restarted');
  assert.equal(done.restarted, true);
  assert.equal(c.disk.get(`${WORKER}/edge.key`), 'KEYKEYKEY\n');
  assert.match(c.text(), /Connect incoming texts/);
  assert.match(c.text(), /keep working only while that address stays up/);
});

test('migrating: an install on this computer only, declining the restart, and no data at all', async () => {
  const c = computer({ answers: ['', '1', 'n'], files: { [`${WORKER}/config.json`]: '{"origin":"http://localhost:8795","port":8795}' } });
  const done = await runMigrate(c.system);
  assert.equal(config(c).origin, 'http://localhost:8795');
  assert.equal(done.restarted, false);
  assert.match(c.text(), /Restart Shoutfetti/);
  const none = computer({ answers: [] });
  await assert.rejects(runMigrate(none.system), /No Shoutfetti data was found/);
  assert.equal(none.ran.length, 0, 'nothing is created for a folder that is not an install');
});
