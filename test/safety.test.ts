import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { createSession, createToken } from '../src/server/auth.ts';
import { createBackup, decryptBackup, keyPath, restoreBackup } from '../src/server/backup.ts';
import { applyBulk, exportContacts, previewBulk } from '../src/server/bulk.ts';
import { planSend, practiceSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { isInUse, takeLock } from '../src/server/lock.ts';
import {
  consentHistory, createContact, deleteContact, editContact, listContacts, seedOptIn, setConsent,
} from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { parseBirthday } from '../src/server/normalize.ts';
import { saveSettings } from '../src/server/settings.ts';

const fresh = () => {
  const db = openDb(':memory:');
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 'test');
  return db;
};
const run = (db: ReturnType<typeof fresh>, kind: Parameters<typeof previewBulk>[1], content: string, extra = {}) => {
  const preview = previewBulk(db, kind, { content, ...extra }, 'test');
  return { preview, ...applyBulk(db, kind, preview.planId, 'test') };
};
const message = { name: 'Hello', parts: [{ type: 'text' as const, text: 'Hello!' }], audience: { tags: [], birthdayMonth: null } };

test('import: dry run changes nothing, and running a file again adds nothing', () => {
  const db = fresh();
  const file = 'First Name,Last Name,Cell,Email,Tags\nAna,Lee,(202) 555-0101,ana@example.com,vip\nBo,Kim,,,\nCy,Ng,12,,\n';
  const preview = previewBulk(db, 'import', { content: file }, 'test');
  assert.deepEqual(preview.counts, { create: 2, fail: 1 });
  assert.equal(listContacts(db).length, 0);
  applyBulk(db, 'import', preview.planId, 'test');
  assert.equal(listContacts(db).length, 2);
  assert.deepEqual(run(db, 'import', file).counts, { skip: 2, fail: 1 });
  assert.equal(listContacts(db).length, 2);
});

test('import cannot opt anyone in, but does honor opted_out', () => {
  const db = fresh();
  run(db, 'import', 'first_name,phone,sms_status,email_status\nAna,2025550101,opted_in,opted_in\nBo,2025550102,Opted Out,\n');
  const [ana, bo] = listContacts(db).sort((a, b) => a.firstName.localeCompare(b.firstName));
  assert.equal(ana!.smsStatus, 'unknown');
  assert.equal(ana!.emailStatus, 'unknown');
  assert.equal(bo!.smsStatus, 'opted_out');
});

test('possible duplicates wait for a person to decide', () => {
  const db = fresh();
  createContact(db, { firstName: 'Ana', lastName: 'Lee', phone: '2025550101' }, 'test');
  const file = 'first_name,last_name,phone\nAna,Lee,2025550199\n';
  assert.deepEqual(run(db, 'import', file).counts, { review: 1 });
  assert.equal(listContacts(db).length, 1);
  assert.deepEqual(run(db, 'import', file, { createRows: [2] }).counts, { done: 1 });
  assert.deepEqual(run(db, 'import', file, { createRows: [2] }).counts, { skip: 1 });
});

test('a preview stops working when data changes, and works only once', () => {
  const db = fresh();
  const file = 'first_name,phone,city\nAna,2025550101,Austin\n';
  const stale = previewBulk(db, 'import', { content: file }, 'test');
  createContact(db, { firstName: 'Ana', phone: '2025550101' }, 'test');
  assert.throws(() => applyBulk(db, 'import', stale.planId, 'test'), /changed/);
  const good = previewBulk(db, 'import', { content: file }, 'test');
  assert.throws(() => applyBulk(db, 'tag', good.planId, 'test'), /expired|used/);
  assert.throws(() => applyBulk(db, 'import', good.planId, 'someone else'), /expired|used/);
  applyBulk(db, 'import', good.planId, 'test');
  assert.throws(() => applyBulk(db, 'import', good.planId, 'test'), /expired|used/);
});

test('text opt-in cannot be set by the operator; email needs proof', () => {
  const db = fresh();
  const c = createContact(db, { firstName: 'Ana', phone: '2025550101', email: 'a@example.com' }, 'test');
  assert.throws(() => setConsent(db, c.id, { channel: 'sms', status: 'opted_in', source: 'x', wording: 'x', evidence: 'x' }, 'test'), /Only the customer/);
  assert.throws(() => setConsent(db, c.id, { channel: 'sms', status: 'pending' }, 'test'));
  assert.throws(() => setConsent(db, c.id, { channel: 'email', status: 'opted_in' }, 'test'), /proof/);
  const done = setConsent(db, c.id, { channel: 'email', status: 'opted_in', source: 'paper form', wording: 'Yes, email me', evidence: 'Binder p.3' }, 'test');
  assert.equal(done.emailStatus, 'opted_in');
  assert.throws(() => db.exec("UPDATE consent_events SET wording = 'edited'"), /cannot be edited/);
});

test('opt-outs survive deletion and re-import, including numbers that were never contacts', () => {
  const db = fresh();
  const c = createContact(db, { firstName: 'Ana', phone: '2025550101' }, 'test');
  setConsent(db, c.id, { channel: 'sms', status: 'opted_out' }, 'test');
  deleteContact(db, c.id, 'test');
  assert.equal(listContacts(db).length, 0);
  assert.equal(createContact(db, { firstName: 'Ana', phone: '2025550101' }, 'test').smsStatus, 'opted_out');
  run(db, 'opt-out', 'phone\n2025550177\n', { channel: 'sms' });
  assert.equal(createContact(db, { firstName: 'Zed', phone: '2025550177' }, 'test').smsStatus, 'opted_out');
});

test('consent belongs to the number it was given for', () => {
  const db = fresh();
  const c = createContact(db, { firstName: 'Ana', phone: '2025550101' }, 'test');
  seedOptIn(db, c.id, 'sms');
  assert.equal(editContact(db, c.id, { ...c, city: 'Austin' }, 'test').smsStatus, 'opted_in');
  assert.equal(editContact(db, c.id, { ...c, phone: '2025550102' }, 'test').smsStatus, 'unknown');
  setConsent(db, c.id, { channel: 'sms', status: 'opted_out' }, 'test');
  assert.equal(editContact(db, c.id, { ...c, phone: '2025550103' }, 'test').smsStatus, 'opted_out');
  assert.ok(consentHistory(db, c.id).length >= 3);
});

test('practice send reaches only opted-in contacts and needs a current plan', () => {
  const db = fresh();
  const yes = createContact(db, { firstName: 'Yes', phone: '2025550101' }, 'test');
  const leaving = createContact(db, { firstName: 'Leaving', phone: '2025550102' }, 'test');
  createContact(db, { firstName: 'Unknown', phone: '2025550103' }, 'test');
  seedOptIn(db, yes.id, 'sms');
  seedOptIn(db, leaving.id, 'sms');
  const campaign = saveCampaign(db, message, 'test');

  const stale = planSend(db, campaign.id, 'test');
  assert.equal(stale.eligibleCount, 2);
  setConsent(db, leaving.id, { channel: 'sms', status: 'opted_out' }, 'test');
  assert.throws(() => practiceSend(db, campaign.id, stale.planId, 'test'), /changed/);

  const edited = planSend(db, campaign.id, 'test');
  saveCampaign(db, { ...message, parts: [{ type: 'text', text: 'Different' }] }, 'test', campaign.id);
  assert.throws(() => practiceSend(db, campaign.id, edited.planId, 'test'), /changed/);

  const plan = planSend(db, campaign.id, 'test');
  assert.deepEqual({ ...practiceSend(db, campaign.id, plan.planId, 'test'), runId: 0 }, { runId: 0, simulated: 1, skipped: 2 });
  assert.throws(() => practiceSend(db, campaign.id, plan.planId, 'test'), /expired|used/);
  assert.match(plan.recipients.find((r) => r.eligible)!.body, /Reply STOP to unsubscribe/);
});

test('without a proper footer nothing can be sent', () => {
  const db = fresh();
  const c = createContact(db, { firstName: 'Yes', phone: '2025550101' }, 'test');
  seedOptIn(db, c.id, 'sms');
  const campaign = saveCampaign(db, message, 'test');
  saveSettings(db, { smsFooter: 'Test Co' }, 'test');
  assert.throws(() => planSend(db, campaign.id, 'test'), /STOP/);
});

test('CSV export neutralizes formulas and re-imports unchanged', () => {
  const db = fresh();
  createContact(db, { firstName: '=HYPERLINK("x")', lastName: 'Lee, "A"', phone: '2025550101', tags: ['vip'] }, 'test');
  const exported = exportContacts(db, 'test');
  assert.match(exported, /"'=HYPERLINK\(""x""\)"/);
  assert.match(exported, /'\+12025550101/);
  assert.deepEqual(run(db, 'import', exported).counts, { skip: 1 });
});

test('bulk tag, delete and vCard import', () => {
  const db = fresh();
  const card = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lee;Ana;;;\r\nitem1.TEL;type=HOME:(202) 555-0190\r\nTEL;type=CELL:(202) 555-0101\r\nBDAY;X-APPLE-OMIT-YEAR=1604:1604-03-04\r\nNOTE:Likes pink\\, gold\r\nEND:VCARD\r\n';
  run(db, 'import', card, { format: 'vcard' });
  const [ana] = listContacts(db);
  assert.equal(ana!.phone, '+12025550101');
  assert.equal(ana!.birthday, '--03-04');
  assert.equal(ana!.notes, 'Likes pink, gold');
  run(db, 'tag', 'phone,add_tags\n2025550101,vip; party\n');
  assert.deepEqual(listContacts(db)[0]!.tags, ['party', 'vip']);
  assert.deepEqual(run(db, 'delete', 'phone\n2025550101\n2025550101\n').counts, { done: 1, skip: 1 });
  assert.equal(listContacts(db).length, 0);
});

test('two rows for one contact cannot undo each other', () => {
  const db = fresh();
  createContact(db, { firstName: 'Ana', phone: '2025550101', email: 'a@example.com' }, 'test');
  const result = run(db, 'import', 'phone,email,city,shade\n2025550101,,Austin,\n,a@example.com,,Rose\n');
  assert.deepEqual(result.counts, { done: 1, fail: 1 });
  assert.equal(listContacts(db)[0]!.city, 'Austin');
});

test('restore works on a new computer and over a damaged database', () => {
  const old = mkdtempSync(join(tmpdir(), 'shoutfetti-old-'));
  const next = mkdtempSync(join(tmpdir(), 'shoutfetti-new-'));
  try {
    const db = openDb(old);
    createContact(db, { firstName: 'Ana' }, 'test');
    const file = createBackup(db, old, join(old, 'backups'));
    db.close();
    assert.equal(restoreBackup(file, next, keyPath(old)).currentUnreadable, false);
    assert.equal(readFileSync(keyPath(next), 'utf8'), readFileSync(keyPath(old), 'utf8'));
    writeFileSync(join(old, 'shoutfetti.db'), 'this is not a database'.repeat(200));
    for (const suffix of ['-wal', '-shm']) rmSync(join(old, 'shoutfetti.db') + suffix, { force: true });
    assert.equal(restoreBackup(file, old).currentUnreadable, true);
    const restored = openDb(old);
    assert.equal(listContacts(restored).length, 1);
    restored.close();
    const wrongKey = join(next, 'wrong.key');
    writeFileSync(wrongKey, '00'.repeat(32));
    assert.throws(() => restoreBackup(file, next, wrongKey), /wrong key/);
  } finally {
    for (const dir of [old, next]) rmSync(dir, { recursive: true, force: true });
  }
});

test('only one server can use the data, and a crash leaves nothing to clean up', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-lock-'));
  try {
    const release = takeLock(dir);
    assert.throws(() => takeLock(dir), /already running/);
    assert.equal(isInUse(dir), true);
    release();
    release();
    assert.equal(isInUse(dir), false);
    // A separate process that is killed outright while holding the lock.
    const holder = `import { takeLock } from ${JSON.stringify(new URL('../src/server/lock.ts', import.meta.url).href)};
      takeLock(${JSON.stringify(dir)}); process.kill(process.pid, 'SIGKILL');`;
    const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', holder]);
    assert.equal(child.signal, 'SIGKILL', child.stderr.toString());
    takeLock(dir)();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('birthdays', () => {
  assert.deepEqual(parseBirthday('March 4th'), { month: 3, day: 4, year: null });
  assert.deepEqual(parseBirthday('3/4/1980'), { month: 3, day: 4, year: 1980 });
  assert.deepEqual(parseBirthday('--02-29'), { month: 2, day: 29, year: null });
  assert.throws(() => parseBirthday('2/30'));
  assert.throws(() => parseBirthday('1981-02-29'));
});

test('backup is encrypted, and restoring keeps later opt-outs but not old access', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-test-'));
  try {
    let db = openDb(dir);
    const c = createContact(db, { firstName: 'Findme', phone: '2025550101' }, 'test');
    seedOptIn(db, c.id, 'sms');
    createToken(db, { name: 'old', scopes: ['send'], days: 5 });
    const file = createBackup(db, dir, join(dir, 'backups'));
    assert.ok(!readFileSync(file).includes('Findme'));
    assert.ok(decryptBackup(file, keyPath(dir)).includes('Findme'));
    setConsent(db, c.id, { channel: 'sms', status: 'opted_out' }, 'test');
    createContact(db, { firstName: 'Later' }, 'test');
    db.close();
    assert.equal(restoreBackup(file, dir).keptOptOuts, 1);
    db = openDb(dir);
    assert.deepEqual(listContacts(db).map((x) => [x.firstName, x.smsStatus]), [['Findme', 'opted_out']]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM api_tokens').get()!.n, 0);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the API refuses strangers, other sites, other host names and over-reaching tokens', async () => {
  const db = fresh();
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent' });
  const app = createApp(db, config, new SecretBox(randomBytes(32)));
  const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`http://localhost:8787${path}`, { ...init, headers: { host: 'localhost:8787', ...init.headers } });
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    call(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

  assert.equal((await call('/api/contacts')).status, 401);
  assert.equal((await call('/api/contacts', { headers: { host: 'evil.example' } })).status, 421);

  db.prepare("INSERT INTO passkeys (id, public_key, counter, label, created_at) VALUES ('k', x'00', 0, 'k', '')").run();
  const cookie = `shoutfetti=${createSession(db, 'k').token}`;
  assert.equal((await post('/api/contacts', { firstName: 'A' }, { cookie })).status, 403, 'no Origin');
  assert.equal((await post('/api/contacts', { firstName: 'A' }, { cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/contacts', { firstName: 'A', phone: '2025550101' }, { cookie, origin: config.origin })).status, 201);

  const bearer = (scopes: string[]) => ({ authorization: `Bearer ${createToken(db, { name: 't', scopes }).token}` });
  const reader = bearer(['read']);
  assert.equal((await call('/api/contacts', { headers: reader })).status, 200);
  assert.equal((await post('/api/contacts', { firstName: 'B' }, reader)).status, 403);
  const editor = bearer(['read', 'edit']);
  assert.equal((await post('/api/contacts/1/consent', { channel: 'email', status: 'opted_in', source: 's', wording: 'w', evidence: 'e' }, editor)).status, 403);
  assert.equal((await post('/api/contacts/1/consent', { channel: 'sms', status: 'opted_out' }, editor)).status, 200);
  assert.equal((await post('/api/tokens', { name: 'x', scopes: ['send'] }, editor)).status, 401, 'tokens cannot mint tokens');
  assert.equal((await call('/api/security', { headers: editor })).status, 401);
  assert.equal((await post('/api/campaigns/1/plan', {}, editor)).status, 403, 'send needs its own permission');
  assert.equal((await call('/api/contacts', { headers: { authorization: 'Bearer sft_wrong' } })).status, 401);
  assert.equal((await post('/api/auth/register/options', { code: 'AAAA-BBBB-CCCC' }, { origin: config.origin })).status, 403);
});
