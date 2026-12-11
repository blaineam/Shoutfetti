// Chunked, resumable restore: a file over 100 MB (the most a proxy like Cloudflare takes in one request) goes up in pieces, survives a
// connection that dies midway, is checked end to end, and then opens and applies like any other move file.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChunkedUpload, type Reply, type Transport, type UploadState } from '../web/src/chunked-upload.ts';
import { harness } from './managed-cp-harness.ts';

type Harness = Awaited<ReturnType<typeof harness>>;
type Jar = { cookie: string };

/** A browser's connection to the service, which can be made to drop in the middle of a piece. */
function connection(h: Harness, jar: Jar, drop: { at: number; calls: number } | null = null) {
  const log: string[] = [];
  const transport: Transport = {
    async call(method, url, o) {
      log.push(`${method} ${url.split('?')[0]}`);
      const headers: Record<string, string> = { host: 'cp.localhost:8800', origin: 'http://cp.localhost:8800', accept: 'application/json', cookie: jar.cookie, ...(o.headers ?? {}) };
      let body: BodyInit | undefined;
      if (o.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(o.json); }
      else if (o.body) {
        const bytes = Buffer.from(await o.body.arrayBuffer());
        if (drop && method === 'PUT') {
          drop.calls++;
          if (drop.calls === drop.at) {
            // The connection dies after half the piece has gone.
            const half = bytes.subarray(0, Math.floor(bytes.length / 2));
            headers['content-length'] = String(bytes.length);
            const dying = new ReadableStream({ start(c) { c.enqueue(half); setTimeout(() => c.error(new Error('connection reset')), 20); } });
            try { await h.web.fetch(new Request(`http://cp.localhost:8800${url}`, { method, headers, body: dying, duplex: 'half' } as RequestInit)); } catch { /* reset */ }
            throw new Error('network');
          }
        }
        headers['content-length'] = String(bytes.length);
        body = new Uint8Array(bytes);
      }
      const res = await h.web.fetch(new Request(`http://cp.localhost:8800${url}`, { method, headers, body }));
      let json: Reply['json'] = null;
      try { json = await res.json() as Record<string, unknown>; } catch { /* no body */ }
      return { status: res.status, json };
    },
  };
  return { transport, log };
}

const workspaceFiles = (h: Harness) => readdirSync(h.store.dirOf(1)).filter((n) => n.startsWith('migration-upload-') || n.startsWith('migration-ready-'));

test('a file over 100 MB goes up in pieces, survives a dropped connection, and is verified whole', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const bytes = randomBytes(110 * 1024 * 1024);
  const file = new Blob([bytes]);
  const conn = connection(h, jar, { at: 4, calls: 0 });
  const states: UploadState[] = [];
  const waits: number[] = [];
  const up = new ChunkedUpload(file, { transport: conn.transport, onState: (s) => states.push(s), sleep: async (ms) => { waits.push(ms); await new Promise((r) => setTimeout(r, 40)); } });
  const id = await up.run();
  assert.ok(id);
  assert.ok(waits.length >= 1, 'the dropped piece was retried after a pause');
  assert.equal(conn.log.filter((l) => l.startsWith('PUT')).length >= 15, true, 'sent in many pieces (110 MB at 8 MB), plus the retry');
  const [name] = workspaceFiles(h);
  assert.ok(name);
  const stored = readFileSync(join(h.store.dirOf(1), name!));
  assert.equal(stored.length, bytes.length);
  assert.equal(createHash('sha256').update(stored).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
  assert.ok(states.some((s) => s.phase === 'sending' && s.sent > 0 && s.sent < s.total), 'progress was reported part way');
  assert.equal(states.at(-1)!.phase, 'done');
  assert.ok(Math.max(...states.map((s) => s.bytesPerSecond)) >= 0);
});

test('an interrupted upload resumes from what the server has, even for a new page', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const bytes = randomBytes(40 * 1024 * 1024);
  const file = new Blob([bytes]);
  // The first page pauses after some pieces and is then thrown away (a reload).
  const conn = connection(h, jar);
  let first: ChunkedUpload;
  const seen: UploadState[] = [];
  first = new ChunkedUpload(file, { transport: conn.transport, onState: (s) => { seen.push(s); if (s.phase === 'sending' && s.sent >= 16 * 1024 * 1024 && s.uploadId) first.pause(); } });
  const running = first.run().catch(() => null);
  for (let i = 0; i < 400 && first.state.phase !== 'paused'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(first.state.phase, 'paused');
  const id = first.state.uploadId!;
  first.cancel();
  await running;
  const status = await (await h.req(`/api/migration/upload/${id}`, { jar })).json() as { received: number; size: number };
  assert.ok(status.received >= 16 * 1024 * 1024 && status.received < bytes.length, `partway: ${status.received}`);
  // A new page, given the same upload id, carries on from there and sends only the rest.
  const again = connection(h, jar);
  const resumed = new ChunkedUpload(file, { transport: again.transport, resumeId: id });
  assert.equal(await resumed.run(), id);
  assert.ok(again.log.filter((l) => l.startsWith('PUT')).length < 5, 'only the remainder was sent');
});

test('the server is strict: exact positions, whole-file hash, size caps, and nothing is left behind', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const send = (path: string, o: { method?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {}) => h.web.fetch(new Request(`http://cp.localhost:8800${path}`, {
    method: o.method ?? 'POST', headers: { host: 'cp.localhost:8800', origin: 'http://cp.localhost:8800', cookie: jar.cookie, accept: 'application/json', ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.raw ? { 'content-length': String(o.raw.length) } : {}), ...(o.headers ?? {}) },
    body: o.raw ? new Uint8Array(o.raw) : (o.body === undefined ? undefined : JSON.stringify(o.body)),
  }));
  // The size must be stated for the plan, and match.
  assert.equal((await send('/api/migration/upload/start', { body: { size: 100 } })).status, 411);
  assert.equal((await send('/api/migration/upload/start', { body: { size: 100 }, headers: { 'x-upload-size': '99' } })).status, 400);
  assert.equal((await send('/api/migration/upload/start', { body: { size: 10 }, headers: { 'x-upload-size': '10' } })).status, 400, 'too small to be a move file');
  const data = randomBytes(300);
  const started = await send('/api/migration/upload/start', { body: { size: 300 }, headers: { 'x-upload-size': '300' } });
  assert.equal(started.status, 201);
  const { uploadId } = await started.json() as { uploadId: string };
  // Out of order: refused, and it says where the file really is.
  const wrong = await send(`/api/migration/upload/${uploadId}?offset=100`, { method: 'PUT', raw: data.subarray(0, 100) });
  assert.equal(wrong.status, 409);
  assert.equal(((await wrong.json()) as { received: number }).received, 0);
  // More than the stated size: refused.
  assert.equal((await send(`/api/migration/upload/${uploadId}?offset=0`, { method: 'PUT', raw: Buffer.alloc(400) })).status, 400);
  // A corrupted piece (its own hash disagrees) is refused and the file is not extended.
  assert.equal((await send(`/api/migration/upload/${uploadId}?offset=0`, { method: 'PUT', raw: data.subarray(0, 100), headers: { 'x-chunk-sha256': 'ab'.repeat(32) } })).status, 422);
  assert.equal(((await (await send(`/api/migration/upload/${uploadId}`, { method: 'GET' })).json()) as { received: number }).received, 0);
  assert.equal((await send(`/api/migration/upload/${uploadId}?offset=0`, { method: 'PUT', raw: data.subarray(0, 100), headers: { 'x-chunk-sha256': createHash('sha256').update(data.subarray(0, 100)).digest('hex') } })).status, 200);
  // Finishing early is refused; finishing with the wrong whole-file hash discards the upload.
  assert.equal((await send(`/api/migration/upload/${uploadId}/finish`, { body: { sha256: 'a'.repeat(64) } })).status, 409);
  assert.equal((await send(`/api/migration/upload/${uploadId}?offset=100`, { method: 'PUT', raw: data.subarray(100) })).status, 200);
  const bad = await send(`/api/migration/upload/${uploadId}/finish`, { body: { sha256: 'a'.repeat(64) } });
  assert.equal(bad.status, 422);
  assert.deepEqual(workspaceFiles(h), [], 'a damaged upload leaves no file');
  assert.equal((await send(`/api/migration/upload/${uploadId}`, { method: 'GET' })).status, 404);
  // Cancel removes the file; nobody without a session can touch any of it.
  const second = await (await send('/api/migration/upload/start', { body: { size: 300 }, headers: { 'x-upload-size': '300' } })).json() as { uploadId: string };
  assert.equal(workspaceFiles(h).length, 1);
  assert.equal((await send(`/api/migration/upload/${second.uploadId}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(workspaceFiles(h), []);
  const anonymous = await h.req('/api/migration/upload/start', { method: 'POST', body: { size: 300 }, headers: { 'x-upload-size': '300' } });
  assert.equal(anonymous.status, 401);
  // Too many open at once.
  for (let i = 0; i < 2; i++) assert.equal((await send('/api/migration/upload/start', { body: { size: 300 }, headers: { 'x-upload-size': '300' } })).status, 201);
  assert.equal((await send('/api/migration/upload/start', { body: { size: 300 }, headers: { 'x-upload-size': '300' } })).status, 429);
});

test('the plan\'s storage cap is enforced when the upload starts, before any byte is sent', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_DEFAULT_PLAN: 'trial' });
  const jar = await h.signUp('small@example.com');
  const big = String(900 * 1024 * 1024);
  const r = await h.web.fetch(new Request('http://cp.localhost:8800/api/migration/upload/start', {
    method: 'POST', headers: { host: 'cp.localhost:8800', origin: 'http://cp.localhost:8800', cookie: jar.cookie, 'content-type': 'application/json', 'x-upload-size': big }, body: JSON.stringify({ size: Number(big) }),
  }));
  assert.equal(r.status, 413);
  assert.match(((await r.json()) as { error: string }).error, /storage/);
});

test('a real move file sent in small pieces through a dropped connection opens, applies and restores the workspace', async (t) => {
  const { pipeline } = await import('node:stream/promises');
  const { createContact } = await import('../src/server/contacts.ts');
  const { exportMigration } = await import('../src/server/migration.ts');
  const { openDb } = await import('../src/server/db.ts');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'sf-old-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const old = openDb(home);
  (await import('../src/server/secrets.ts')).SecretBox.fromDataDir(home);
  for (let i = 0; i < 20; i++) createContact(old, { firstName: `Person${i}`, email: `p${i}@example.com` }, 't');
  mkdirSync(join(home, 'social-media'));
  writeFileSync(join(home, 'social-media', 'cake.jpg'), randomBytes(200_000));
  const parts: Buffer[] = [];
  await pipeline(exportMigration(old, home, 'https://old.example', 'a long passphrase for tests', true).stream, async (source) => { for await (const c of source) parts.push(Buffer.from(c)); });
  old.close();
  const bundle = Buffer.concat(parts);
  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const conn = connection(h, jar, { at: 3, calls: 0 });
  const id = await new ChunkedUpload(new Blob([bundle]), { transport: conn.transport, chunkSize: 64 * 1024, sleep: () => new Promise((r) => setTimeout(r, 40)) }).run();
  assert.ok(conn.log.filter((l) => l.startsWith('PUT')).length > 4);
  const open = await h.req('/api/migration/open', { method: 'POST', jar, body: { uploadId: id, passphrase: 'a long passphrase for tests' } });
  assert.equal(open.status, 200, await open.clone().text());
  const { stageId, counts } = await open.json() as { stageId: string; counts: { contacts: number } };
  assert.equal(counts.contacts, 20);
  const done = await h.req('/api/migration/apply', { method: 'POST', jar, body: { stageId, confirm: true } });
  assert.equal(done.status, 200, await done.clone().text());
  const people = await (await h.req('/api/contacts', { jar })).json() as unknown[];
  assert.equal(people.length, 20);
  assert.ok(existsSync(join(h.store.dirOf(1), 'social-media', 'cake.jpg')));
  assert.deepEqual(workspaceFiles(h), [], 'no upload file is left once it is opened');
});

test('the owner-run command inside the container imports a move file from a folder, through the service\'s own loopback and public name', async (t) => {
  const { serve } = await import('@hono/node-server');
  const { spawn } = await import('node:child_process');
  const { pipeline } = await import('node:stream/promises');
  const { createContact } = await import('../src/server/contacts.ts');
  const { exportMigration } = await import('../src/server/migration.ts');
  const { openDb } = await import('../src/server/db.ts');
  const { writeFileSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'sf-old-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const old = openDb(home);
  (await import('../src/server/secrets.ts')).SecretBox.fromDataDir(home);
  for (let i = 0; i < 7; i++) createContact(old, { firstName: `Person${i}`, email: `p${i}@example.com` }, 't');
  const parts: Buffer[] = [];
  await pipeline(exportMigration(old, home, 'https://old.example', 'a long passphrase for tests', false).stream, async (source) => { for await (const c of source) parts.push(Buffer.from(c)); });
  old.close();
  const folder = mkdtempSync(join(tmpdir(), 'sf-import-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'move.sfmove'), Buffer.concat(parts));
  const h = await harness(t);
  const server = serve({ fetch: h.web.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  // The sign-in link the owner would be emailed.
  await h.req('/cp/api/login', { method: 'POST', body: { email: 'owner@example.com', acceptTerms: true } });
  await new Promise((r) => setTimeout(r, 100));
  const link = `http://cp.localhost:8800/cp/enter#${h.mail.tokenFor('owner@example.com')}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/cutover-import.ts', '--file', join(folder, 'move.sfmove')], {
    env: { PATH: process.env.PATH, SHOUTFETTI_CP_ORIGIN: 'http://cp.localhost:8800', SHOUTFETTI_MANAGED_ROOT: '/data', SHOUTFETTI_CP_PORT: String(port),
      SHOUTFETTI_CP_LINK: link, SHOUTFETTI_WORKSPACE_PASSPHRASE: 'a workspace passphrase for tests', SHOUTFETTI_MOVE_PASSPHRASE: 'a long passphrase for tests' },
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 0, out);
  assert.match(out, /Applied: 7 contacts/);
  assert.doesNotMatch(out, /a workspace passphrase for tests|a long passphrase for tests/, 'no passphrase is printed');
});

test('a restore runs in the background with progress, survives a restart of the workspace without a new upload, and a leftover folder in scratch no longer stops it starting', async (t) => {
  const { pipeline } = await import('node:stream/promises');
  const { createContact } = await import('../src/server/contacts.ts');
  const { exportMigration } = await import('../src/server/migration.ts');
  const { openDb } = await import('../src/server/db.ts');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { wipeFile } = await import('../src/server/vault/storage.ts');
  const home = mkdtempSync(join(tmpdir(), 'sf-old-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const old = openDb(home);
  (await import('../src/server/secrets.ts')).SecretBox.fromDataDir(home);
  for (let i = 0; i < 12; i++) createContact(old, { firstName: `Person${i}`, email: `p${i}@example.com` }, 't');
  mkdirSync(join(home, 'social-media'));
  for (let i = 0; i < 5; i++) writeFileSync(join(home, 'social-media', `pic${i}.jpg`), randomBytes(50_000));
  const parts: Buffer[] = [];
  await pipeline(exportMigration(old, home, 'https://old.example', 'a long passphrase for tests', true).stream, async (source) => { for await (const c of source) parts.push(Buffer.from(c)); });
  old.close();
  const bundle = Buffer.concat(parts);
  const h = await harness(t);
  const jar = await h.signUp('owner@example.com');
  const conn = connection(h, jar, { at: 0, calls: 0 });
  const id = await new ChunkedUpload(new Blob([bundle]), { transport: conn.transport, sleep: () => new Promise((r) => setTimeout(r, 10)) }).run();
  const poll = async () => {
    for (let i = 0; i < 200; i++) {
      const job = await (await h.req('/api/migration/job', { jar })).json() as { state: string; kind: string; phase: string; done: number; total: number; result?: Record<string, unknown>; error?: string };
      if (job.state !== 'running') return job;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the job never ended');
  };
  assert.equal(((await (await h.req('/api/migration/job', { jar })).json()) as { state: string }).state, 'none');
  // Opening answers at once and works on in the background.
  const wrong = await h.req('/api/migration/open', { method: 'POST', jar, body: { uploadId: id, passphrase: 'not the passphrase at all', background: true } });
  assert.equal(wrong.status, 202);
  const failed = await poll();
  assert.equal(failed.state, 'error');
  assert.ok(failed.error);
  // The service restarts: the file that arrived whole is still there, so no new upload is needed.
  await h.pool.stop(1);
  assert.ok(workspaceFiles(h).some((n) => n.startsWith('migration-ready-')), 'the checked file is kept');
  assert.equal((await h.unlock(jar)).status, 200);
  const again = await h.req('/api/migration/open', { method: 'POST', jar, body: { uploadId: id, passphrase: 'a long passphrase for tests', background: true } });
  assert.equal(again.status, 202, await again.clone().text());
  const opened = await poll();
  assert.equal(opened.state, 'done');
  assert.equal(opened.kind, 'open');
  const stageId = String(opened.result!.stageId);
  const applying = await h.req('/api/migration/apply', { method: 'POST', jar, body: { stageId, confirm: true, background: true } });
  assert.equal(applying.status, 202);
  const finished = await poll();
  assert.equal(finished.state, 'done', finished.error);
  assert.equal((finished.result as { mediaCopied: number }).mediaCopied, 5);
  assert.equal(((await (await h.req('/api/contacts', { jar })).json()) as unknown[]).length, 12);
  assert.deepEqual(workspaceFiles(h), [], 'the kept file goes once it is in');
  // A folder an earlier process left in scratch is emptied, not fatal.
  const left = join(mkdtempSync(join(tmpdir(), 'sf-left-')), 'migration-stage-x');
  t.after(() => rmSync(join(left, '..'), { recursive: true, force: true }));
  mkdirSync(left);
  writeFileSync(join(left, 'a.db'), 'x');
  wipeFile(left);
  assert.equal(existsSync(left), false);
});
