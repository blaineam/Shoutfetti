// The operator's view takes two steps: the emailed link, then a passkey.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PAGE_JS } from '../src/server/managed/controlplane/assets.ts';
import { harness, HOST, ORIGIN } from './managed-cp-harness.ts';
import { SoftPasskey } from './soft-passkey.ts';

const OP = 'op@example.com';
const AT = '/cp/admin/api/passkey';

async function world(t: TestContext, extra: Record<string, string> = {}) {
  const h = await harness(t, extra);
  const linked = async (email = OP) => {
    const jar = h.jar();
    const before = h.mail.sent.length;
    await h.req('/cp/admin/api/login', { method: 'POST', body: { email } });
    await h.wait(() => h.mail.sent.length > before);
    assert.equal((await h.req('/cp/admin/api/redeem', { method: 'POST', jar, body: { token: h.mail.tokenFor(email) } })).status, 200);
    return jar;
  };
  type Jar = Awaited<ReturnType<typeof linked>>;
  const post = (path: string, jar: Jar, body: unknown = {}, headers: Record<string, string> = {}) => h.req(`${AT}${path}`, { method: 'POST', jar, body, headers });
  const ask = async (kind: 'login' | 'register', jar: Jar, body: unknown = {}) => await (await post(`/${kind}/options`, jar, body)).json() as { challenge: string; allowCredentials?: unknown[] };
  const opens = async (jar: Jar) => (await h.req('/cp/admin/api/overview', { jar })).status === 200;
  const page = async (jar: Jar) => (await h.req('/cp/admin', { jar, headers: { accept: 'text/html' } })).text();
  return { ...h, linked, post, ask, opens, page };
}

test('the emailed link alone opens only the passkey step, and the first passkey needs the code from the log', async (t) => {
  const h = await world(t);
  const op = await h.linked();
  assert.equal(await h.opens(op), false);
  assert.match(await h.page(op), /data-passkey="register"/);
  assert.ok(!(await h.page(op)).includes('data-admin'));
  assert.equal((await h.post('/register/options', op, {})).status, 403, 'no code was made yet');
  const code = h.cp.passkeys.newCode();
  assert.equal((await h.post('/register/options', op, { code: 'AAAA-AAAA-AAAA' })).status, 403);
  const key = new SoftPasskey(ORIGIN);
  assert.equal((await h.post('/register/verify', op, { response: key.create({ challenge: 'made-up' }) })).status, 400, 'nothing was asked');
  assert.equal((await h.post('/register/verify', op, { response: key.create(await h.ask('register', op, { code: code.toLowerCase().replaceAll('-', ' ') })) })).status, 200);
  assert.equal(await h.opens(op), true);
  assert.match(await h.page(op), /data-admin/);
  // The code worked once.
  assert.equal((await h.post('/register/options', await h.linked(), { code })).status, 403);
  assert.deepEqual(h.cp.auditLog().map((e) => (e as { action: string }).action).filter((a) => a.startsWith('admin.')).sort(), ['admin.passkey.add', 'admin.sign-in', 'admin.sign-in']);
});

test('signing in again takes the passkey: this one, for this operator, at this address, once', async (t) => {
  const h = await world(t, { SHOUTFETTI_CP_OPERATORS: `${OP},second@example.com` });
  const key = await h.passkey(await h.linked());
  const op = await h.linked();
  assert.match(await h.page(op), /data-passkey="login"/);
  assert.equal(await h.opens(op), false);
  assert.equal((await h.ask('login', op)).allowCredentials?.length, 1);
  const refused = async (answer: (o: { challenge: string }) => unknown, why: string) => {
    assert.equal((await h.post('/login/verify', op, { response: answer(await h.ask('login', op)) })).status, 401, why);
    assert.equal(await h.opens(op), false, why);
  };
  await refused((o) => new SoftPasskey(ORIGIN).get(o), 'a passkey nobody added');
  await refused((o) => ({ ...new SoftPasskey(ORIGIN).get(o), id: key.id.toString('base64url'), rawId: key.id.toString('base64url') }), 'another key under its name');
  await refused(() => key.get({ challenge: 'another-challenge' }), 'an answer to another question');
  // A second operator's own link does not make the first one's passkey theirs.
  const second = await h.linked('second@example.com');
  assert.equal((await h.post('/login/verify', second, { response: key.get(await h.ask('login', second)) })).status, 401);
  const answer = key.get(await h.ask('login', op));
  assert.equal((await h.post('/login/verify', op, { response: answer }, { origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await h.post('/login/verify', op, { response: answer })).status, 200);
  assert.equal(await h.opens(op), true);
  assert.equal((await h.post('/login/verify', op, { response: answer })).status, 400, 'an answer works once');
});

test('a signed-in operator adds another passkey without a code; one who lost theirs needs a new code', async (t) => {
  const h = await world(t);
  const op = await h.linked();
  await h.passkey(op);
  const spare = new SoftPasskey(ORIGIN);
  assert.equal((await h.post('/register/verify', op, { response: spare.create(await h.ask('register', op)) })).status, 200);
  const again = await h.linked();
  assert.equal((await h.post('/register/options', again, {})).status, 403);
  assert.equal((await h.post('/login/verify', again, { response: spare.get(await h.ask('login', again)) })).status, 200);
  await h.passkey(await h.linked());
  assert.equal(Number(h.db.prepare('SELECT count(*) AS n FROM cp_passkeys').get()!.n), 3);
});

test('the code is printed while an operator has no passkey, or when asked for', async (t) => {
  const h = await world(t);
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => void lines.push(line));
  const codes = () => lines.filter((l) => /^Operator setup code: \w{4}-\w{4}-\w{4}$/.test(l)).length;
  h.cp.showOperatorCode();
  assert.equal(codes(), 1);
  await h.passkey(await h.linked());
  h.cp.showOperatorCode();
  assert.equal(codes(), 1);
  h.cp.showOperatorCode(true);
  assert.equal(codes(), 2);
});

test('the page itself asks the browser for the passkey and passes its answer on', async (t) => {
  const h = await world(t);
  const op = await h.linked();
  const key = new SoftPasskey(ORIGIN);
  const raw = (text: string) => new Uint8Array(Buffer.from(text, 'base64url')).buffer;
  /** The browser's side: buffers in, buffers out. */
  const credential = (how: 'create' | 'get') => async ({ publicKey }: { publicKey: { challenge: Uint8Array; user?: { id: Uint8Array }; allowCredentials?: Array<{ id: Uint8Array }> } }) => {
    if (how === 'create') assert.equal(publicKey.user!.id.length, 32);
    else assert.deepEqual(publicKey.allowCredentials!.map((c) => Buffer.from(c.id)), [key.id]);
    const made = key[how]({ challenge: Buffer.from(publicKey.challenge).toString('base64url') });
    const { transports, ...parts } = made.response as Record<string, string>;
    return { id: made.id, rawId: raw(made.rawId), type: made.type, response: { ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, raw(v)])), getTransports: () => transports } };
  };
  const press = async (jar: typeof op, kind: 'register' | 'login', code?: string) => {
    let submit = async (_: unknown) => {};
    const box = { textContent: '', className: '' };
    const form = {
      dataset: { passkey: kind }, elements: code ? { code: { value: code } } : {}, addEventListener: (_: string, f: typeof submit) => { submit = f; },
      querySelector: (q: string) => (q === '.msg' ? box : { setAttribute() {}, removeAttribute() {} }),
    };
    const went: string[] = [];
    runInNewContext(PAGE_JS, {
      document: { body: { dataset: {} }, querySelector: () => null, querySelectorAll: (q: string) => (q === 'form[data-passkey]' ? [form] : []) },
      navigator: { credentials: { create: credential('create'), get: credential('get') } }, location: { assign: (to: string) => went.push(to) }, btoa, atob, Uint8Array,
      fetch: (path: string, o: { method: string; body: string }) => h.req(path, { method: o.method, jar, body: JSON.parse(o.body) }),
    });
    await submit({ preventDefault() {} });
    return went[0] ?? box.textContent;
  };
  assert.match(await press(op, 'register', 'wrong'), /That code is not valid/);
  assert.equal(await press(op, 'register', h.cp.passkeys.newCode()), '/cp/admin');
  assert.equal(await h.opens(op), true);
  const next = await h.linked();
  assert.equal(await press(next, 'login'), '/cp/admin');
  assert.equal(await h.opens(next), true);
});

test('customers sign in as before, with the link alone', async (t) => {
  const h = await world(t);
  const jar = await h.signUp('a@example.com', { setup: false });
  assert.equal((await h.req('/cp/api/me', { jar })).status, 200);
  assert.equal((await h.req(`${AT}/register/options`, { method: 'POST', jar, host: HOST, body: { code: h.cp.passkeys.newCode() } })).status, 401);
});
