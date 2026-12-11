import {
  DECORATIONS, type Flyer, type FlyerDoc, type FlyerElement, type FlyerProblem, isFormat, MAX_ELEMENTS, pageOf,
  SIZES, type SizeName, type StyleKit,
} from '../shared/flyer.ts';
import { mergeValues, type Part, validateParts } from '../shared/template.ts';
import { displayName, getContact } from './contacts.ts';
import { audit, type DB, now } from './db.ts';
import { fontChain } from './fonts.ts';
import { UserError } from './normalize.ts';
import { drawFlyer, drawFlyerPng, prepareFlyer } from './render.ts';
import { getSettings, languageFor } from './settings.ts';
import { msg } from '../shared/i18n/core.ts';

const bad = (what: string) => new UserError(msg('The flyer is not valid: {what}.', { what: what }));

function number(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(what);
  return Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;
}

/** Colors are placed straight into the drawing, so only plain hex is accepted. */
export function color(value: unknown, what: string, optional = false): string {
  if (optional && value === '') return '';
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) throw bad(what);
  return value.toLowerCase();
}

const mediaId = (value: unknown) => (value === null || value === undefined ? null : number(value, 1, 1e12, 'photo'));

/** Rebuilds the flyer from known fields only. */
export function cleanDoc(db: DB, input: unknown): FlyerDoc {
  const doc = input as FlyerDoc;
  if (!doc?.background || !Array.isArray(doc.elements)) throw bad(msg('it is incomplete'));
  if (doc.elements.length > MAX_ELEMENTS) throw bad(msg('it has more than {MAX_ELEMENTS} items', { MAX_ELEMENTS: MAX_ELEMENTS }));
  if (doc.format !== undefined && !isFormat(doc.format)) throw bad(msg('unknown size'));
  const format = doc.format;
  const page = pageOf({ format });
  const bg = doc.background;
  if (!Object.hasOwn(DECORATIONS, bg.decoration)) throw bad(msg('unknown decoration'));
  if (!Array.isArray(bg.decorationColors) || bg.decorationColors.length > 8) throw bad(msg('decoration colors'));
  const { customFields } = getSettings(db);
  const seen = new Set<string>();
  const elements = doc.elements.map((e): FlyerElement => {
    if (typeof e?.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(e.id) || seen.has(e.id) || e.id === 'background') {
      throw bad(msg('an item has a bad or repeated id'));
    }
    seen.add(e.id);
    const rotate = e.rotate === undefined ? 0 : number(e.rotate, -180, 180, 'turn');
    const box = {
      id: e.id,
      x: number(e.x, -page.width, page.width, 'position'),
      y: number(e.y, -page.height, page.height, 'position'),
      w: number(e.w, 20, page.width * 2, 'width'),
      h: number(e.h, 20, page.height * 2, 'height'),
      ...(rotate ? { rotate } : {}),
    };
    if (e.type === 'shape') {
      return {
        ...box, type: 'shape', color: color(e.color, msg('shape color')), radius: number(e.radius, 0, 1000, 'corners'), opacity: number(e.opacity, 0, 1, 'opacity'),
        kind: e.kind === 'ellipse' ? 'ellipse' : 'rect', border: e.border === undefined ? 0 : number(e.border, 0, 1000, 'border'), filled: e.filled !== false,
      };
    }
    if (e.type === 'photo') return { ...box, type: 'photo', mediaId: mediaId(e.mediaId), radius: number(e.radius, 0, 1000, 'corners') };
    if (e.type !== 'text') throw bad(msg('unknown kind of item'));
    const problems = validateParts(e.parts, customFields);
    if (problems.length) throw new UserError(problems.join(' '));
    if (JSON.stringify(e.parts).length > 3000) throw bad(msg('a text box has too much text'));
    if (typeof e.font !== 'string' || !fontChain(db, e.font, false)) throw bad(msg('unknown font'));
    if (!['left', 'center', 'right'].includes(e.align)) throw bad('alignment');
    return {
      ...box, type: 'text',
      role: ['heading', 'body', 'accent'].includes(e.role) ? e.role : 'body',
      parts: e.parts as Part[], font: e.font, bold: Boolean(e.bold),
      size: number(e.size, 12, 400, msg('text size')), color: color(e.color, msg('text color')),
      align: e.align, uppercase: Boolean(e.uppercase), panel: color(e.panel, msg('panel color'), true),
      ...(e.outline ? { outline: color(e.outline, msg('outline color')), outlineWidth: number(e.outlineWidth ?? 6, 1, 60, msg('outline width')) } : {}),
      ...(e.shadow ? { shadow: color(e.shadow, msg('shadow color')), shadowSize: number(e.shadowSize ?? 8, 1, 80, msg('shadow size')) } : {}),
    };
  });
  return {
    ...(format ? { format } : {}),
    background: {
      ...(bg.transparent ? { transparent: true } : {}),
      color: color(bg.color, msg('background color')), color2: color(bg.color2, msg('background color'), true),
      mediaId: mediaId(bg.mediaId), wash: number(bg.wash, 0, 0.9, 'wash'), decoration: bg.decoration,
      decorationColors: bg.decorationColors.map((c) => color(c, msg('decoration color'))),
      seed: Math.trunc(number(bg.seed, 0, 1e9, 'pattern')),
    },
    elements,
  };
}

const fromRow = (r: Record<string, unknown>): Flyer => ({
  id: r.id as number, name: r.name as string, doc: JSON.parse(r.doc as string), updatedAt: r.updated_at as string,
});

export const listFlyers = (db: DB): Flyer[] =>
  db.prepare('SELECT * FROM flyers WHERE workspace_id = ? ORDER BY updated_at DESC, id DESC').all(db.workspace).map(fromRow);

export function getFlyer(db: DB, id: number): Flyer {
  const row = db.prepare('SELECT * FROM flyers WHERE id = ? AND workspace_id = ?').get(id, db.workspace);
  if (!row) throw new UserError(msg('That flyer no longer exists.'), 404);
  return fromRow(row);
}

export function saveFlyer(db: DB, input: { name?: string; doc?: unknown }, actor: string, id?: number): Flyer {
  const name = String(input.name ?? '').trim().slice(0, 120) || msg('Untitled flyer');
  const doc = JSON.stringify(cleanDoc(db, input.doc));
  let saved = id;
  if (saved) {
    getFlyer(db, saved);
    db.prepare(`UPDATE flyers SET name = ?, doc = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(name, doc, now(), saved);
  } else {
    saved = Number(
      db.prepare('INSERT INTO flyers (workspace_id, name, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(db.workspace, name, doc, now(), now()).lastInsertRowid,
    );
  }
  audit(db, actor, 'flyer.save', `id ${saved}`);
  return getFlyer(db, saved);
}

export function deleteFlyer(db: DB, id: number, actor: string): void {
  getFlyer(db, id);
  const users = db.prepare(`SELECT name FROM campaigns WHERE workspace_id = ${db.workspace} AND flyer_id = ?`).all(id).map((r) => r.name as string);
  if (users.length) throw new UserError(msg('Still attached to: {join}. Remove it from those messages first.', { join: users.join(', ') }), 409);
  db.prepare(`DELETE FROM flyers WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, 'flyer.delete', `id ${id}`);
}

/** With no contact, shows what someone with no details would receive. */
export function valuesFor(db: DB, contactId: number | null): Record<string, string> {
  if (!contactId) return {};
  const contact = getContact(db, contactId);
  return mergeValues(contact, languageFor(db, contact.language));
}

const flyerLanguage = (db: DB, contactId: number | null) => languageFor(db, contactId ? getContact(db, contactId).language : '');

export function contactIdByPhone(db: DB, phone: string): number {
  const row = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND phone = ?').get(db.workspace, phone);
  if (!row) throw new UserError(msg('No contact has that phone number.'), 404);
  return Number(row.id);
}

/** A preview is drawn even when something is wrong, so the person can see what to fix. */
export async function previewDoc(db: DB, doc: unknown, contactId: number | null) {
  const clean = cleanDoc(db, doc);
  const prepared = prepareFlyer(db, clean, valuesFor(db, contactId), flyerLanguage(db, contactId));
  const clear = Boolean(clean.background.transparent);
  const image = clear ? await drawFlyerPng(db, clean, prepared, 'preview') : await drawFlyer(db, clean, prepared, 'preview');
  return {
    image: `data:image/${clear ? 'png' : 'jpeg'};base64,${image.toString('base64')}`,
    transparent: clear,
    problems: prepared.problems satisfies FlyerProblem[],
    forName: contactId ? displayName(getContact(db, contactId)) : '',
  };
}

export async function flyerImage(db: DB, doc: FlyerDoc, contactId: number | null, size: SizeName): Promise<Buffer> {
  if (!Object.hasOwn(SIZES, size)) throw new UserError(msg('Unknown size.'));
  if (size === 'sheet' && doc.format !== 'half') throw new UserError(msg('Two per sheet is for half-page flyers.'));
  const prepared = prepareFlyer(db, doc, valuesFor(db, contactId), flyerLanguage(db, contactId));
  if (size !== 'preview' && prepared.problems.length) {
    throw new UserError(msg('This flyer is not ready: {join}', { join: prepared.problems.map((p) => p.message).join('; ') }), 422);
  }
  return drawFlyer(db, doc, prepared, size);
}

/** The picture as a PNG, so a frame keeps its see-through middle. */
export async function flyerPng(db: DB, doc: FlyerDoc, contactId: number | null, size: SizeName): Promise<Buffer> {
  if (!Object.hasOwn(SIZES, size) || size === 'sheet') throw new UserError(msg('Unknown size.'));
  const prepared = prepareFlyer(db, doc, valuesFor(db, contactId), flyerLanguage(db, contactId));
  if (size !== 'preview' && prepared.problems.length) {
    throw new UserError(msg('This flyer is not ready: {join}', { join: prepared.problems.map((p) => p.message).join('; ') }), 422);
  }
  return drawFlyerPng(db, doc, prepared, size);
}

export function saveStyleKit(db: DB, input: Partial<StyleKit>, actor: string): StyleKit {
  const current = getSettings(db).styleKit;
  const next: StyleKit = { ...current };
  for (const key of ['primary', 'accent', 'ink', 'paper'] as const) {
    if (input[key] !== undefined) next[key] = color(input[key], `${key} color`);
  }
  for (const key of ['headingFont', 'bodyFont'] as const) {
    if (input[key] === undefined) continue;
    if (!fontChain(db, String(input[key]), false)) throw new UserError(msg('Unknown font.'));
    next[key] = String(input[key]);
  }
  if (input.signature !== undefined) {
    next.signature = String(input.signature).trim().slice(0, 120);
    const problems = validateParts([{ type: 'text', text: next.signature }], []);
    if (problems.length) throw new UserError(msg('The signature looks like it contains a placeholder.'));
  }
  db.prepare("INSERT INTO settings (workspace_id, key, value) VALUES (?, 'styleKit', ?) ON CONFLICT DO UPDATE SET value = excluded.value")
    .run(db.workspace, JSON.stringify(next));
  audit(db, actor, 'style.update');
  return next;
}
