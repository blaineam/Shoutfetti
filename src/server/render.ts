// One renderer for previews and for the real image: page -> SVG shapes -> JPEG.
import sharp from 'sharp';
import { type FlyerDoc, type FlyerElement, type FlyerProblem, outputScale, pageOf, type SizeName, type TextElement } from '../shared/flyer.ts';
import { render as renderParts } from '../shared/template.ts';
import type { DB } from './db.ts';
import { decorationSvg } from './decorations.ts';
import { cjkFonts, fontChain } from './fonts.ts';
import { type Layout, layoutText } from './layout.ts';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

/** Many carriers shrink or reject larger pictures. */
export const MMS_BYTE_LIMIT = 600_000;
const PANEL_PADDING = 20;

interface Prepared {
  /** Text layouts by element id. */
  texts: Map<string, Layout>;
  /** What each text element says, for detecting changes. */
  wording: string[];
  problems: FlyerProblem[];
}

export const NEEDS_CJK = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

const photoExists = (db: DB, id: number) =>
  Boolean(db.prepare(`SELECT 1 FROM media WHERE id = ? AND kind = 'photo' AND workspace_id = ${db.workspace}`).get(id));

/**
 * Works out every piece of text for one person and says what is wrong, without drawing anything.
 * A flyer with any problem must not be sent or exported for that person.
 */
export function prepareFlyer(db: DB, doc: FlyerDoc, values: Record<string, string>, language = 'en'): Prepared {
  const texts = new Map<string, Layout>();
  const wording: string[] = [];
  const problems: FlyerProblem[] = [];
  const add = (elementId: string, message: string) => problems.push({ elementId, message });
  if (doc.background.mediaId && !photoExists(db, doc.background.mediaId)) add('background', msg('The background photo is missing.'));
  for (const element of doc.elements) {
    if (element.type === 'photo') {
      if (!element.mediaId) add(element.id, msg('A photo box is empty. Choose a photo or remove the box.'));
      else if (!photoExists(db, element.mediaId)) add(element.id, msg('A photo is missing.'));
      continue;
    }
    if (element.type !== 'text') continue;
    const result = renderParts(element.parts, values);
    // An empty box is fine (an optional line); anything resembling a placeholder is not.
    if (result.blocked && result.text) add(element.id, result.blocked);
    const text = element.uppercase ? result.text.toLocaleUpperCase('en-US') : result.text;
    wording.push(text);
    const fonts = fontChain(db, element.font, element.bold);
    if (!fonts) {
      add(element.id, msg('A font used here has been removed. Choose another.'));
      continue;
    }
    // The large fonts for these scripts are loaded only when the words need them.
    const chain = NEEDS_CJK.test(text) ? [...fonts, ...cjkFonts(language, element.bold)] : fonts;
    const layout = layoutText(chain, text, inner(element), element.size);
    texts.set(element.id, layout);
    const quoted = `“${text.replace(/\s+/g, ' ').slice(0, 40)}${text.length > 40 ? '…' : ''}”`;
    if (layout.missing.length) add(element.id, msg('The font cannot draw {join} in {quoted}', { join: layout.missing.join(' '), quoted: quoted }));
    if (!layout.fits) add(element.id, msg('{quoted} does not fit its box', { quoted: quoted }));
  }
  return { texts, wording, problems };
}

const inner = (e: TextElement) => {
  const pad = e.panel ? PANEL_PADDING : 0;
  return { w: Math.max(1, e.w - pad * 2), h: Math.max(1, e.h - (e.panel ? pad : 0)) };
};

const round = (n: number) => Math.round(n * 100) / 100;

/** Draws laid-out words as shapes, starting at a point, in a box of a given width. */
export function drawLayout(layout: Layout, left: number, top: number, width: number, align: TextElement['align'], color: string, paint = `fill="${color}"`, strokePx = 0): string {
  let out = `<g ${paint}>`;
  for (const line of layout.lines) {
    const spare = width - line.width;
    const start = left + (align === 'left' ? 0 : align === 'right' ? spare : spare / 2);
    for (const { glyph, x, y, scale } of line.glyphs) {
      const path = glyph.path.toSVG();
      if (!path) continue;
      // Font outlines point upward; the page points downward.
      // The stroke lives inside the glyph's scaled space, so it is divided by the scale to come out as page pixels.
      const stroke = strokePx ? ` stroke-width="${round(strokePx / scale)}"` : '';
      out += `<path transform="translate(${round(start + x)} ${round(top + line.baseline + y)}) scale(${scale} ${-scale})"${stroke} d="${path}"/>`;
    }
  }
  return `${out}</g>`;
}

function textSvg(element: TextElement, layout: Layout, index: number, defs: string[]): string {
  const box = inner(element);
  const left = element.x + (element.w - box.w) / 2;
  const top = element.y + (element.h - box.h) / 2;
  const panel = element.panel
    ? `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" rx="${Math.min(36, element.h / 2)}" fill="${element.panel}"/>`
    : '';
  const draw = (paint?: string, strokePx = 0) => drawLayout(layout, left, top, box.w, element.align, element.color, paint, strokePx);
  // A shadow is the same letters in another color, moved down and right and blurred; an outline is drawn behind the fill so the letters keep their shape.
  if (element.shadow && element.shadowSize) {
    defs.push(`<filter id="blur${index}" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${round(element.shadowSize * 0.45)}"/></filter>`);
  }
  const shadow = element.shadow && element.shadowSize
    ? `<g filter="url(#blur${index})" transform="translate(${round(element.shadowSize * 0.5)} ${round(element.shadowSize * 0.6)})" opacity="0.8">${draw(`fill="${element.shadow}" stroke="${element.shadow}" stroke-linejoin="round"`, element.outline && element.outlineWidth ? element.outlineWidth * 2 : 0)}</g>`
    : '';
  const outline = element.outline && element.outlineWidth
    ? draw(`fill="${element.outline}" stroke="${element.outline}" stroke-linejoin="round"`, element.outlineWidth * 2)
    : '';
  return panel + shadow + outline + draw();
}

async function photoData(db: DB, id: number, width: number, height: number): Promise<string> {
  const row = db.prepare(`SELECT data FROM media WHERE id = ? AND kind = 'photo' AND workspace_id = ${db.workspace}`).get(id);
  if (!row) return '';
  const data = await sharp(row.data as Uint8Array)
    .resize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), { fit: 'cover' })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
  return `data:image/jpeg;base64,${data.toString('base64')}`;
}

/** Turns an element about its own middle, when it has been tilted. */
const turned = (e: FlyerElement, svg: string) =>
  e.rotate ? `<g transform="rotate(${round(e.rotate)} ${round(e.x + e.w / 2)} ${round(e.y + e.h / 2)})">${svg}</g>` : svg;

function shapeSvg(e: Extract<FlyerElement, { type: 'shape' }>): string {
  const border = Math.min(e.border ?? 0, Math.min(e.w, e.h) / 2);
  const inset = border / 2;
  const x = e.x + inset;
  const y = e.y + inset;
  const w = e.w - border;
  const h = e.h - border;
  const paint = `fill="${e.filled === false ? 'none' : e.color}"${border ? ` stroke="${e.color}" stroke-width="${border}"` : ''} opacity="${e.opacity}"`;
  return e.kind === 'ellipse'
    ? `<ellipse cx="${round(x + w / 2)}" cy="${round(y + h / 2)}" rx="${round(w / 2)}" ry="${round(h / 2)}" ${paint}/>`
    : `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" rx="${Math.min(e.radius, w / 2, h / 2)}" ${paint}/>`;
}

/** Every value placed in this SVG is a number or a color that validation has checked. */
async function pageSvg(db: DB, doc: FlyerDoc, prepared: Prepared, scale: number): Promise<string> {
  const page = pageOf(doc);
  const { background: bg } = doc;
  const defs: string[] = [];
  const body: string[] = [];
  const full = `width="${page.width}" height="${page.height}"`;
  if (bg.color2) {
    defs.push(`<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg.color}"/><stop offset="1" stop-color="${bg.color2}"/></linearGradient>`);
  }
  const fill = bg.color2 ? 'url(#bg)' : bg.color;
  if (!bg.transparent) {
    body.push(`<rect ${full} fill="${fill}"/>`);
    if (bg.mediaId) {
      const href = await photoData(db, bg.mediaId, page.width * scale, page.height * scale);
      if (href) body.push(`<image ${full} href="${href}" preserveAspectRatio="xMidYMid slice"/><rect ${full} fill="${fill}" opacity="${bg.wash}"/>`);
    }
  }
  body.push(decorationSvg(bg.decoration, bg.decorationColors, bg.seed, page));
  for (const [index, element] of doc.elements.entries()) {
    if (element.type === 'shape') {
      body.push(turned(element, shapeSvg(element)));
    } else if (element.type === 'photo') {
      const href = element.mediaId ? await photoData(db, element.mediaId, element.w * scale, element.h * scale) : '';
      const rect = `x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}"`;
      if (href) {
        defs.push(`<clipPath id="clip${index}"><rect ${rect} rx="${element.radius}"/></clipPath>`);
        body.push(turned(element, `<image ${rect} href="${href}" preserveAspectRatio="none" clip-path="url(#clip${index})"/>`));
      } else {
        body.push(turned(element, `<rect ${rect} rx="${element.radius}" fill="#888888" opacity="0.25"/>`));
      }
    } else {
      const layout = prepared.texts.get(element.id);
      if (layout) body.push(turned(element, textSvg(element, layout, index, defs)));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(page.width * scale)}" height="${Math.round(page.height * scale)}" viewBox="0 0 ${page.width} ${page.height}"><defs>${defs.join('')}</defs>${body.join('')}</svg>`;
}

const toJpeg = (svg: string, quality: number, width?: number) => {
  // "unlimited" allows large embedded photos; the SVG is built here, never supplied by anyone.
  let image = sharp(Buffer.from(svg), { unlimited: true }).flatten({ background: '#ffffff' });
  if (width) image = image.resize(width);
  return image.jpeg({ quality, mozjpeg: true }).toBuffer();
};

/** The picture with see-through parts kept, for frames. */
export async function drawFlyerPng(db: DB, doc: FlyerDoc, prepared: Prepared, size: SizeName): Promise<Buffer> {
  const svg = await pageSvg(db, doc, prepared, outputScale(size, pageOf(doc)));
  return sharp(Buffer.from(svg), { unlimited: true }).png({ compressionLevel: 9 }).toBuffer();
}

/** Two copies side by side on one landscape letter page (11 by 8.5 inches at 300 dots per inch), with a faint line to cut along. */
async function twoUp(page: Buffer): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(page).metadata();
  const sheet = { width: 3300, height: 2550 };
  const fitted = await sharp(page).resize({ width: sheet.width / 2, height: sheet.height, fit: 'inside' }).toBuffer();
  const meta = await sharp(fitted).metadata();
  const w = meta.width ?? width;
  const h = meta.height ?? height;
  const top = Math.round((sheet.height - h) / 2);
  const left = Math.round((sheet.width / 2 - w) / 2);
  const cut = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${sheet.width}" height="${sheet.height}"><line x1="${sheet.width / 2}" y1="0" x2="${sheet.width / 2}" y2="${sheet.height}" stroke="#bbbbbb" stroke-width="2" stroke-dasharray="14 14"/></svg>`);
  return sharp({ create: { ...sheet, channels: 3, background: '#ffffff' } })
    .composite([{ input: fitted, left, top }, { input: fitted, left: left + sheet.width / 2, top }, { input: cut }])
    .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

export async function drawFlyer(db: DB, doc: FlyerDoc, prepared: Prepared, size: SizeName): Promise<Buffer> {
  const svg = await pageSvg(db, doc, prepared, outputScale(size, pageOf(doc)));
  if (size === 'preview') return toJpeg(svg, 80);
  if (size === 'share') return toJpeg(svg, 92);
  if (size === 'large') return toJpeg(svg, 90);
  if (size === 'sheet') return twoUp(await toJpeg(svg, 92));
  const width = Math.round(pageOf(doc).width * outputScale(size, pageOf(doc)));
  for (const [quality, scale] of [[85, 1], [75, 1], [65, 1], [65, 0.83], [55, 0.75], [50, 0.67]] as const) {
    const image = await toJpeg(svg, quality, scale === 1 ? undefined : Math.round(width * scale));
    if (image.length <= MMS_BYTE_LIMIT) return image;
  }
  throw new UserError(msg('This flyer is too detailed to fit in a text message. Use a simpler photo.'));
}
