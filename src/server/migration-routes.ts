// The web side of moving to another instance (see migration.ts for what the file is and how it is put in).
//
//   download:  a signed-in person chooses a passphrase; a one-time link then streams the file.
//   restore:   the file is uploaded straight to disk, opened with the passphrase (which unpacks it and says what is in it, changing
//              nothing), and only then, on a second step that says so, put in.
// Restoring is allowed to a signed-in person, and, on a new instance that nobody has signed in to yet, to whoever has its first-time setup
// code: that is how a move starts on a fresh install.
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { Context, Hono } from 'hono';
import { msg } from '../shared/i18n/core.ts';
import { audit, type DB } from './db.ts';
import { ChunkedUploads } from './migration-upload.ts';
import { switchEmailOff } from './email/status.ts';
import type { Config } from './config.ts';
import {
  applyMigration, checkPassphrase, discardStage, describeInstance, exportMigration, MAX_BUNDLE_BYTES, purgeMigrationLeftovers, saveUpload, STAGE_PREFIX, type Staged, stageMigration,
} from './migration.ts';
import { UserError } from './normalize.ts';
import type { SecretBox } from './secrets.ts';
import { switchSocialOff } from './social/settings.ts';
import { switchOff } from './texting/status.ts';

export interface MigrationHelpers {
  needSession: (c: Context<any>) => { actor: string };
  /** A signed-in person, or the holder of this fresh instance's setup code. */
  needSessionOrSetupCode: (c: Context<any>) => string;
  body: <T>(c: Context<any>) => Promise<T>;
  clock: () => number;
}

const DOWNLOAD_VALID_MS = 2 * 60 * 1000;
const MAX_TRIES = 5;

export function migrationRoutes(app: Hono<any>, db: DB, config: Config, box: SecretBox, h: MigrationHelpers): void {
  const { needSession, needSessionOrSetupCode, body, clock } = h;
  // Held only in memory: a passphrase is never written down.
  const downloads = new Map<string, { passphrase: string; includeMedia: boolean; at: number }>();
  const uploads = new Map<string, { path: string; at: number; tries: number }>();
  const stages = new Map<string, { staged: Staged; at: number }>();
  const chunked = new ChunkedUploads(config.dataDir, STAGE_PREFIX, MAX_BUNDLE_BYTES);

  const forget = (id: string) => {
    chunked.forget(id);
    const up = uploads.get(id);
    if (up) rmSync(up.path, { force: true });
    uploads.delete(id);
    const stage = stages.get(id);
    if (stage) discardStage(stage.staged);
    stages.delete(id);
  };
  const sweep = () => {
    const now = clock();
    for (const [token, d] of downloads) if (now - d.at > DOWNLOAD_VALID_MS) downloads.delete(token);
    chunked.sweep(now, 3 * 3600_000);
    for (const [id, u] of uploads) if (now - u.at > 3 * 3600_000) forget(id);
    for (const [id, s] of stages) if (now - s.at > 3 * 3600_000) forget(id);
    purgeMigrationLeftovers(config.dataDir, now);
  };
  // Whatever a move left behind when the app last stopped is of no use now.
  purgeMigrationLeftovers(config.dataDir, clock(), 0);

  app.get('/api/migration/summary', (c) => {
    needSession(c);
    sweep();
    return c.json({ ...describeInstance(db, config.dataDir), maxBytes: MAX_BUNDLE_BYTES, origin: config.origin });
  });

  // ---- Download ----
  app.post('/api/migration/export', async (c) => {
    const who = needSession(c);
    const input = await body<{ passphrase?: unknown; again?: unknown; includeMedia?: unknown; pause?: unknown }>(c);
    const passphrase = checkPassphrase(input.passphrase);
    if (input.again !== passphrase) throw new UserError(msg('The two passphrases are not the same.'));
    sweep();
    // So that two instances can never both send: everything here is switched off, and the file is made after that.
    if (input.pause !== false) {
      switchOff(db, msg('Switched off to move to another instance.'));
      switchEmailOff(db, msg('Switched off to move to another instance.'));
      switchSocialOff(db, msg('Switched off to move to another instance.'));
    }
    const token = randomBytes(24).toString('base64url');
    downloads.set(token, { passphrase, includeMedia: input.includeMedia !== false, at: clock() });
    audit(db, who.actor, 'migration.export.start');
    return c.json({ url: `/api/migration/download/${token}` });
  });

  app.get('/api/migration/download/:token', (c) => {
    const who = needSession(c);
    const found = downloads.get(c.req.param('token'));
    downloads.delete(c.req.param('token'));
    if (!found || clock() - found.at > DOWNLOAD_VALID_MS) throw new UserError(msg('That download link has expired. Start again.'), 410);
    const made = exportMigration(db, config.dataDir, config.origin, found.passphrase, found.includeMedia);
    audit(db, who.actor, 'migration.export', found.includeMedia ? 'with the social library' : 'without the social library');
    return new Response(Readable.toWeb(made.stream) as ReadableStream, {
      headers: {
        'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${made.name}"`,
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      },
    });
  });

  // ---- Restore ----
  app.post('/api/migration/upload', async (c) => {
    needSessionOrSetupCode(c);
    sweep();
    if (!c.req.raw.body) throw new UserError(msg('The request was empty.'));
    const id = randomBytes(9).toString('base64url');
    const path = await saveUpload(Readable.fromWeb(c.req.raw.body as Parameters<typeof Readable.fromWeb>[0]), config.dataDir, id.replace(/[^A-Za-z0-9]/g, ''));
    uploads.set(id, { path, at: clock(), tries: 0 });
    return c.json({ uploadId: id }, 201);
  });

  // The same upload in pieces, which is how the page sends it: each piece is small enough for any proxy, resumable, and checked.
  app.post('/api/migration/upload/start', async (c) => {
    needSessionOrSetupCode(c);
    sweep();
    const input = await body<{ size?: unknown }>(c);
    return c.json(chunked.start(input.size, c.req.header('x-upload-size'), clock()), 201);
  });
  app.get('/api/migration/upload/:id', (c) => {
    needSessionOrSetupCode(c);
    return c.json(chunked.status(c.req.param('id')));
  });
  app.put('/api/migration/upload/:id', async (c) => {
    needSessionOrSetupCode(c);
    const length = c.req.header('content-length');
    try {
      return c.json(await chunked.write(c.req.param('id'), Number(c.req.query('offset')), c.req.raw.body, length === undefined ? null : Number(length), c.req.header('x-chunk-sha256'), clock()));
    } catch (error) {
      const extra = (error as { extra?: unknown }).extra;
      if (extra && error instanceof UserError) return c.json({ error: error.message, ...(extra as object) }, 409);
      throw error;
    }
  });
  app.post('/api/migration/upload/:id/finish', async (c) => {
    needSessionOrSetupCode(c);
    const id = c.req.param('id');
    const input = await body<{ sha256?: unknown }>(c);
    const path = await chunked.finish(id, input.sha256);
    uploads.set(id, { path, at: clock(), tries: 0 });
    return c.json({ uploadId: id });
  });
  app.delete('/api/migration/upload/:id', (c) => {
    needSessionOrSetupCode(c);
    chunked.forget(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/migration/open', async (c) => {
    needSessionOrSetupCode(c);
    const input = await body<{ uploadId?: unknown; passphrase?: unknown }>(c);
    const id = String(input.uploadId ?? '');
    const up = uploads.get(id);
    if (!up) throw new UserError(msg('That upload is no longer here. Upload the file again.'), 404);
    if (up.tries >= MAX_TRIES) {
      forget(id);
      throw new UserError(msg('Too many wrong passphrases. Upload the file again.'), 429);
    }
    up.tries++;
    const staged = await stageMigration(up.path, String(input.passphrase ?? ''), config.dataDir, id.replace(/[^A-Za-z0-9]/g, ''));
    rmSync(up.path, { force: true });
    uploads.delete(id);
    stages.set(id, { staged, at: clock() });
    return c.json({
      stageId: id, createdAt: staged.manifest.createdAt, counts: staged.counts, includesMedia: staged.manifest.includesMedia,
      mediaFiles: staged.manifest.mediaFiles, mediaBytes: staged.manifest.mediaBytes, worker: staged.hasWorker ? staged.manifest.worker : null,
      from: staged.manifest.origin, sameAddress: staged.manifest.origin === config.origin,
      replaces: describeInstance(db, config.dataDir).counts,
    });
  });

  app.post('/api/migration/apply', async (c) => {
    const actor = needSessionOrSetupCode(c);
    const input = await body<{ stageId?: unknown; keepWorker?: unknown; media?: unknown; confirm?: unknown }>(c);
    if (input.confirm !== true) throw new UserError(msg('Confirm that this replaces what is here.'));
    const id = String(input.stageId ?? '');
    const stage = stages.get(id);
    if (!stage) throw new UserError(msg('That file is no longer open here. Open it again.'), 404);
    const result = applyMigration(db, box, config.dataDir, config.backupDir, config.origin, stage.staged, { keepWorker: input.keepWorker === true, media: input.media !== false }, actor);
    stages.delete(id);
    // The backup's folder is this computer's business, not the page's.
    const { backup, ...shown } = result;
    return c.json({ ...shown, backupName: backup.split('/').pop() });
  });

  app.delete('/api/migration/stage/:id', (c) => {
    needSessionOrSetupCode(c);
    forget(c.req.param('id'));
    return c.json({ ok: true });
  });
}
