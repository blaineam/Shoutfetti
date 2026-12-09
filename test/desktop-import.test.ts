// The desktop app takes over from an earlier Terminal install without losing anything and without two copies running.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../src/server/db.ts';
import { IMPORTED_FILE, importEarlierInstall, MOVED_NOTE } from '../src/server/desktop-import.ts';
import { takeLock } from '../src/server/lock.ts';

function earlier(origin: string) {
  const root = mkdtempSync(join(tmpdir(), 'sf-import-'));
  const from = join(root, 'old');
  mkdirSync(from);
  const db = openDb(from);
  db.exec("INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES ('p', x'00', 0, '[]', 'x', '2026')");
  db.close();
  writeFileSync(join(from, 'secrets.key'), 'secret');
  writeFileSync(join(from, 'config.json'), JSON.stringify({ origin, port: 8787, edge: { url: 'https://w.example.com' } }));
  return { root, from, to: join(root, 'new') };
}

test('copies the data, keeps the Worker settings, and leaves the old folder with a note', async () => {
  const { root, from, to } = earlier('https://desk.example.com');
  try {
    const result = await importEarlierInstall({ from, to });
    assert.deepEqual([result.state, result.passkeysReset], ['imported', true]);
    assert.equal(readFileSync(join(to, 'secrets.key'), 'utf8'), 'secret');
    assert.deepEqual(JSON.parse(readFileSync(join(to, 'config.json'), 'utf8')), { edge: { url: 'https://w.example.com' } });
    assert.ok(existsSync(join(from, MOVED_NOTE)) && existsSync(join(to, IMPORTED_FILE)));
    const db = openDb(to);
    assert.equal(Number(db.prepare('SELECT count(*) AS n FROM passkeys').get()!.n), 0, 'a passkey made for another address is cleared');
    db.close();
    assert.equal((await importEarlierInstall({ from, to })).state, 'none', 'it is done once');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('passkeys made for localhost stay', async () => {
  const { root, from, to } = earlier('http://localhost:8787');
  try {
    assert.equal((await importEarlierInstall({ from, to })).passkeysReset, false);
    const db = openDb(to);
    assert.equal(Number(db.prepare('SELECT count(*) AS n FROM passkeys').get()!.n), 1);
    db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a copy that is still running is switched off first, and one that will not stop blocks the import', async () => {
  const { root, from, to } = earlier('http://localhost:8787');
  try {
    let release = takeLock(from);
    const blocked = await importEarlierInstall({ from, to, waitMs: 400, stopService: async () => undefined });
    assert.equal(blocked.state, 'blocked');
    assert.ok(!existsSync(to) && !existsSync(join(from, MOVED_NOTE)), 'nothing was copied');
    const done = await importEarlierInstall({ from, to, stopService: async () => release() });
    assert.equal(done.state, 'imported');
    release = () => undefined;
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nothing happens when there is nothing to take over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-import-'));
  try {
    assert.equal((await importEarlierInstall({ from: join(root, 'none'), to: join(root, 'new') })).state, 'none');
    assert.ok(!existsSync(join(root, 'new')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
