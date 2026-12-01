// A flyer is data: a background and a stack of elements on a 1080 x 1350 page (4:5).
import { msg } from './i18n/core.ts';
import type { Part } from './template.ts';

export const PAGE = { width: 1080, height: 1350 } as const;
export const MAX_ELEMENTS = 40;

export const DECORATIONS = {
  none: msg('None'), confetti: msg('Confetti'), snow: msg('Snow'), hearts: msg('Hearts'), petals: msg('Petals'),
  leaves: msg('Leaves'), sparkles: msg('Sparkles'), dots: msg('Dots'), balloons: msg('Balloons'),
} as const;
export type Decoration = keyof typeof DECORATIONS;

export const SIZES = {
  preview: { width: 540, label: msg('Preview') },
  mms: { width: 1080, label: msg('Text message') },
  share: { width: 1080, label: msg('Social post') },
  large: { width: 2160, label: msg('Print or large') },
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
}

export type FlyerElement = TextElement | PhotoElement | ShapeElement;

export interface FlyerDoc {
  background: {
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

export interface FlyerTemplate {
  key: string;
  name: string;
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
