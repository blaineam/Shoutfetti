// Fonts are read here and drawn as shapes, so a flyer looks the same on every computer.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as fontkit from 'fontkit';
import type { FontChoice } from '../shared/flyer.ts';
import type { DB } from './db.ts';
import { UserError } from './normalize.ts';

/** All under the SIL Open Font License, installed from the @fontsource packages. */
const BUILT_IN: Array<[id: string, name: string, hasBold: boolean]> = [
  ['playfair-display', 'Playfair Display', true],
  ['lora', 'Lora', true],
  ['montserrat', 'Montserrat', true],
  ['nunito', 'Nunito', true],
  ['fredoka', 'Fredoka', true],
  ['bebas-neue', 'Bebas Neue', false],
  ['dancing-script', 'Dancing Script', true],
  ['great-vibes', 'Great Vibes', false],
  ['pacifico', 'Pacifico', false],
  ['caveat', 'Caveat', true],
  ['oswald', 'Oswald', true],
  ['raleway', 'Raleway', true],
  ['poppins', 'Poppins', true],
  ['merriweather', 'Merriweather', true],
  ['cinzel', 'Cinzel', true],
  ['quicksand', 'Quicksand', true],
  ['comfortaa', 'Comfortaa', true],
  ['amatic-sc', 'Amatic SC', true],
  ['baloo-2', 'Baloo 2', true],
  ['lobster', 'Lobster', false],
  ['satisfy', 'Satisfy', false],
  ['sacramento', 'Sacramento', false],
  ['abril-fatface', 'Abril Fatface', false],
  ['permanent-marker', 'Permanent Marker', false],
  ['shadows-into-light', 'Shadows Into Light', false],
];
const FALLBACK = 'nunito';

const require = createRequire(import.meta.url);
const cache = new Map<string, fontkit.Font>();

export function parseFont(data: Uint8Array): fontkit.Font {
  let font: fontkit.Font | fontkit.FontCollection;
  try {
    font = fontkit.create(Buffer.from(data));
  } catch {
    throw new UserError('That is not a font file Shoutfetti can read. Use TTF, OTF, WOFF or WOFF2.');
  }
  if ('fonts' in font) throw new UserError('Font collections are not supported. Choose a single font file.');
  return font;
}

/** A few fonts ship without the extra European letters; those just have the one file. */
function builtInFile(id: string, subset: 'latin' | 'latin-ext', weight: 400 | 700): fontkit.Font | null {
  const key = `${id}-${subset}-${weight}`;
  let font = cache.get(key);
  if (!font) {
    const root = dirname(require.resolve(`@fontsource/${id}/package.json`));
    const file = join(root, 'files', `${key}-normal.woff`);
    if (subset === 'latin-ext' && !existsSync(file)) return null;
    font = parseFont(readFileSync(file));
    cache.set(key, font);
  }
  return font;
}

const builtInChain = (id: string, bold: boolean) => {
  const hasBold = BUILT_IN.find(([each]) => each === id)![2];
  const weight = bold && hasBold ? 700 : 400;
  return [builtInFile(id, 'latin', weight), builtInFile(id, 'latin-ext', weight)].filter((f): f is fontkit.Font => f !== null);
};

export function listFonts(db: DB): FontChoice[] {
  const uploaded = db.prepare(`SELECT id, name FROM media WHERE workspace_id = ${db.workspace} AND kind = 'font' ORDER BY name`).all();
  return [
    ...BUILT_IN.map(([id, name, hasBold]) => ({ id, name, hasBold, builtIn: true })),
    ...uploaded.map((r) => ({ id: `upload:${r.id}`, name: r.name as string, hasBold: false, builtIn: false })),
  ];
}

/** Japanese, Korean and Simplified Chinese. Large, so read only when a flyer needs them. */
const CJK = { ja: ['noto-sans-jp', 'japanese'], ko: ['noto-sans-kr', 'korean'], zh: ['noto-sans-sc', 'chinese-simplified'] } as const;

/**
 * Japanese and Chinese share many characters but draw some of them differently, so the
 * reader's own language comes first.
 */
export function cjkFonts(language: string, bold: boolean): fontkit.Font[] {
  const order = language === 'ja' ? (['ja', 'zh', 'ko'] as const) : language === 'ko' ? (['ko', 'zh', 'ja'] as const) : (['zh', 'ja', 'ko'] as const);
  return order.map((key) => {
    const [name, subset] = CJK[key];
    const id = `${name}-${subset}-${bold ? 700 : 400}`;
    let font = cache.get(id);
    if (!font) {
      const root = dirname(require.resolve(`@fontsource/${name}/package.json`));
      font = parseFont(readFileSync(join(root, 'files', `${id}-normal.woff`)));
      cache.set(id, font);
    }
    return font;
  });
}

/**
 * The fonts to try, in order, for each letter. Returns null if the chosen font no longer exists.
 * Uploaded fonts are cached by id; ids are never reused.
 */
export function fontChain(db: DB, id: string, bold: boolean): fontkit.Font[] | null {
  const fallback = builtInChain(FALLBACK, bold);
  if (BUILT_IN.some(([each]) => each === id)) return [...builtInChain(id, bold), ...fallback];
  const mediaId = id.match(/^upload:(\d+)$/)?.[1];
  if (!mediaId) return null;
  const row = db.prepare(`SELECT data, sha FROM media WHERE id = ? AND kind = 'font' AND workspace_id = ${db.workspace}`).get(Number(mediaId));
  if (!row) return null;
  const key = `upload-${row.sha}`;
  let font = cache.get(key);
  if (!font) {
    font = parseFont(row.data as Uint8Array);
    cache.set(key, font);
  }
  return [font, ...fallback];
}
