// A flyer is data: a background and a stack of elements on a 1080 x 1350 page (4:5).
import { msg } from './i18n/core.ts';
import type { Part } from './template.ts';

/** The shape every flyer had before there were other sizes. */
export const PAGE = { width: 1080, height: 1350 } as const;
export const MAX_ELEMENTS = 40;

export type FormatGroup = 'post' | 'profile' | 'cover' | 'print';
/** Where the middle of a picture stays visible on a phone, as fractions of the whole. */
export interface SafeArea { x: number; y: number; w: number; h: number; round?: boolean }

/**
 * Sizes for the places a flyer is used. Platforms change their sizes now and then, so these are
 * the commonly recommended ones, drawn large enough to stay sharp.
 */
export const FORMATS = {
  portrait: { width: 1080, height: 1350, group: 'post', label: msg('Post, tall (4:5)'), note: msg('Facebook, Instagram, Threads and texts.') },
  square: { width: 1080, height: 1080, group: 'post', label: msg('Post, square'), note: msg('Works nearly everywhere.') },
  story: { width: 1080, height: 1920, group: 'post', label: msg('Story or reel (9:16)'), note: msg('Keep words away from the top and bottom, where buttons cover them.'), safe: { x: 0.06, y: 0.12, w: 0.88, h: 0.72 } },
  wide: { width: 1920, height: 1080, group: 'post', label: msg('Wide picture (16:9)'), note: msg('Video covers and link pictures.') },
  half: { width: 825, height: 1275, group: 'print', label: msg('Print, half page'), note: msg('5.5 by 8.5 inches. “Two per sheet” puts two copies on one landscape letter page, ready to cut in half.') },
  letter: { width: 1275, height: 1650, group: 'print', label: msg('Print, letter paper'), note: msg('8.5 by 11 inches. Use “Print or large” for the sharpest copy.') },
  profile: { width: 1080, height: 1080, group: 'profile', label: msg('Profile picture'), note: msg('Every network crops it to a circle, so the corners are cut off.'), safe: { x: 0, y: 0, w: 1, h: 1, round: true } },
  'cover-facebook': { width: 1640, height: 624, group: 'cover', label: msg('Facebook cover'), note: msg('Phones show less of the sides than computers.'), safe: { x: 0.11, y: 0.06, w: 0.78, h: 0.88 } },
  'cover-x': { width: 1500, height: 500, group: 'cover', label: msg('X header'), note: msg('Your profile picture covers the lower left.'), safe: { x: 0.24, y: 0.14, w: 0.72, h: 0.72 } },
  'cover-linkedin': { width: 1584, height: 396, group: 'cover', label: msg('LinkedIn banner'), note: msg('Your profile picture covers the lower left.'), safe: { x: 0.26, y: 0.1, w: 0.7, h: 0.8 } },
  'cover-youtube': { width: 2560, height: 1440, group: 'cover', label: msg('YouTube banner'), note: msg('Only the middle shows on every screen.'), safe: { x: 0.198, y: 0.353, w: 0.604, h: 0.294 } },
  'cover-bluesky': { width: 3000, height: 1000, group: 'cover', label: msg('Bluesky banner'), note: msg('Your profile picture covers the lower left.'), safe: { x: 0.24, y: 0.12, w: 0.72, h: 0.76 } },
  'cover-pinterest': { width: 1600, height: 900, group: 'cover', label: msg('Pinterest cover'), note: msg('A wide picture above your boards.'), safe: { x: 0.06, y: 0.1, w: 0.88, h: 0.8 } },
} as const satisfies Record<string, { width: number; height: number; group: FormatGroup; label: string; note: string; safe?: SafeArea }>;
export type FormatKey = keyof typeof FORMATS;

export const GROUPS: Record<FormatGroup, string> = {
  post: msg('Posts and stories'), profile: msg('Profile pictures and frames'), cover: msg('Covers and banners'), print: msg('Print'),
};

export const isFormat = (value: unknown): value is FormatKey => typeof value === 'string' && Object.hasOwn(FORMATS, value);

/** The size of one flyer's page. */
export const pageOf = (doc: { format?: FormatKey }): { width: number; height: number } => FORMATS[doc.format ?? 'portrait'];

/** The most a picture is ever drawn at, whichever way it is wide. */
const LONGEST_SIDE = { preview: 675, mms: 1350 } as const;
const LARGEST = 4096;

/** How much to multiply the page's own pixels by for a given kind of picture. */
export function outputScale(size: SizeName, page: { width: number; height: number }): number {
  const longest = Math.max(page.width, page.height);
  if (size === 'preview') return LONGEST_SIDE.preview / longest;
  if (size === 'mms') return Math.min(1, LONGEST_SIDE.mms / longest);
  if (size === 'share') return 1;
  return Math.min(2, LARGEST / longest);
}

export const DECORATIONS = {
  none: msg('None'), confetti: msg('Confetti'), snow: msg('Snow'), hearts: msg('Hearts'), petals: msg('Petals'),
  leaves: msg('Leaves'), sparkles: msg('Sparkles'), dots: msg('Dots'), balloons: msg('Balloons'),
  stars: msg('Stars'), flowers: msg('Flowers'), bubbles: msg('Bubbles'),
  fireworks: msg('Fireworks'), palms: msg('Palm trees'), tropical: msg('Tropical'), summer: msg('Summer'),
  beach: msg('Beach'), mountains: msg('Mountains'), camping: msg('Camping'), forest: msg('Forest'),
  football: msg('Football'), soccer: msg('Soccer'), basketball: msg('Basketball'), dice: msg('Dice'),
} as const;
export type Decoration = keyof typeof DECORATIONS;

export const SIZES = {
  preview: { label: msg('Preview') },
  mms: { label: msg('Text message') },
  share: { label: msg('Social post') },
  large: { label: msg('Print or large') },
  /** Two copies of a half-page flyer side by side on one landscape letter page. */
  sheet: { label: msg('Two per sheet') },
} as const;
export type SizeName = keyof typeof SIZES;

/** What a "role" means to "Apply my style". */
export type Role = 'heading' | 'body' | 'accent';

interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees clockwise around the middle of the box. */
  rotate?: number;
}

export interface TextElement extends Box {
  type: 'text';
  role: Role;
  parts: Part[];
  font: string;
  bold: boolean;
  /** The largest size used. Long text shrinks from here, within limits. */
  size: number;
  color: string;
  align: 'left' | 'center' | 'right';
  uppercase: boolean;
  /** A rounded panel behind the text, or '' for none. */
  panel: string;
  /** A line around each letter, in this color; '' or missing for none. */
  outline?: string;
  /** How thick the outline is, in page pixels. */
  outlineWidth?: number;
  /** A soft shadow under the letters, in this color; '' or missing for none. */
  shadow?: string;
  /** How far the shadow falls and spreads, in page pixels. */
  shadowSize?: number;
}

export interface PhotoElement extends Box {
  type: 'photo';
  mediaId: number | null;
  radius: number;
}

export interface ShapeElement extends Box {
  type: 'shape';
  color: string;
  radius: number;
  opacity: number;
  /** A box (the default) or an oval; a circle is an oval with equal sides. */
  kind?: 'rect' | 'ellipse';
  /** Width of a line around the edge, drawn inside the box. 0 for none. */
  border?: number;
  /** False leaves the middle open, for a ring or an outline. */
  filled?: boolean;
}

export type FlyerElement = TextElement | PhotoElement | ShapeElement;

export interface FlyerDoc {
  /** Which size this is; flyers made before there were sizes are tall posts. */
  format?: FormatKey;
  background: {
    /** Leave the background out entirely, for a frame that goes over a photo. */
    transparent?: boolean;
    color: string;
    /** Second gradient color, or '' for a plain background. */
    color2: string;
    mediaId: number | null;
    /** How strongly the background color washes over the background photo, 0 to 0.9. */
    wash: number;
    decoration: Decoration;
    decorationColors: string[];
    seed: number;
  };
  /** Drawn in order, so later elements sit on top. */
  elements: FlyerElement[];
}

export interface Flyer {
  id: number;
  name: string;
  doc: FlyerDoc;
  updatedAt: string;
}

export interface StyleKit {
  primary: string;
  accent: string;
  ink: string;
  paper: string;
  headingFont: string;
  bodyFont: string;
  signature: string;
}

export const DEFAULT_STYLE_KIT: StyleKit = {
  primary: '#6d28d9', accent: '#db2777', ink: '#1d1530', paper: '#fff7fb',
  headingFont: 'playfair-display', bodyFont: 'montserrat', signature: '',
};

export interface FontChoice {
  id: string;
  name: string;
  builtIn: boolean;
  hasBold: boolean;
}

export interface MediaItem {
  id: number;
  kind: 'photo' | 'font';
  name: string;
  bytes: number;
  width: number | null;
  height: number | null;
}

export interface FlyerProblem {
  elementId: string;
  message: string;
}

export type TemplateCategory = 'season' | 'celebrate' | 'business' | 'look';
export const CATEGORIES: Record<TemplateCategory, string> = {
  season: msg('Seasons and holidays'), celebrate: msg('Celebrations'), business: msg('For your business'), look: msg('Looks'),
};

export interface FlyerTemplate {
  key: string;
  name: string;
  category: TemplateCategory;
  doc: FlyerDoc;
}

export function applyStyleKit(doc: FlyerDoc, kit: StyleKit): FlyerDoc {
  return {
    background: {
      ...doc.background, color: kit.paper, color2: '', decorationColors: [kit.primary, kit.accent],
    },
    elements: doc.elements.map((e) => {
      if (e.type === 'shape') return { ...e, color: kit.primary };
      if (e.type !== 'text') return e;
      return {
        ...e,
        font: e.role === 'body' ? kit.bodyFont : kit.headingFont,
        // Text on a panel stays readable by sitting on the primary color.
        color: e.panel ? '#ffffff' : e.role === 'heading' ? kit.primary : e.role === 'accent' ? kit.accent : kit.ink,
        panel: e.panel ? kit.primary : '',
      };
    }),
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Carries a design over to another size. Everything keeps its shape and is centered, so a wide
 * banner made from a tall post comes out small and needs tidying, but nothing is lost.
 */
export function resizeDoc(doc: FlyerDoc, to: FormatKey): FlyerDoc {
  const from = pageOf(doc);
  const next = FORMATS[to];
  const s = Math.min(next.width / from.width, next.height / from.height);
  const offsetX = (next.width - from.width * s) / 2;
  const offsetY = (next.height - from.height * s) / 2;
  return {
    ...doc,
    format: to,
    elements: doc.elements.map((e): FlyerElement => {
      const box = { x: r2(e.x * s + offsetX), y: r2(e.y * s + offsetY), w: r2(e.w * s), h: r2(e.h * s) };
      if (e.type === 'text') {
        return {
          ...e, ...box, size: Math.max(12, Math.min(400, Math.round(e.size * s))),
          ...(e.outlineWidth ? { outlineWidth: Math.max(1, Math.round(e.outlineWidth * s)) } : {}),
          ...(e.shadowSize ? { shadowSize: Math.max(1, Math.round(e.shadowSize * s)) } : {}),
        };
      }
      return { ...e, ...box, radius: r2(e.radius * s), ...('border' in e && e.border ? { border: r2(e.border * s) } : {}) };
    }),
  };
}
