// Managed edition: a file and a key for every workspace, and texting off until it is designed.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/server/config.ts';
import { createContact, listContacts } from '../src/server/contacts.ts';
import { DB_FILE, openDb } from '../src/server/db.ts';
import { LocalKeyService, parseMasterKey, SALT_FILE } from '../src/server/managed/keys.ts';
import { MANAGED_POLICY, WorkspaceStore } from '../src/server/managed/store.ts';
import { saveSettings } from '../src/server/settings.ts';
import { isLive } from '../src/server/texting/sender.ts';
import { setLive } from '../src/server/texting/status.ts';
import { UserError } from '../src/server/normalize.ts';

function store(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'sf-managed-'));
  const master = randomBytes(32);
  const s = new WorkspaceStore(root, new LocalKeyService(master));
  t.after(() => {
    s.closeAll();
    rmSync(root, { recursive: true, force: true });
  });
  return { s, root, master };
}

test('each workspace has its own file, folder and keys', (t) => {
  const { s, root } = store(t);
  const a = s.open(1, 'Alpha');
  const b = s.open(2, 'Beta');
  assert.notEqual(a.dir, b.dir);
  assert.ok(existsSync(join(a.dir, DB_FILE)) && existsSync(join(b.dir, DB_FILE)));
  assert.notDeepEqual(a.keys.database, b.keys.database);
  assert.notDeepEqual(a.keys.files, a.keys.database);
  assert.notDeepEqual(a.keys.secrets, a.keys.database);
  createContact(a.db, { firstName: 'Ana' }, 't');
  saveSettings(b.db, { businessName: 'Beta Co' }, 't');
  assert.equal(listContacts(a.db).length, 1);
  assert.equal(listContacts(b.db).length, 0);
  assert.equal(s.open(1).db, a.db);
  assert.ok(readdirSync(join(root, 'workspaces')).length === 2);
});

test('the data is encrypted, and one workspace\'s key opens only its own file', (t) => {
  const { s } = store(t);
  const a = s.open(1);
  const b = s.open(2);
  createContact(a.db, { firstName: 'Findable' }, 't');
  const keyA = Buffer.from(a.keys.database);
  const keyB = Buffer.from(b.keys.database);
  s.close(1);
  s.close(2);
  assert.ok(!readFileSync(join(s.dirOf(1), DB_FILE)).includes('Findable'));
  assert.throws(() => openDb(s.dirOf(1), undefined, keyB));
  assert.throws(() => openDb(s.dirOf(1), undefined, null));
  const again = openDb(s.dirOf(1), undefined, keyA);
  assert.equal(listContacts(again.forWorkspace(1)).length, 1);
  again.close();
});

test('the same master key and salt give the same keys; another master key gives none that work', (t) => {
  const { s, master } = store(t);
  const first = s.open(1);
  const keyBefore = Buffer.from(first.keys.database);
  s.close(1);
  const same = new LocalKeyService(master).keysFor(1, s.dirOf(1));
  assert.deepEqual(same.database, keyBefore);
  const other = new LocalKeyService(randomBytes(32)).keysFor(1, s.dirOf(1));
  assert.notDeepEqual(other.database, keyBefore);
  assert.throws(() => openDb(s.dirOf(1), undefined, other.database));
});

test('destroying a workspace shreds its salt first, so a surviving copy of the file is unreadable', (t) => {
  const { s, master } = store(t);
  const w = s.open(7);
  createContact(w.db, { firstName: 'Gone' }, 't');
  const copy = readFileSync(join(s.dirOf(7), DB_FILE));
  s.destroy(7);
  assert.ok(!existsSync(s.dirOf(7)));
  // Even with the master key and the old file, a new salt gives different keys.
  const fresh = new LocalKeyService(master).keysFor(7, s.dirOf(7));
  assert.ok(existsSync(join(s.dirOf(7), SALT_FILE)));
  assert.ok(copy.length > 0);
  assert.notDeepEqual(fresh.database, w.keys.database);
});

test('master keys are checked', () => {
  assert.throws(() => parseMasterKey(undefined));
  assert.throws(() => parseMasterKey('c2hvcnQ='));
  assert.throws(() => parseMasterKey(Buffer.alloc(32).toString('base64')));
  assert.equal(parseMasterKey(randomBytes(32).toString('base64')).length, 32);
});

test('texting is off in a managed workspace whatever its data says, and cannot be turned on', (t) => {
  const { s } = store(t);
  const { db } = s.open(1);
  assert.equal(db.policy.texting, false);
  // Even a database that says "live" is not live.
  db.prepare("INSERT OR REPLACE INTO texting (key, value) VALUES ('live', 'true')").run();
  assert.equal(isLive(db), false);
  const config = loadConfig({ SHOUTFETTI_DATA: '/nonexistent' });
  assert.throws(() => setLive(db, config, true, true, 't'), (e: unknown) => e instanceof UserError && e.status === 403);
  // The same data in a self-hosted handle is live.
  const self = openDb(':memory:');
  self.prepare("INSERT OR REPLACE INTO texting (key, value) VALUES ('live', 'true')").run();
  assert.equal(isLive(self), true);
  self.close();
  assert.equal(MANAGED_POLICY.texting, false);
});

test('a workspace opened with texting allowed by the operator can use it (the later, per-customer switch)', (t) => {
  const { s } = store(t);
  const { db } = s.open(3, 'Gated', { texting: true });
  assert.equal(db.policy.texting, true);
});

test('the mode flag: self-hosted is the default and reads nothing else', async () => {
  const { loadManaged } = await import('../src/server/managed/mode.ts');
  assert.equal(loadManaged({}), null);
  assert.equal(loadManaged({ SHOUTFETTI_MODE: 'self', SHOUTFETTI_MANAGED_MASTER_KEY: 'garbage' }), null);
  assert.throws(() => loadManaged({ SHOUTFETTI_MODE: 'hosted' }));
  assert.throws(() => loadManaged({ SHOUTFETTI_MODE: 'managed' }));
  assert.throws(() => loadManaged({ SHOUTFETTI_MODE: 'managed', SHOUTFETTI_MANAGED_ROOT: '/tmp/x', SHOUTFETTI_MANAGED_MASTER_KEY: 'short' }));
  const ok = loadManaged({ SHOUTFETTI_MODE: 'managed', SHOUTFETTI_MANAGED_ROOT: '/tmp/x', SHOUTFETTI_MANAGED_MASTER_KEY: randomBytes(32).toString('base64') });
  assert.equal(ok?.store.policy.texting, false);
});
