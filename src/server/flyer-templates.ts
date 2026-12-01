// Original starting designs. No company names, logos or brand artwork.
import {
  type Decoration, type FlyerDoc, type FlyerElement, type FlyerTemplate, type Role, type StyleKit, type TextElement,
} from '../shared/flyer.ts';
import { type Language, msg } from '../shared/i18n/core.ts';
import type { Part } from '../shared/template.ts';
import { trFlyer } from './i18n.ts';

type TextOptions = Partial<Omit<TextElement, 'type' | 'id' | 'parts'>>;

function text(
  id: string, role: Role, content: string | Part[], y: number, h: number, font: string, size: number,
  color: string, more: TextOptions = {},
): TextElement {
  return {
    type: 'text', id, role, x: 90, y, w: 900, h, font, size, color,
    parts: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    bold: false, align: 'center', uppercase: false, panel: '', ...more,
  };
}

const page = (
  color: string, color2: string, decoration: Decoration, decorationColors: string[], elements: FlyerElement[],
): FlyerDoc => ({
  background: { color, color2, mediaId: null, wash: 0.4, decoration, decorationColors, seed: 7 },
  elements,
});

const card = (color: string, y: number, h: number, opacity = 0.92): FlyerElement => ({
  type: 'shape', id: 'card', x: 90, y, w: 900, h, color, radius: 40, opacity,
});

const nameLine = (before: string, after: string, otherwise: string): Part[] => [
  { type: 'phrase', needs: 'first_name', before, showValue: true, after, otherwise },
];

const TEMPLATES: Array<[key: string, name: string, doc: FlyerDoc]> = [
  ['winter-holiday', msg('Winter holidays'), page('#0f2d3f', '#164e63', 'snow', ['#ffffff', '#bae6fd'], [
    text('kicker', 'accent', 'Warm wishes', 230, 130, 'great-vibes', 100, '#fde68a'),
    text('title', 'heading', 'Holiday Gift Event', 380, 330, 'playfair-display', 132, '#ffffff', { bold: true }),
    text('body', 'body', 'Gift ideas for everyone on your list, wrapped and ready.', 740, 200, 'montserrat', 48, '#e0f2fe'),
    text('cta', 'body', 'Ask me about gift sets', 1010, 120, 'montserrat', 46, '#0f2d3f', { bold: true, panel: '#fde68a', x: 190, w: 700 }),
  ])],
  ['spring-bloom', msg('Spring'), page('#fdf2f8', '#fce7f3', 'petals', ['#f9a8d4', '#f472b6', '#a7f3d0'], [
    text('kicker', 'accent', 'Hello, spring', 260, 140, 'dancing-script', 110, '#be185d', { bold: true }),
    text('title', 'heading', 'Fresh Picks for a New Season', 420, 350, 'playfair-display', 112, '#831843', { bold: true }),
    text('body', 'body', 'Light, bright favorites to refresh your routine.', 800, 180, 'lora', 50, '#500724'),
    text('cta', 'body', 'Book a time with me', 1030, 120, 'montserrat', 46, '#ffffff', { bold: true, panel: '#be185d', x: 190, w: 700 }),
  ])],
  ['summer-glow', msg('Summer'), page('#fff7ed', '#fed7aa', 'sparkles', ['#f59e0b', '#fb7185', '#38bdf8'], [
    text('title', 'heading', 'Summer Glow', 280, 400, 'pacifico', 150, '#c2410c'),
    text('body', 'body', 'Everything you need for sunny days and long evenings.', 730, 220, 'nunito', 54, '#431407'),
    text('cta', 'accent', 'Message me to see what is new', 1010, 130, 'fredoka', 48, '#ffffff', { panel: '#ea580c', x: 140, w: 800 }),
  ])],
  ['autumn-warmth', msg('Autumn'), page('#fffbeb', '#fde68a', 'leaves', ['#b45309', '#dc2626', '#d97706', '#65a30d'], [
    text('kicker', 'accent', 'Cozy season', 260, 130, 'caveat', 104, '#9a3412', { bold: true }),
    text('title', 'heading', 'Fall Favorites', 400, 360, 'playfair-display', 140, '#7c2d12', { bold: true }),
    text('body', 'body', 'Rich colors and comforting treats for cooler days.', 790, 190, 'lora', 52, '#451a03'),
    text('cta', 'body', 'Reply to reserve yours', 1030, 120, 'montserrat', 46, '#ffffff', { bold: true, panel: '#9a3412', x: 190, w: 700 }),
  ])],
  ['valentine', msg('Sweethearts'), page('#fff1f2', '#fecdd3', 'hearts', ['#e11d48', '#fb7185', '#f43f5e'], [
    text('title', 'heading', 'Treat Someone Sweet', 300, 400, 'dancing-script', 140, '#9f1239', { bold: true }),
    text('body', 'body', 'A little something for your favorite people, yourself included.', 760, 210, 'nunito', 50, '#4c0519'),
    text('cta', 'body', 'Ask me for gift ideas', 1030, 120, 'montserrat', 46, '#ffffff', { bold: true, panel: '#e11d48', x: 190, w: 700 }),
  ])],
  ['birthday', msg('Birthday wishes'), page('#f5f3ff', '#ddd6fe', 'balloons', ['#8b5cf6', '#ec4899', '#f59e0b', '#14b8a6'], [
    card('#ffffff', 330, 720),
    text('title', 'heading', 'Happy Birthday!', 390, 270, 'pacifico', 100, '#6d28d9', { x: 140, w: 800 }),
    text('name', 'accent', [{ type: 'field', field: 'first_name', fallback: 'to you' }], 680, 150, 'fredoka', 96, '#db2777', { x: 140, w: 800, bold: true }),
    text('body', 'body', 'Wishing you a year full of good things.', 850, 150, 'montserrat', 44, '#1d1530', { x: 140, w: 800 }),
  ])],
  ['new-arrivals', msg('New arrivals'), page('#111827', '', 'dots', ['#f472b6', '#a78bfa', '#fbbf24'], [
    text('kicker', 'accent', 'Just in', 250, 150, 'bebas-neue', 130, '#fbbf24'),
    text('title', 'heading', 'New Arrivals', 420, 340, 'playfair-display', 140, '#ffffff', { bold: true }),
    text('body', 'body', 'Be one of the first to try them.', 790, 160, 'montserrat', 52, '#e5e7eb'),
    text('cta', 'body', 'Message me for a first look', 1010, 120, 'montserrat', 44, '#111827', { bold: true, panel: '#f9a8d4', x: 150, w: 780 }),
  ])],
  ['party', msg('Party invitation'), page('#fdf4ff', '#fae8ff', 'confetti', ['#d946ef', '#06b6d4', '#facc15', '#22c55e'], [
    text('kicker', 'accent', 'You are invited', 220, 150, 'great-vibes', 110, '#a21caf'),
    text('title', 'heading', 'Pamper Party', 390, 300, 'fredoka', 140, '#701a75', { bold: true }),
    text('body', 'body', 'Good company, fun things to try, and time just for you.', 720, 200, 'nunito', 50, '#3b0764'),
    text('details', 'body', 'Reply for the date and place', 990, 150, 'montserrat', 46, '#ffffff', { bold: true, panel: '#a21caf', x: 140, w: 800 }),
  ])],
  ['thank-you', msg('Thank you'), page('#f0fdfa', '#ccfbf1', 'sparkles', ['#0d9488', '#f59e0b'], [
    text('title', 'heading', 'Thank You', 330, 320, 'great-vibes', 210, '#115e59'),
    text('name', 'accent', nameLine('', ',', ''), 660, 120, 'lora', 68, '#134e4a', { bold: true }),
    text('body', 'body', 'Your support means so much. I am glad to have you as a customer.', 800, 260, 'lora', 50, '#042f2e'),
  ])],
  ['flash-sale', msg('Weekend special'), page('#7c3aed', '#db2777', 'confetti', ['#fde047', '#ffffff', '#67e8f9'], [
    text('kicker', 'accent', 'This weekend only', 280, 130, 'bebas-neue', 96, '#fde047'),
    text('title', 'heading', 'Weekend Special', 430, 400, 'fredoka', 160, '#ffffff', { bold: true, uppercase: true }),
    text('body', 'body', 'Ask me about this weekend’s offer.', 870, 150, 'montserrat', 50, '#ffffff'),
  ])],
];

const translated = (parts: Part[], language: Language): Part[] =>
  parts.map((part) => {
    if (part.type === 'text') return { ...part, text: trFlyer(language, part.text) };
    if (part.type === 'field') return { ...part, fallback: part.fallback ? trFlyer(language, part.fallback) : '' };
    // The only adapting line greets by name; its punctuation differs between languages.
    const [before = '', after = ''] = trFlyer(language, `${part.before}{name}${part.after}`).split('{name}');
    return { ...part, before, after, otherwise: part.otherwise ? trFlyer(language, part.otherwise) : '' };
  });

export function flyerTemplates(kit: StyleKit, language: Language = 'en'): FlyerTemplate[] {
  return TEMPLATES.map(([key, name, doc]) => {
    const copy = structuredClone(doc);
    for (const element of copy.elements) if (element.type === 'text') element.parts = translated(element.parts, language);
    // A signature appears only once the person has written one: no "your name here" can be sent.
    if (kit.signature) {
      copy.elements.push(text('signature', 'body', kit.signature, 1190, 100, kit.bodyFont, 34, copy.elements.find(
        (e): e is TextElement => e.type === 'text' && e.role === 'body' && !e.panel)?.color ?? kit.ink));
    }
    return { key, name, doc: copy };
  });
}
