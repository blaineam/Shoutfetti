// Uploaded photos and fonts live in the database, so every backup includes them.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { MediaItem } from '../shared/flyer.ts';
import { audit, type DB, now } from './db.ts';
import { parseFont } from './fonts.ts';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const MAX_FONT_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const PHOTO_EDGE = 2200;
const COLUMNS = 'id, kind, name, length(data) AS bytes, width, height';

export const listMedia = (db: DB): MediaItem[] =>
  db.prepare(`SELECT ${COLUMNS} FROM media WHERE workspace_id = ${db.workspace} ORDER BY id DESC`).all() as unknown as MediaItem[];

function store(db: DB, kind: 'photo' | 'font', name: string, data: Uint8Array, width: number | null, height: number | null, actor: string): MediaItem {
  const total = Number(db.prepare(`SELECT coalesce(sum(length(data)), 0) AS n FROM media WHERE workspace_id = ${db.workspace}`).get()!.n);
  if (total + data.length > MAX_TOTAL_BYTES) {
    throw new UserError(msg('Your photos and fonts have reached 200 MB. Delete some you no longer use.'));
  }
  const sha = createHash('sha256').update(data).digest('hex');
  const existing = db.prepare(`SELECT ${COLUMNS} FROM media WHERE workspace_id = ${db.workspace} AND kind = ? AND sha = ?`).get(kind, sha);
  if (existing) return existing as unknown as MediaItem;
  const clean = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) || kind;
  const id = Number(
    db.prepare(`INSERT INTO media (workspace_id, kind, name, data, sha, width, height, created_at) VALUES (${db.workspace},?,?,?,?,?,?,?)`)
      .run(kind, clean, data, sha, width, height, now()).lastInsertRowid,
  );
  audit(db, actor, `media.add.${kind}`, `id ${id}`);
  return db.prepare(`SELECT ${COLUMNS} FROM media WHERE workspace_id = ${db.workspace} AND id = ?`).get(id) as unknown as MediaItem;
}

/** Photos are turned upright, shrunk and re-saved, which also drops location and camera details. */
export async function addPhoto(db: DB, name: string, input: Uint8Array, actor: string): Promise<MediaItem> {
  if (input.length > MAX_PHOTO_BYTES) throw new UserError(msg('That photo is over 20 MB.'), 413);
  let result: { data: Buffer; info: { width: number; height: number } };
  try {
    const image = sharp(input, { limitInputPixels: 60_000_000 });
    // Checking the real format keeps SVG and other active formats out.
    const { format, hasAlpha } = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format ?? '')) throw new Error('format');
    const resized = image.rotate().resize(PHOTO_EDGE, PHOTO_EDGE, { fit: 'inside', withoutEnlargement: true });
    result = await (hasAlpha ? resized.png() : resized.jpeg({ quality: 88 })).toBuffer({ resolveWithObject: true });
  } catch {
    throw new UserError(msg('That photo could not be read. Use a JPEG, PNG or WebP picture.'));
  }
  return store(db, 'photo', name, result.data, result.info.width, result.info.height, actor);
}

export function addFont(db: DB, name: string, data: Uint8Array, actor: string): MediaItem {
  if (data.length > MAX_FONT_BYTES) throw new UserError(msg('That font is over 5 MB.'), 413);
  try {
    const font = parseFont(data);
    // Make sure it can really draw letters before accepting it.
    if (!font.hasGlyphForCodePoint(0x41) || !font.layout('Aa').glyphs[0]!.path.toSVG()) throw new Error('empty');
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(msg('That font cannot draw ordinary letters.'));
  }
  return store(db, 'font', name, data, null, null, actor);
}

export async function photoThumbnail(db: DB, id: number): Promise<Buffer> {
  const row = db.prepare(`SELECT data FROM media WHERE id = ? AND kind = 'photo' AND workspace_id = ${db.workspace}`).get(id);
  if (!row) throw new UserError(msg('That photo no longer exists.'), 404);
  return sharp(row.data as Uint8Array).resize(240, 240, { fit: 'cover' }).flatten({ background: '#ffffff' }).jpeg({ quality: 75 }).toBuffer();
}

export function deleteMedia(db: DB, id: number, actor: string): void {
  const item = db.prepare(`SELECT kind FROM media WHERE id = ? AND workspace_id = ${db.workspace}`).get(id);
  if (!item) throw new UserError(msg('That file no longer exists.'), 404);
  const users = db.prepare(`SELECT name, doc FROM flyers WHERE workspace_id = ${db.workspace}`).all().filter((f) => {
    const doc = JSON.parse(f.doc as string);
    return item.kind === 'font'
      ? doc.elements.some((e: { font?: string }) => e.font === `upload:${id}`)
      : doc.background.mediaId === id || doc.elements.some((e: { mediaId?: number }) => e.mediaId === id);
  }).map((f) => f.name as string);
  // A send still going out draws from its own copy of the flyer, which needs these files too.
  const sending = db.prepare(`SELECT r.flyer_doc FROM runs r JOIN campaigns c ON c.id = r.campaign_id WHERE c.workspace_id = ${db.workspace} AND r.flyer_doc != '' AND r.state IN ('scheduled','sending','paused','held')`).all();
  if (sending.some((r) => new RegExp(item.kind === 'font' ? `"upload:${id}"` : `"mediaId":${id}[,}]`).test(r.flyer_doc as string))) {
    users.push(msg('a send that is not finished'));
  }
  const kit = db.prepare(`SELECT value FROM settings WHERE workspace_id = ${db.workspace} AND key = 'styleKit'`).get();
  if (kit && (kit.value as string).includes(`"upload:${id}"`)) users.push(msg('your style'));
  if (users.length) throw new UserError(msg('Still used by: {join}', { join: users.join(', ') }), 409);
  db.prepare(`DELETE FROM media WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, `media.delete.${item.kind}`, `id ${id}`);
}
