// Measures and wraps text, and shrinks it to fit its box. Used both to check and to draw.
import type { Font, Glyph } from 'fontkit';

const LINE_HEIGHT = 1.2;
const MIN_SCALE = 0.6;
const SMALLEST = 22;

interface Placed {
  glyph: Glyph;
  /** Position from the start of the line, in page pixels. */
  x: number;
  y: number;
  scale: number;
}

interface Shaped {
  glyphs: Placed[];
  width: number;
}

export interface Line extends Shaped {
  /** Baseline, measured from the top of the box. */
  baseline: number;
}

export interface Layout {
  fits: boolean;
  size: number;
  lines: Line[];
  /** Characters none of the fonts can draw. */
  missing: string[];
}

const INVISIBLE = /[\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFE00-\uFE0F\uFEFF]/g;

function shape(fonts: Font[], text: string, size: number, missing: Set<string>): Shaped {
  // Split into stretches that one font can draw.
  const runs: Array<{ font: Font; text: string }> = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    let font = fonts.find((f) => f.hasGlyphForCodePoint(code));
    if (!font) {
      if (/\s/.test(char)) font = fonts[0]!;
      else {
        missing.add(char);
        continue;
      }
    }
    // Spaces stay with the run they are in, so word spacing matches the chosen font.
    const last = runs.at(-1);
    if (last && last.font === font) last.text += char;
    else runs.push({ font, text: char });
  }
  const glyphs: Placed[] = [];
  let pen = 0;
  for (const run of runs) {
    const scale = size / run.font.unitsPerEm;
    const result = run.font.layout(run.text);
    result.glyphs.forEach((glyph, i) => {
      const at = result.positions[i]!;
      glyphs.push({ glyph, x: pen + at.xOffset * scale, y: -at.yOffset * scale, scale });
      pen += at.xAdvance * scale;
    });
  }
  return { glyphs, width: pen };
}

// Chinese and Japanese have no spaces: a line may break between almost any two characters.
// Korean is written with spaces and is broken there.
const BREAKABLE = /[\u2E80-\u2FFF\u3000-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFF60]/;
/** These may not start a line. */
const CLOSING = /^[、。，．・：；？！）］｝〉》」』】〕…‥ー〜ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ,.!?:;)\]}%％]/;
/** These may not end one. */
const OPENING = /[（［｛〈《「『【〔(\[{]$/;

interface Unit {
  text: string;
  /** Whether a space comes before it when it is not at the start of a line. */
  spaced: boolean;
}

export function breakUnits(paragraph: string): Unit[] {
  const units: Unit[] = [];
  for (const word of paragraph.split(' ').filter(Boolean)) {
    let spaced = true;
    let latin = '';
    const add = (piece: string) => {
      const last = units.at(-1);
      if (last && !spaced && (CLOSING.test(piece) || OPENING.test(last.text))) last.text += piece;
      else units.push({ text: piece, spaced });
      spaced = false;
    };
    for (const char of word) {
      if (!BREAKABLE.test(char)) {
        latin += char;
        continue;
      }
      if (latin) add(latin);
      latin = '';
      add(char);
    }
    if (latin) add(latin);
  }
  return units;
}

function wrap(fonts: Font[], text: string, size: number, width: number, missing: Set<string>) {
  const lines: Shaped[] = [];
  let tooWide = false;
  for (const paragraph of text.split('\n')) {
    let current = '';
    let shaped: Shaped = { glyphs: [], width: 0 };
    for (const unit of breakUnits(paragraph)) {
      const candidate = current ? `${current}${unit.spaced ? ' ' : ''}${unit.text}` : unit.text;
      const next = shape(fonts, candidate, size, missing);
      if (current && next.width > width) {
        lines.push(shaped);
        current = unit.text;
        shaped = shape(fonts, unit.text, size, missing);
      } else {
        current = candidate;
        shaped = next;
      }
      if (shaped.width > width + 0.5) tooWide = true;
    }
    lines.push(shaped);
  }
  return { lines, tooWide };
}

export function layoutText(
  fonts: Font[], input: string, box: { w: number; h: number }, maxSize: number,
): Layout {
  const text = input.normalize('NFC').replace(INVISIBLE, '').replace(/\t/g, ' ').trim();
  const missing = new Set<string>();
  if (!text) return { fits: true, size: maxSize, lines: [], missing: [] };
  const smallest = Math.min(maxSize, Math.max(SMALLEST, Math.round(maxSize * MIN_SCALE)));
  const primary = fonts[0]!;
  const ascent = primary.ascent / primary.unitsPerEm;
  const descent = -primary.descent / primary.unitsPerEm;
  for (let size = maxSize; ; size = Math.max(smallest, size - 2)) {
    const { lines, tooWide } = wrap(fonts, text, size, box.w, missing);
    const lineHeight = size * LINE_HEIGHT;
    const height = lines.length * lineHeight;
    const fits = !tooWide && height <= box.h + 0.5;
    if (fits || size === smallest) {
      const top = (box.h - height) / 2;
      const rise = (lineHeight - (ascent + descent) * size) / 2 + ascent * size;
      return {
        fits, size, missing: [...missing],
        lines: lines.map((line, i) => ({ ...line, baseline: top + i * lineHeight + rise })),
      };
    }
  }
}
