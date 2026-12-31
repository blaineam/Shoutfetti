// Hosted: an owner connects Facebook and Instagram to their token line at the network itself, while the workspace stays locked. A fresh
// sign-in goes straight to the send worker's side: no passphrase is asked for, and nothing the workspace holds is opened.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FAKE_INSTAGRAM, FAKE_META, IG_USER, PAGE, startFakeMeta } from '../scripts/fake-meta.ts';
import { askLine, type LineAnswer } from '../src/server/managed/linedoor.ts';
import { TokenLine } from '../src/server/managed/sendline.ts';
import { type Standing, STANDING, STANDING_ID } from '../src/server/managed/sendpost.ts';
import { createSendKey, readSendPrivateKey, seal, SendWorker } from '../src/server/managed/sendqueue.ts';
import { postRunner } from '../src/server/managed/sendrun.ts';
import { harness, HOST, ORIGIN } from './managed-cp-harness.ts';

const SHARED = { meta: FAKE_META.appId, instagram: FAKE_INSTAGRAM.appId };
const NINE = Date.parse('2027-01-12T17:00:00Z');

/** A control plane with the service's own Meta apps, one owner whose workspace has never been opened, and the send worker's side, all real. */
async function world(t: TestContext) {
  const meta = await startFakeMeta();
  const keys = mkdtempSync(join(tmpdir(), 'sf-lineacc-'));
  const keyFile = join(keys, 'send.key');
  const publicKey = createSendKey(keyFile);
  const workerKey = randomBytes(32);
  writeFileSync(join(keys, 'worker.key'), workerKey.toString('base64'));
  writeFileSync(join(keys, 'shared_meta'), JSON.stringify({ clientId: FAKE_META.appId, clientSecret: FAKE_META.appSecret }));
  writeFileSync(join(keys, 'shared_instagram'), JSON.stringify({ clientId: FAKE_INSTAGRAM.appId, clientSecret: FAKE_INSTAGRAM.appSecret }));
  const h = await harness(t, {
    SHOUTFETTI_SEND_PUBLIC_KEY: publicKey, SHOUTFETTI_WORKER_KEY_FILE: join(keys, 'worker.key'), SHOUTFETTI_CP_KEEP_OPEN: 'ann@example.com', SHOUTFETTI_CP_SHARED_DIR: keys,
  }, null, [new RegExp(`^(GET|POST) ${meta.origin}/`)]);
  /** What the control plane answered the worker, to see what it could have read. */
  const passed: string[] = [];
  const broker = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (c) => chunks.push(c));
    request.on('end', async () => {
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([k]) => /^(content-type|x-sf-)/.test(k)).map(([k, v]) => [k, String(v)]));
      const answer = await h.web.fetch(new Request(`http://${HOST}${request.url}`, { method: request.method, headers: { ...headers, host: HOST }, body: Buffer.concat(chunks) }));
      const text = await answer.text();
      passed.push(text);
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(text);
    });
  });
  await new Promise<void>((done) => { broker.listen(0, '127.0.0.1', done); });
  const ann = await h.signUp('ann@example.com', { setup: false });
  const env = { SHOUTFETTI_DATA: keys, SHOUTFETTI_META_API: meta.origin, SHOUTFETTI_ORIGIN: ORIGIN };
  let time = NINE - 21 * 3600_000;
  meta.state.now = time;
  const clock = () => time;
  const store = { out: false };
  const privateKey = readSendPrivateKey(keyFile);
  const url = `http://127.0.0.1:${(broker.address() as AddressInfo).port}`;
  const line = new TokenLine({
    root: h.root, privateKey, workerKey, broker: url, env, clock,
    fetcher: async () => Response.json(store.out ? [{ tag_name: 'v1.2.0', draft: false, prerelease: false, assets: [] }] : []),
  });
  const worker = new SendWorker(h.root, privateKey, postRunner({ privateKey, env, clock, sleep: async () => {}, broker: { url, key: workerKey } }), { clock, expire: false });
  const home = join(h.root, 'sendqueue', '1');
  /** What an open workspace leaves for the worker: here, no account at all. */
  const leave = () => {
    mkdirSync(home, { recursive: true });
    const said: Standing = { v: 1, kind: 'accounts', social: {}, boxKey: randomBytes(32).toString('hex'), config: { origin: ORIGIN, publicOrigin: ORIGIN }, shared: SHARED };
    writeFileSync(join(home, STANDING), JSON.stringify(seal(Buffer.from(publicKey, 'base64'), { ws: 1, dueAt: 0, id: STANDING_ID }, said)));
  };
  leave();
  t.after(async () => {
    broker.close();
    await meta.close();
    rmSync(keys, { recursive: true, force: true });
  });
  /** Something that needs the line to answer meanwhile. */
  const answered = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    void work.finally(() => { done = true; }).catch(() => undefined);
    while (!done) { await line.answer(); await new Promise((r) => setTimeout(r, 10)); }
    return work;
  };
  const token = (method: string, path: string, json: unknown = null): Promise<LineAnswer & { body: any }> =>
    answered(askLine({ home, ws: 1, sendKey: Buffer.from(publicKey, 'base64'), workerKey, waitMs: 20_000 }, { method, path, name: '', actor: 'token', scopes: ['read', 'edit', 'send'], json }));
  const list = async () => (await (await answered(h.req('/cp/api/line', { jar: ann }))).json()) as { accounts: Array<{ name: string; platform: string; added: boolean }>; problem: string };
  /** Presses Connect, says yes at the network, and gives the address it sends the person back to. */
  const press = async (network: string) => {
    const started = await answered(h.req('/cp/api/line/connect', { method: 'POST', jar: ann, body: { network } }));
    assert.equal(started.status, 200, await started.clone().text());
    const at = await fetch(((await started.json()) as { url: string }).url, { redirect: 'manual' });
    const back = new URL(at.headers.get('location')!);
    assert.equal(back.origin, ORIGIN);
    return back.pathname + back.search;
  };
  const run = async (times = 4) => { for (let i = 0; i < times; i++) { await line.tick(); await worker.tick(); time += 1000; meta.state.now = time; } };
  const files = () => readdirSync(join(h.root, 'sendqueue'), { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));
  return { h, meta, ann, line, passed, leave, answered, token, list, press, run, files, store, set: (to: number) => { time = to; meta.state.now = to; } };
}

test('Facebook and Instagram are connected behind the lock, and a campaign goes out on them', async (t) => {
  const w = await world(t);
  assert.deepEqual((await w.list()).accounts, []);
  const back = await w.press('meta');

  // The network sends them back from another site, so the first step carries no cookie, and one from here does.
  const first = await w.h.req(back, { headers: { accept: 'text/html' } });
  assert.match(await first.text(), /http-equiv="refresh".*sfr=1/);
  const landed = await w.answered(w.h.req(`${back}&sfr=1`, { jar: w.ann }));
  assert.equal(landed.status, 302);
  assert.equal(landed.headers.get('location'), '/cp/campaigns');
  const now = await w.list();
  assert.equal(now.problem, '');
  assert.deepEqual(now.accounts.map((a) => [a.name, a.platform, a.added]), [[PAGE.name, 'facebook', true], [`@${PAGE.ig.username}`, 'instagram', true]]);

  // The Instagram account with no Page behind it, and the first two stay.
  assert.equal((await w.answered(w.h.req(await w.press('instagram'), { jar: w.ann }))).status, 302);
  assert.deepEqual((await w.list()).accounts.map((a) => a.name).sort(), [PAGE.name, `@${PAGE.ig.username}`, `@${IG_USER.username}`].sort());

  for (const secret of [PAGE.token, FAKE_META.user, FAKE_INSTAGRAM.long, FAKE_META.appSecret]) {
    assert.ok(!w.files().some((f) => f.includes(secret)), 'nothing is readable in the queue');
  }
  assert.ok(w.passed.length > 0 && !w.passed.some((p) => p.includes(PAGE.token)), 'the control plane never sees a Page’s own token');
  assert.ok(!w.passed.some((p) => p.includes(FAKE_META.appSecret)), 'and the worker never sees the app’s secret');

  // The token can use them now, and that is all it can do with them.
  const seen = (await w.token('GET', '/api/social/accounts')).body as Array<{ id: number; platform: string }>;
  assert.equal(seen.length, 3);
  const page = seen.find((a) => a.platform === 'facebook')!;
  const made = await w.token('POST', '/api/social/releases', {
    app: 'Demo', version: '1.2.0', gates: { github: { store: 'github', id: 'me/demo' } }, hours: [9], timeZone: 'America/Los_Angeles', gapHours: 24,
    posts: [{ key: 'news', name: 'News', platforms: ['github'], afterDays: 0, parts: [{ network: 'facebook', text: 'Demo is out', media: [], account: page.id }] }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await w.token('POST', `/api/social/releases/${made.body.id}/approve`, { digest: made.body.digest })).body.state, 'approved');
  w.store.out = true;
  await w.run();
  assert.equal(w.meta.state.published.length, 0);
  // Facebook holds it for its own time, and is asked a little later whether it is out.
  for (const minutes of [0, 5, 15, 30]) { w.set(NINE + minutes * 60_000 + 1000); await w.run(); }
  const [post] = (await w.token('GET', '/api/social/posts')).body;
  assert.equal(post.state, 'published', JSON.stringify(post));
  assert.deepEqual([...w.meta.state.posts.values()].map((p) => [p.caption, p.scheduledFor]), [['Demo is out', NINE]], 'on the Page once, for that time');
});

test('only the owner in a browser can connect an account, once for each time they ask, and a no is said', async (t) => {
  const w = await world(t);
  const refused = await w.token('POST', '/api/social/connect/start', { network: 'meta' });
  assert.equal(refused.status, 403, 'a token that may do everything else may not do this');
  assert.equal((await w.token('GET', '/api/social/connect')).status, 403);
  assert.equal((await w.h.req('/cp/campaigns')).status, 200, 'the page itself opens from a link');
  assert.equal((await w.h.req('/cp/api/line')).status, 401);
  const bob = await w.h.signUp('bob@example.com', { setup: false });
  assert.equal((await w.h.req('/cp/api/line/connect', { method: 'POST', jar: bob, body: { network: 'meta' } })).status, 403, 'nobody else has a line');

  // Someone else coming back with Ann's address changes nothing for Ann, and does not use it up.
  const back = await w.press('meta');
  await (await w.h.req(back, { jar: bob })).text();
  assert.deepEqual((await w.list()).accounts, []);
  await w.answered(w.h.req(back, { jar: w.ann }));
  assert.equal((await w.list()).accounts.length, 2);
  // Used once, it is no longer the line's, so it goes the way every other return does: to the workspace, which knows nothing of it.
  assert.notEqual((await w.h.req(back, { jar: w.ann })).headers.get('location'), '/cp/campaigns');

  const no = new URL(ORIGIN + (await w.press('meta')));
  const said = await w.h.req(`${no.pathname}?error=access_denied&state=${no.searchParams.get('state')}`, { jar: w.ann });
  assert.equal(said.headers.get('location'), '/cp/campaigns');
  const after = await w.list();
  assert.match(after.problem, /did not give permission/);
  assert.equal(after.accounts.length, 2, 'what was connected stays');

  assert.equal((await w.answered(w.h.req('/cp/api/line/forget', { method: 'POST', jar: w.ann, body: {} }))).status, 200);
  assert.deepEqual((await w.list()).accounts, []);
});

test('once the workspace has been open again, what it left is what counts', async (t) => {
  const w = await world(t);
  await w.answered(w.h.req(await w.press('meta'), { jar: w.ann }));
  assert.equal((await w.list()).accounts.length, 2);
  await new Promise((r) => setTimeout(r, 30));
  w.leave();
  assert.deepEqual((await w.list()).accounts, []);
});
