// The hosted edition connects only to public addresses when a customer names the server. A self-hosted install may use any.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { FAKE_HAVEN, startFakeHaven } from '../scripts/fake-haven.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { imapSource } from '../src/server/email/mailbox.ts';
import { saveServer } from '../src/server/email/settings.ts';
import { makeEmailContext, testMailConnection } from '../src/server/email/status.ts';
import { classify } from '../src/server/email/transport.ts';
import { fetchNamed, isPublicAddress, mailTarget, onOwnNetwork, publicAddress, usePublicAddressesOnly } from '../src/server/outbound.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { connectHaven } from '../src/server/social/haven-accounts.ts';
import { HavenAgent } from '../src/server/social/haven.ts';
import { Telnyx } from '../src/server/texting/telnyx.ts';

const PUBLIC = '93.184.216.34';
const NAMES: Record<string, string[]> = {
  'mail.example.com': [PUBLIC], 'both.example.com': ['2606:2800:220:1::1', PUBLIC], 'agent.example.com': [PUBLIC],
  'inside.example.com': ['192.168.1.5'], 'mixed.example.com': [PUBLIC, '10.0.0.7'], 'empty.example.com': [],
};

/** The hosted edition's rule, with a pretend name service. Returns the names that were looked up. */
function hosted(t: TestContext): string[] {
  const asked: string[] = [];
  usePublicAddressesOnly(true, async (host) => {
    asked.push(host);
    if (!NAMES[host]) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    return NAMES[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  });
  t.after(() => usePublicAddressesOnly(false));
  return asked;
}

/** Sends every https request to a plain server on this computer, and keeps what was asked for. */
function through(t: TestContext, port: number): https.RequestOptions[] {
  const seen: https.RequestOptions[] = [];
  const mock = t.mock.method(https, 'request', ((o: https.RequestOptions, answer: (r: http.IncomingMessage) => void) => {
    seen.push(o);
    return http.request({ method: o.method, path: o.path, headers: o.headers, signal: o.signal, host: '127.0.0.1', port, agent: false }, answer);
  }) as typeof https.request);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return seen;
}

test('only addresses out on the internet are public', () => {
  for (const address of [PUBLIC, '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.192', '192.168.0.1', '198.18.0.1', '224.0.0.1', '239.1.1.1', '255.255.255.255',
    '::', '::1', '::ffff:10.0.0.1', '::ffff:93.184.216.34', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::a00:1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2002:7f00:1::', '2001::1', '2001:db8::1',
    '', 'localhost', '127.1', '0x7f000001', '2130706433',
  ]) assert.equal(isPublicAddress(address), false, address);
});

test('a name is looked up once, and is refused if any of its addresses is not public', async (t) => {
  const asked = hosted(t);
  assert.equal(await publicAddress('mail.example.com'), PUBLIC);
  assert.equal(await publicAddress('both.example.com'), PUBLIC, 'IPv4 first');
  assert.deepEqual(asked, ['mail.example.com', 'both.example.com']);
  for (const host of ['inside.example.com', 'mixed.example.com', 'empty.example.com', '127.0.0.1', '[::1]', '::ffff:192.168.0.1']) await assert.rejects(publicAddress(host), /cannot be used/, host);
});

test('a mail server is reached at the address that was checked, under its own name, and only on a mail port', async (t) => {
  hosted(t);
  assert.deepEqual(await mailTarget('smtp', { host: 'mail.example.com', port: 587 }), { host: PUBLIC, servername: 'mail.example.com' });
  assert.deepEqual(await mailTarget('imap', { host: PUBLIC, port: 993 }), { host: PUBLIC });
  await assert.rejects(mailTarget('smtp', { host: 'mail.example.com', port: 22 }), /cannot be used/);
  await assert.rejects(mailTarget('imap', { host: 'mail.example.com', port: 587 }), /cannot be used/);
});

test('a self-hosted install may use a server at home, on any port', async () => {
  assert.deepEqual(await mailTarget('smtp', { host: '192.168.1.5', port: 1025 }), { host: '192.168.1.5' });
  const haven = await startFakeHaven();
  try {
    assert.equal((await new HavenAgent(haven.origin, FAKE_HAVEN.token).circles()).length, 2);
  } finally {
    await haven.close();
  }
});

test('the hosted edition gives one answer for every mail server it cannot use', async (t) => {
  hosted(t);
  const db = openDb(':memory:');
  t.after(() => db.close());
  const box = new SecretBox(randomBytes(32));
  const ctx = makeEmailContext(db, loadConfig({ SHOUTFETTI_DATA: '/nonexistent' }), box);
  const save = (which: 'smtp' | 'imap', host: string, port: number) => saveServer(db, box, which, { host, port, security: 'tls', username: 'u', password: 'p' }, 't');
  assert.throws(() => save('smtp', 'mail.example.com', 8080), /usual mail ports: 25 · 465/);
  const answers = new Set<string>();
  for (const host of ['127.0.0.1', '169.254.169.254', 'nas.local']) assert.throws(() => save('smtp', host, 465), /Enter the server name/);
  for (const host of ['inside.example.com', 'mixed.example.com', 'unknown.example.com']) {
    save('smtp', host, 465);
    await testMailConnection(ctx, 't').catch((error: Error) => answers.add(error.message));
    save('imap', host, 993);
    await imapSource({ host, port: 993, security: 'tls', username: 'u', password: 'p', folder: 'INBOX' }).fetch(null, 0).catch((error: Error) => answers.add(`Sending: ${error.message}`));
  }
  assert.equal(answers.size, 1, [...answers].join('\n'));
  assert.match([...answers][0]!, /could not be reached or did not accept the sign-in/);
  // What the server said is not passed on either.
  for (const error of [{ code: 'EAUTH', message: 'words from the server' }, { code: 'ESOCKET', message: 'words from the server' }, { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.1:25' }]) {
    assert.doesNotMatch(classify(error).message, /words|10\.0/);
  }
});

test('a Haven agent and a texted picture are fetched from the checked address only', async (t) => {
  hosted(t);
  const haven = await startFakeHaven();
  t.after(() => haven.close());
  const seen = through(t, Number(new URL(haven.origin).port));
  const db = openDb(':memory:');
  t.after(() => db.close());
  const box = new SecretBox(randomBytes(32));
  await connectHaven(db, box, { url: 'https://agent.example.com:8443', token: FAKE_HAVEN.token }, 't');
  assert.deepEqual(seen.map((o) => [o.host, Number(o.port), o.servername, (o.headers as Record<string, string>).host]), Array(2).fill([PUBLIC, 8443, 'agent.example.com', 'agent.example.com:8443']));
  // A post with a file arrives whole.
  const agent = new HavenAgent('https://agent.example.com', FAKE_HAVEN.token);
  await agent.post('default', 'k1', { text: 'Hello', file: { path: import.meta.filename, name: 'a.png', mime: 'image/png' } });
  assert.equal(haven.state.posts[0]!.text, 'Hello');
  assert.ok(haven.state.posts[0]!.media > 1000);
  const before = seen.length;
  for (const url of ['https://inside.example.com', 'https://127.0.0.1', 'http://127.0.0.1:8080', 'https://[::1]']) await assert.rejects(connectHaven(db, box, { url, token: FAKE_HAVEN.token }, 't'), /could not be reached/, url);
  const telnyx = new Telnyx({ apiKey: 'k', number: '+15125550100' } as never, 'https://api.telnyx.com');
  for (const url of ['http://127.0.0.1/a.jpg', 'http://localhost/a.jpg', 'https://mixed.example.com/a.jpg']) assert.equal(await telnyx.media(url, 1e6), null);
  assert.equal(seen.length, before, 'nothing was connected to');
});

test('each step of a redirect is checked too, and carries no sign-in with it', async (t) => {
  hosted(t);
  let to = 'https://mail.example.com/file';
  const server = http.createServer((request, response) => {
    if (request.url === '/file') return void response.end(`file ${request.headers.authorization ?? 'none'}`);
    response.writeHead(302, { location: to }).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const seen = through(t, (server.address() as AddressInfo).port);
  const headers = { authorization: 'Bearer secret' };
  assert.equal(await (await fetchNamed('https://agent.example.com/', { headers })).text(), 'file none');
  await assert.rejects(fetchNamed('https://agent.example.com/', { redirect: 'error' }));
  for (to of ['https://inside.example.com/', 'http://agent.example.com/file', 'https://10.0.0.1/', 'https://agent.example.com/again']) await assert.rejects(fetchNamed('https://agent.example.com/'), to);
  assert.ok(seen.every((o) => o.host === PUBLIC));
});

test('an operator\'s own workspace reaches its own network, and the rule is back afterwards', async (t) => {
  hosted(t);
  t.after(() => onOwnNetwork(false));
  await assert.rejects(mailTarget('smtp', { host: '192.168.1.5', port: 587 }));
  onOwnNetwork(true);
  assert.deepEqual(await mailTarget('smtp', { host: '192.168.1.5', port: 2500 }), { host: '192.168.1.5' });
  onOwnNetwork(false);
  await assert.rejects(mailTarget('smtp', { host: '192.168.1.5', port: 587 }));
});
