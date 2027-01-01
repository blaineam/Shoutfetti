// Approval-only sign-up: anyone can ask, nothing is made until an operator says yes. The review link decides only on a press (a POST),
// a decline is silent and blocks asking again, a revoke pauses and keeps everything, and nobody who already had an account is touched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCpConfig } from '../src/server/managed/controlplane/config.ts';
import { openCpDb } from '../src/server/managed/controlplane/db.ts';
import { harness } from './managed-cp-harness.ts';

type H = Awaited<ReturnType<typeof harness>>;
const APPROVAL = { SHOUTFETTI_CP_SIGNUP: 'approval', SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' };
let n = 0;
const nextIp = () => `203.0.113.${(++n % 250) + 1}`;
const sentTo = (h: H, to: string) => h.mail.sent.filter((m) => m.to === to);

/** A visitor asks to join and opens the emailed link: what the redeem call answered. */
async function ask(h: H, email: string, ip = nextIp()) {
  const before = sentTo(h, email).length;
  const r = await h.req('/cp/api/login', { method: 'POST', body: { email, acceptTerms: true }, headers: { 'cf-connecting-ip': ip } });
  assert.equal(r.status, 200);
  await h.wait(() => sentTo(h, email).length > before, 400);
  return { asked: r, linked: sentTo(h, email).length > before };
}
async function redeem(h: H, email: string) {
  const jar = h.jar();
  const res = await h.req('/cp/api/redeem', { method: 'POST', jar, body: { token: h.mail.tokenFor(email) } });
  return { res, jar, body: await res.json() as Record<string, unknown> };
}
const account = (h: H, email: string) => h.db.prepare('SELECT id, approval FROM cp_accounts WHERE email = ?').get(email) as { id: number; approval: string } | undefined;
const workspaces = (h: H, accountId: number) => Number((h.db.prepare("SELECT count(*) AS n FROM cp_workspaces WHERE account_id = ?").get(accountId) as { n: number }).n);
const reviewToken = (h: H) => /review#([\w-]+)/.exec([...h.mail.sent].reverse().find((m) => m.to === 'op@example.com' && /review#/.test(m.text))!.text)![1]!;
async function operator(h: H) {
  const jar = h.jar();
  await h.req('/cp/admin/api/login', { method: 'POST', body: { email: 'op@example.com' } });
  await h.wait(() => h.mail.tokenFor('op@example.com') !== null);
  const r = await h.req('/cp/admin/api/redeem', { method: 'POST', jar, body: { token: h.mail.tokenFor('op@example.com') } });
  assert.equal(r.status, 200);
  await h.passkey(jar);
  return jar;
}

test('the config reads approval as its own sign-up mode and anything unknown as closed', () => {
  const base = { SHOUTFETTI_MODE: 'managed', SHOUTFETTI_CP_ORIGIN: 'https://x.example', SHOUTFETTI_MANAGED_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), SHOUTFETTI_MANAGED_ROOT: '/tmp/x' };
  assert.equal(loadCpConfig({ ...base, SHOUTFETTI_CP_SIGNUP: 'approval' }).signup, 'approval');
  assert.equal(loadCpConfig({ ...base, SHOUTFETTI_CP_SIGNUP: 'open' }).signup, 'open');
  assert.equal(loadCpConfig({ ...base, SHOUTFETTI_CP_SIGNUP: 'wide-open' }).signup, 'closed');
  assert.equal(loadCpConfig(base).signup, 'closed');
});

test('a request makes a pending account and nothing else: no session, no workspace, no process, no plan; the requester and the operators are mailed', async (t) => {
  const h = await harness(t, APPROVAL);
  assert.equal((await ask(h, 'new@example.com')).linked, true, 'the address is verified first, with the normal link');
  const { res, body } = await redeem(h, 'new@example.com');
  assert.equal(res.status, 200);
  assert.deepEqual(body, { ok: true, pending: true });
  assert.equal(res.headers.get('set-cookie'), null, 'no session');
  const a = account(h, 'new@example.com')!;
  assert.equal(a.approval, 'pending');
  assert.equal(workspaces(h, a.id), 0);
  assert.equal(Number((h.db.prepare("SELECT count(*) AS n FROM cp_sessions WHERE account_id = ?").get(a.id) as { n: number }).n), 0);
  assert.equal(h.cp.tenantOfSession(undefined), null);
  assert.equal(h.cp.tenantOfToken('sfc_nothing'), null);
  await h.wait(() => sentTo(h, 'op@example.com').some((m) => /review#/.test(m.text)));
  const confirmation = sentTo(h, 'new@example.com').find((m) => /received your Shoutfetti request/.test(m.subject))!;
  assert.ok(confirmation, 'the requester is told it arrived');
  assert.match(confirmation.text, /Thanks for asking for a Shoutfetti account\. Each request is approved by hand while we test the service/, 'the same words as Lightpost\'s');
  assert.match(confirmation.text, /cannot say how long/);
  assert.doesNotMatch(confirmation.text, /#/, 'no link and no token for someone who is not approved');
  assert.equal(confirmation.text, 'Thanks for asking for a Shoutfetti account. Each request is approved by hand while we test the service, and nothing is available until yours is. We will email you here when it is approved, and we cannot say how long that will take.', 'exactly Lightpost\'s text, nothing added');
  const notice = sentTo(h, 'op@example.com').find((m) => /review#/.test(m.text))!;
  assert.match(notice.text, /new@example\.com/);
  assert.match(notice.text, /\/cp\/admin\/review#/);
  assert.equal(h.cp.overview().length, 0, 'there is nothing to run or bill for them');
  // The sign-in page is the same page whatever the mode says about the answer.
  assert.equal((await h.req('/join', { headers: { accept: 'text/html' } })).status, 200);
});

test('the request form answers the same for new, waiting, declined and approved addresses, and only an approved one is mailed a link', async (t) => {
  const h = await harness(t, APPROVAL);
  await ask(h, 'wait@example.com'); await redeem(h, 'wait@example.com');
  await ask(h, 'no@example.com'); await redeem(h, 'no@example.com');
  h.cp.reject(account(h, 'no@example.com')!.id, 'not a fit', 'op@example.com');
  await ask(h, 'in@example.com'); await redeem(h, 'in@example.com');
  await h.cp.approve(account(h, 'in@example.com')!.id, 'op@example.com');
  const answers: string[] = [];
  const mailed: Record<string, boolean> = {};
  for (const email of ['brand-new@example.com', 'wait@example.com', 'no@example.com', 'in@example.com']) {
    const before = h.mail.sent.length;
    const r = await h.req('/cp/api/login', { method: 'POST', body: { email, acceptTerms: true }, headers: { 'cf-connecting-ip': nextIp() } });
    answers.push(`${r.status} ${await r.text()}`);
    await h.wait(() => h.mail.sent.length > before, 150);
    mailed[email] = h.mail.sent.slice(before).some((m) => m.to === email);
  }
  assert.equal(new Set(answers).size, 1, 'one answer for all of them');
  assert.deepEqual(mailed, { 'brand-new@example.com': true, 'wait@example.com': false, 'no@example.com': false, 'in@example.com': true });
  // A declined address cannot start over, and a waiting one cannot make a second account.
  assert.equal(account(h, 'no@example.com')!.approval, 'rejected');
  assert.equal(Number((h.db.prepare("SELECT count(*) AS n FROM cp_accounts WHERE email = 'wait@example.com'").get() as { n: number }).n), 1);
});

test('the review link decides only on a press: opening it changes nothing, one POST decides once, a second use or a wrong token is refused', async (t) => {
  const h = await harness(t, APPROVAL);
  await ask(h, 'new@example.com'); await redeem(h, 'new@example.com');
  await h.wait(() => sentTo(h, 'op@example.com').some((m) => /review#/.test(m.text)));
  const token = reviewToken(h);
  const a = account(h, 'new@example.com')!;
  // A scanner opens the link: the page, then nothing else happens. The token is in the fragment, so it is never even sent.
  const page = await h.req('/cp/admin/review', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.equal(account(h, 'new@example.com')!.approval, 'pending');
  assert.equal(Number((h.db.prepare('SELECT count(*) AS n FROM cp_decisions').get() as { n: number }).n), 1, 'and the link is not used up');
  assert.notEqual((await h.req(`/cp/admin/api/review/decide?decision=approve&token=${token}`)).status, 200, 'no way to decide with a GET');
  assert.equal(account(h, 'new@example.com')!.approval, 'pending');
  const peek = await (await h.req('/cp/admin/api/review/peek', { method: 'POST', body: { token } })).json() as { email: string };
  assert.equal(peek.email, 'new@example.com');
  assert.equal(account(h, 'new@example.com')!.approval, 'pending', 'looking is not deciding');
  assert.equal((await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token: 'wrong', decision: 'approve' } })).status, 410);
  assert.equal((await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token, decision: 'maybe' } })).status, 400);
  const decided = await (await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token, decision: 'approve' } })).json() as { result: string };
  assert.equal(decided.result, 'approved');
  assert.equal(account(h, 'new@example.com')!.approval, 'approved');
  assert.equal(workspaces(h, a.id), 1, 'the workspace is made now');
  assert.equal((await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token, decision: 'reject' } })).status, 410, 'one use');
  assert.equal(account(h, 'new@example.com')!.approval, 'approved');
  // The requester is mailed a sign-in link that works once, for two days, and signs them in.
  await h.wait(() => sentTo(h, 'new@example.com').some((m) => /approved/.test(m.subject)));
  const mail = sentTo(h, 'new@example.com').find((m) => /approved/.test(m.subject))!;
  assert.match(mail.text, /\/cp\/enter#/);
  assert.match(mail.text, /48 hours/);
  assert.match(mail.subject, /Your Shoutfetti account is approved/);
  assert.match(mail.text, /Paid features are completely optional/, 'the optional-support note rides on the mail that opens the service');
  const row = h.db.prepare('SELECT expires_at FROM cp_links ORDER BY rowid DESC LIMIT 1').get() as { expires_at: number };
  assert.ok(row.expires_at - Date.now() > 47 * 3600_000 && row.expires_at - Date.now() < 49 * 3600_000);
  const signedIn = await redeem(h, 'new@example.com');
  assert.equal(signedIn.res.status, 200);
  assert.notEqual(signedIn.body.pending, true);
  assert.equal((await h.req('/cp/api/me', { jar: signedIn.jar })).status, 200);
  assert.equal((await redeem(h, 'new@example.com')).res.status, 410, 'the link worked once');
});

test('declining from the link is silent and final for that address; an old link is dead after a week', async (t) => {
  const h = await harness(t, APPROVAL);
  await ask(h, 'no@example.com'); await redeem(h, 'no@example.com');
  await h.wait(() => sentTo(h, 'op@example.com').some((m) => /review#/.test(m.text)));
  const token = reviewToken(h);
  const before = h.mail.sent.length;
  const d = await (await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token, decision: 'reject' } })).json() as { result: string };
  assert.equal(d.result, 'declined');
  assert.equal(account(h, 'no@example.com')!.approval, 'rejected');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.mail.sent.slice(before).some((m) => m.to === 'no@example.com'), false, 'nobody is told');
  assert.equal((await ask(h, 'no@example.com')).linked, false, 'and the address cannot ask again');
  assert.equal(workspaces(h, account(h, 'no@example.com')!.id), 0);
  // Expiry.
  await ask(h, 'late@example.com'); await redeem(h, 'late@example.com');
  await h.wait(() => sentTo(h, 'op@example.com').filter((m) => /review#/.test(m.text)).length > 1);
  const old = reviewToken(h);
  h.db.prepare('UPDATE cp_decisions SET expires_at = ?').run(Date.now() - 1000); // a week has gone by
  assert.equal((await h.req('/cp/admin/api/review/peek', { method: 'POST', body: { token: old } })).status, 410);
  assert.equal((await h.req('/cp/admin/api/review/decide', { method: 'POST', body: { token: old, decision: 'approve' } })).status, 410);
});

test('operator endpoints: list, approve, decline and revoke need a signed-in operator, give reasons, and are audited; a revoke pauses and deletes nothing', async (t) => {
  const h = await harness(t, APPROVAL);
  const op = await operator(h);
  await ask(h, 'a@example.com'); await redeem(h, 'a@example.com');
  await ask(h, 'b@example.com'); await redeem(h, 'b@example.com');
  const a = account(h, 'a@example.com')!; const b = account(h, 'b@example.com')!;
  assert.equal((await h.req('/cp/admin/api/requests')).status, 401);
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/approve`, { method: 'POST', body: {} })).status, 401);
  const listed = await (await h.req('/cp/admin/api/requests', { jar: op })).json() as Array<{ email: string; approval: string }>;
  assert.deepEqual(listed.map((r) => [r.email, r.approval]).sort(), [['a@example.com', 'pending'], ['b@example.com', 'pending']]);
  assert.equal((await h.req(`/cp/admin/api/accounts/${b.id}/reject`, { method: 'POST', jar: op, body: { reason: '  ' } })).status, 400);
  assert.equal((await h.req(`/cp/admin/api/accounts/${b.id}/reject`, { method: 'POST', jar: op, body: { reason: 'spam' } })).status, 200);
  assert.equal((await h.req('/cp/admin/api/accounts/999/approve', { method: 'POST', jar: op, body: {} })).status, 404);
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/approve`, { method: 'POST', jar: op, body: {} })).status, 200);
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/approve`, { method: 'POST', jar: op, body: {} })).status, 409, 'already approved');
  const ws = Number((h.db.prepare('SELECT id FROM cp_workspaces WHERE account_id = ?').get(a.id) as { id: number }).id);
  const signedIn = await redeem(h, 'a@example.com');
  assert.equal((await h.req('/cp/api/me', { jar: signedIn.jar })).status, 200);
  // Revoke: a reason, then the workspace is suspended, sign-ins end, the rows stay.
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/revoke`, { method: 'POST', jar: op, body: {} })).status, 400);
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/revoke`, { method: 'POST', jar: op, body: { reason: 'abuse' } })).status, 200);
  assert.equal(account(h, 'a@example.com')!.approval, 'revoked');
  assert.equal((await h.req('/cp/api/me', { jar: signedIn.jar })).status, 401, 'their session ended');
  assert.equal((h.db.prepare('SELECT status FROM cp_workspaces WHERE id = ?').get(ws) as { status: string }).status, 'suspended', 'paused, not deleted');
  assert.equal((await ask(h, 'a@example.com')).linked, false, 'no link for a revoked account');
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/revoke`, { method: 'POST', jar: op, body: { reason: 'again' } })).status, 409);
  // Approving again brings it back as it was.
  assert.equal((await h.req(`/cp/admin/api/accounts/${a.id}/approve`, { method: 'POST', jar: op, body: {} })).status, 200);
  assert.equal((h.db.prepare('SELECT status FROM cp_workspaces WHERE id = ?').get(ws) as { status: string }).status, 'active');
  assert.equal(Number((h.db.prepare('SELECT count(*) AS n FROM cp_workspaces WHERE account_id = ?').get(a.id) as { n: number }).n), 1, 'the same workspace, not a new one');
  const actions = h.cp.auditLog().map((r) => (r as { action: string }).action);
  for (const wanted of ['account.request', 'account.reject', 'account.approve', 'account.revoke']) assert.ok(actions.includes(wanted), wanted);
  // The admin page carries the Requests section and the revoke prompt.
  const page = await (await h.req('/cp/admin', { jar: op, headers: { accept: 'text/html' } })).text();
  assert.match(page, /data-requests/);
  assert.match(page, /data-revoke=/);
  const rows = await (await h.req('/cp/admin/api/overview', { jar: op })).json() as Array<{ accountId: number; approval: string }>;
  assert.deepEqual(rows.map((r) => [r.accountId, r.approval]), [[a.id, 'approved']]);
});

test('the licensing poll leaves a revoked account alone (it cannot resume it)', async (t) => {
  let called = 0;
  const licensing = { async ensureAccount(r: string) { return `l-${r}`; }, async entitlement() { called++; return { status: 'active' as const, active: true, plan: 'starter-monthly', tier: 'starter', source: 'stripe', periodEnd: null, period: 'monthly' as const, cancelling: false, manageUrl: null }; }, async checkout() { return 'https://x.example/'; }, async portal() { return 'https://x.example/'; }, async remove() {} };
  const h = await harness(t, { SHOUTFETTI_CP_SIGNUP: 'open', SHOUTFETTI_CP_DEFAULT_PLAN: 'trial', SHOUTFETTI_CP_BILLING_OPEN: '1' }, licensing);
  await h.signUp('a@example.com');
  const id = account(h, 'a@example.com')!.id;
  await h.cp.revoke(id, 'test', 'op@example.com');
  assert.deepEqual(await h.cp.syncLicences(), { checked: 0, paused: 0, resumed: 0 });
  assert.equal(called, 0);
  assert.equal((h.db.prepare('SELECT status FROM cp_workspaces WHERE account_id = ?').get(id) as { status: string }).status, 'suspended');
});

test('limits: a few new requests per address a day, a ceiling on how many can wait, and a burst of notices becomes one digest', async (t) => {
  const h = await harness(t, APPROVAL);
  // Three new addresses from one place in a day; the fourth is quietly dropped.
  const ip = '198.51.100.7';
  const results = [];
  for (let i = 0; i < 4; i++) results.push((await ask(h, `same${i}@example.com`, ip)).linked);
  assert.deepEqual(results, [true, true, true, false]);
  // The ceiling on waiting requests.
  for (let i = 0; i < 200; i++) h.db.prepare("INSERT INTO cp_accounts (email, created_at, terms_at, approval) VALUES (?, 1, 1, 'pending')").run(`fill${i}@example.com`);
  assert.equal((await ask(h, 'late@example.com')).linked, false);
  // Notices: five mails, then one digest an hour, then nothing more.
  const h2 = await harness(t, APPROVAL);
  for (let i = 0; i < 9; i++) { await ask(h2, `u${i}@example.com`); await redeem(h2, `u${i}@example.com`); }
  await h2.wait(() => sentTo(h2, 'op@example.com').length >= 6, 600);
  const ops = sentTo(h2, 'op@example.com');
  assert.equal(ops.filter((m) => /review#/.test(m.text)).length, 5);
  assert.equal(ops.filter((m) => /Several requests/.test(m.subject)).length, 1);
});

test('existing accounts are untouched by the migration, and an older database gains the column as approved', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SIGNUP: 'open', SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' });
  await h.signUp('old@example.com');
  const before = h.db.prepare('SELECT * FROM cp_accounts WHERE email = ?').get('old@example.com') as Record<string, unknown>;
  h.db.exec('DROP TABLE cp_decisions; ALTER TABLE cp_accounts DROP COLUMN approval;');
  const again = openCpDb(h.config.root, h.config.master);
  const after = again.prepare('SELECT * FROM cp_accounts WHERE email = ?').get('old@example.com') as Record<string, unknown>;
  assert.equal(after.approval, 'approved');
  assert.deepEqual({ ...after, approval: undefined }, { ...before, approval: undefined }, 'nothing else about them changed');
  assert.ok(again.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cp_decisions'").get());
  assert.ok(h.cp.tenantOfSession(undefined) === null);
  again.close();
});

test('open mode behaves as before: sign-up makes the account and workspace at once, and approval never enters', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SIGNUP: 'open', SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' });
  const jar = await h.signUp('free@example.com');
  assert.equal(account(h, 'free@example.com')!.approval, 'approved');
  assert.equal((await h.req('/cp/api/me', { jar })).status, 200);
  assert.equal(sentTo(h, 'op@example.com').length, 0, 'no notice to anyone');
});
