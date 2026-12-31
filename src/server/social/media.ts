// Pictures and videos for social posts, kept as files in the data folder.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readSync, closeSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline, Transform } from 'node:stream';
import sharp from 'sharp';
import { msg } from '../../shared/i18n/core.ts';
import type { SocialMedia } from '../../shared/social.ts';
import { audit, type DB, now } from '../db.ts';
import { UserError } from '../normalize.ts';
import { probeVideo } from './probe.ts';
import { plainPath, releasePlain, saveStream } from '../vault/storage.ts';

/** SmartPost's upload limits. */
export const LIMITS = { image: 40 * 1024 * 1024, gif: 15 * 1024 * 1024, video: 500 * 1024 * 1024 } as const;
const MAX_TOTAL = 20 * 1024 * 1024 * 1024;
const COLUMNS = 'id, name, mime, kind, size, width, height, duration';
const FINISHED = "('draft','published','partial','failed','cancelled')";

export const mediaDir = (dataDir: string) => join(dataDir, 'social-media');

/** What the library keeps, by the extension the file is stored under. */
export const MIME_OF: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const STORED_NAME = new RegExp(`^[0-9a-f]{32}\\.(?:${Object.keys(MIME_OF).join('|')})$`);

/** Whether this is a name `addSocialMedia` would give a file. Anything else came from outside and is never opened or removed. */
export const isMediaFile = (file: unknown): file is string => typeof file === 'string' && STORED_NAME.test(file);

/** Where a library file is. The only way to turn a stored name into a path, so a name can never lead out of the folder. */
export function mediaPath(dataDir: string, file: string): string {
  if (!isMediaFile(file)) throw new UserError(msg('That picture or video no longer exists.'), 404);
  return join(mediaDir(dataDir), file);
}

export const listSocialMedia = (db: DB): SocialMedia[] =>
  db.prepare(`SELECT ${COLUMNS} FROM social_media ORDER BY id DESC`).all() as unknown as SocialMedia[];

export const storageUsed = (db: DB) => Number(db.prepare('SELECT coalesce(sum(size), 0) AS n FROM social_media').get()!.n);

export function getSocialMedia(db: DB, id: number): SocialMedia & { file: string } {
  const row = db.prepare(`SELECT ${COLUMNS}, file FROM social_media WHERE id = ?`).get(id);
  if (!row || !isMediaFile(row.file)) throw new UserError(msg('That picture or video no longer exists.'), 404);
  // The type follows from the stored name, so a row can never have a file shown as something it is not.
  row.mime = MIME_OF[row.file.split('.')[1]!]!;
  return row as unknown as SocialMedia & { file: string };
}

/** Looks at the file's real contents, never just its name. */
async function inspect(path: string) {
  const head = Buffer.alloc(12);
  const fd = openSync(path, 'r');
  readSync(fd, head, 0, 12, 0);
  closeSync(fd);
  const image = head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || head.toString('latin1', 1, 4) === 'PNG' ||
    head.toString('latin1', 0, 4) === 'GIF8' || (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP');
  if (image) {
    const info = await sharp(path, { limitInputPixels: 100_000_000 }).metadata().catch(() => null);
    if (!info?.width || !info.height || !info.format) throw new UserError(msg('That picture could not be read.'));
    const kind = info.format === 'gif' ? ('gif' as const) : ('image' as const);
    const turned = (info.orientation ?? 1) >= 5;
    return {
      kind, mime: info.format === 'jpeg' ? 'image/jpeg' : `image/${info.format}`, extension: info.format === 'jpeg' ? 'jpg' : info.format,
      width: turned ? info.height : info.width, height: turned ? (info.pageHeight ?? info.width) : (info.pageHeight ?? info.height), duration: null,
    };
  }
  const video = probeVideo(path);
  if (!video) throw new UserError(msg('Use a JPEG, PNG, WebP or GIF picture, or an MP4, MOV or WebM video.'));
  return {
    kind: 'video' as const, mime: { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }[video.container],
    extension: video.container, width: video.width, height: video.height, duration: Math.round(video.duration * 1000) / 1000,
  };
}

/** Streams an upload to disk, so even a very large video never has to fit in memory. */
export async function addSocialMedia(
  db: DB, dataDir: string, name: string, source: NodeJS.ReadableStream, actor: string,
): Promise<SocialMedia> {
  const folder = mediaDir(dataDir);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const part = join(folder, `${randomBytes(16).toString('hex')}.upload`);
  const hash = createHash('sha256');
  try {
    let received = 0;
    const room = Math.min(LIMITS.video, MAX_TOTAL - storageUsed(db));
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        hash.update(chunk);
        done(received > room ? new UserError(msg('That file is too large. Videos can be up to 500 MB.'), 413) : null, chunk);
      },
    });
    // Encrypted as it arrives: the upload never exists on disk as a plain file.
    await saveStream(pipeline(source, limit, () => undefined), part);
    const size = received;
    // The tools that read the picture or video need a real file, so they get a short-lived copy in scratch.
    const found = await inspect(plainPath(part, 'upload')).finally(() => releasePlain('upload'));
    if (size > LIMITS[found.kind]) {
      throw new UserError(found.kind === 'gif' ? msg('A GIF can be up to 15 MB.') : msg('A picture can be up to 40 MB.'), 413);
    }
    const sha = hash.digest('hex');
    const existing = db.prepare(`SELECT ${COLUMNS} FROM social_media WHERE sha = ?`).get(sha);
    if (existing) {
      // After a restore onto another computer the record can outlive its file: adding it again repairs it.
      const stored = mediaPath(dataDir, getSocialMedia(db, Number(existing.id)).file);
      if (!existsSync(stored)) renameSync(part, stored);
      return existing as unknown as SocialMedia;
    }
    const file = `${randomBytes(16).toString('hex')}.${found.extension}`;
    const clean = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 80) || found.kind;
    renameSync(part, join(folder, file));
    const id = Number(db.prepare(
      'INSERT INTO social_media (name, file, mime, kind, size, width, height, duration, sha, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(`${clean}.${found.extension}`, file, found.mime, found.kind, size, found.width, found.height, found.duration, sha, now()).lastInsertRowid);
    audit(db, actor, `social.media.${found.kind}`, `id ${id}`);
    const { file: _file, ...saved } = getSocialMedia(db, id);
    return saved;
  } finally {
    rmSync(part, { force: true });
    rmSync(`${part}.part`, { force: true });
    releasePlain('upload');
  }
}

export function deleteSocialMedia(db: DB, dataDir: string, id: number, actor: string): void {
  const media = db.prepare('SELECT file FROM social_media WHERE id = ?').get(id);
  if (!media) throw new UserError(msg('That picture or video no longer exists.'), 404);
  const used = db.prepare(`SELECT media FROM social_posts WHERE workspace_id = ${db.workspace} AND state NOT IN ${FINISHED}`).all()
    .some((p) => (JSON.parse(p.media as string) as number[]).includes(id));
  const campaign = db.prepare(`SELECT 1 FROM social_releases r, json_each(r.body, '$.posts') p, json_each(p.value, '$.parts') q, json_each(q.value, '$.media') m
    WHERE r.workspace_id = ${db.workspace} AND r.state IN ('waiting','approved') AND m.value = ? LIMIT 1`).get(id);
  if (used || campaign) throw new UserError(msg('A post that is not finished uses this file.'), 409);
  db.prepare('DELETE FROM social_media WHERE id = ?').run(id);
  // A row with a name this app did not make can be removed; whatever it points at is left alone.
  if (isMediaFile(media.file)) rmSync(mediaPath(dataDir, media.file), { force: true });
  audit(db, actor, 'social.media.delete', `id ${id}`);
}
