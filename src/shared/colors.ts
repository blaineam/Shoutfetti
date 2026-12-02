// Ready-made color looks and named colors for the flyer builder, and a readability check.
import { msg } from './i18n/core.ts';

export interface Palette {
  key: string;
  name: string;
  paper: string;
  primary: string;
  accent: string;
  ink: string;
}

/** One tap recolors a whole flyer: background, headings, accents and writing. */
export const PALETTES: Palette[] = [
  { key: 'plum', name: msg('Plum and rose'), paper: '#fff7fb', primary: '#6d28d9', accent: '#db2777', ink: '#1d1530' },
  { key: 'ocean', name: msg('Ocean'), paper: '#f1f8ff', primary: '#0b5fa5', accent: '#0e9aa7', ink: '#10263a' },
  { key: 'forest', name: msg('Forest'), paper: '#f4f9f2', primary: '#1f6b3a', accent: '#8a5a2b', ink: '#16251b' },
  { key: 'berry', name: msg('Berry'), paper: '#fff5f7', primary: '#a3123f', accent: '#5b21b6', ink: '#2a1019' },
  { key: 'sunset', name: msg('Sunset'), paper: '#fff6f0', primary: '#c2410c', accent: '#be185d', ink: '#2b1a12' },
  { key: 'garden', name: msg('Garden'), paper: '#f7fbf4', primary: '#4d7c0f', accent: '#c026d3', ink: '#1c2412' },
  { key: 'night', name: msg('Midnight'), paper: '#14182b', primary: '#c7d2fe', accent: '#f472b6', ink: '#ffffff' },
  { key: 'slate', name: msg('Slate'), paper: '#f6f7f9', primary: '#334155', accent: '#0f766e', ink: '#111827' },
  { key: 'blush', name: msg('Blush'), paper: '#fdf2f4', primary: '#9d174d', accent: '#7c3aed', ink: '#3b1021' },
  { key: 'holiday', name: msg('Holiday'), paper: '#fbf6f1', primary: '#9f1239', accent: '#166534', ink: '#2a1710' },
  { key: 'coast', name: msg('Coast'), paper: '#f0fbfb', primary: '#0f766e', accent: '#e11d48', ink: '#0f2a2a' },
  { key: 'classic', name: msg('Black and white'), paper: '#ffffff', primary: '#111827', accent: '#4b5563', ink: '#111827' },
];

export interface NamedColor { hex: string; name: string }

/** A friendly set to pick from, in the order people look for them. */
export const NAMED_COLORS: NamedColor[] = [
  { hex: '#ffffff', name: msg('White') }, { hex: '#e5e7eb', name: msg('Light gray') }, { hex: '#6b7280', name: msg('Gray') }, { hex: '#111827', name: msg('Black') },
  { hex: '#fecdd3', name: msg('Pink') }, { hex: '#e11d48', name: msg('Red') }, { hex: '#9f1239', name: msg('Dark red') }, { hex: '#ea580c', name: msg('Orange') },
  { hex: '#bbf7d0', name: msg('Mint') }, { hex: '#16a34a', name: msg('Green') }, { hex: '#14532d', name: msg('Dark green') }, { hex: '#0d9488', name: msg('Teal') },
  { hex: '#bae6fd', name: msg('Sky') }, { hex: '#2563eb', name: msg('Blue') }, { hex: '#1e3a8a', name: msg('Navy') }, { hex: '#7c3aed', name: msg('Purple') },
  { hex: '#c4b5fd', name: msg('Lavender') }, { hex: '#db2777', name: msg('Magenta') }, { hex: '#92400e', name: msg('Brown') }, { hex: '#fde7d9', name: msg('Peach') },
];

const hex6 = (hex: string): [number, number, number] | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export function luminance(hex: string): number {
  const rgb = hex6(hex);
  return rgb ? 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]) : 1;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Flyer text is big, so 3:1 (the large-text bar) is what counts as readable. */
export const READABLE = 3;
export const isReadable = (text: string, behind: string): boolean => contrast(text, behind) >= READABLE;

/** Black or white, whichever reads better on this color. */
export const readableOn = (behind: string): string => (contrast('#111827', behind) >= contrast('#ffffff', behind) ? '#111827' : '#ffffff');

const distance = (a: string, b: string): number => {
  const x = hex6(a);
  const y = hex6(b);
  return x && y ? (x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2 : Infinity;
};

/** The closest friendly name, so any color can be shown in words. */
export function colorName(hex: string): string {
  let best = NAMED_COLORS[0]!;
  for (const c of NAMED_COLORS) if (distance(c.hex, hex) < distance(best.hex, hex)) best = c;
  return best.name;
}

export const normalizeHex = (text: string): string | null => {
  const t = text.trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{3}$/i.test(t)) return `#${[...t.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  return /^#[0-9a-f]{6}$/i.test(t) ? t.toLowerCase() : null;
};

/** A name for one swatch: exact for the named colors, nearest plus the code for any other shade. */
export const swatchName = (hex: string): string =>
  NAMED_COLORS.find((c) => c.hex === hex)?.name ?? `${colorName(hex)} ${hex}`;
