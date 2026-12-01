// Original background art drawn in code, so no stock or brand artwork is needed.
import { type Decoration, PAGE } from '../shared/flyer.ts';

const BASE_AREA = PAGE.width * PAGE.height;

function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNTS: Record<Exclude<Decoration, 'none'>, number> = {
  confetti: 150, snow: 120, hearts: 55, petals: 80, leaves: 60, sparkles: 55, dots: 90, balloons: 16, stars: 55, flowers: 45, bubbles: 60,
};

const SHAPES: Record<Exclude<Decoration, 'none'>, (r: number, color: string, next: () => number) => string> = {
  confetti: (r, c, next) =>
    next() < 0.3 ? `<circle r="${r * 0.4}" fill="${c}"/>` : `<rect x="${-r}" y="${-r * 0.3}" width="${r * 2}" height="${r * 0.6}" rx="${r * 0.15}" fill="${c}"/>`,
  snow: (r, c) => `<circle r="${r * 0.45}" fill="${c}"/>`,
  dots: (r, c) => `<circle r="${r}" fill="${c}"/>`,
  hearts: (r, c) =>
    `<path transform="scale(${r / 10})" d="M0 9C-14 -1 -9 -12 -3 -9C-1 -8 0 -6 0 -5C0 -6 1 -8 3 -9C9 -12 14 -1 0 9Z" fill="${c}"/>`,
  petals: (r, c) => `<path transform="scale(${r / 10})" d="M0 -11C9 -6 8 8 0 11C-8 8 -9 -6 0 -11Z" fill="${c}"/>`,
  leaves: (r, c) =>
    `<g transform="scale(${r / 10})"><path d="M0 -13C10 -7 10 7 0 13C-10 7 -10 -7 0 -13Z" fill="${c}"/><path d="M0 -10V17" stroke="${c}" stroke-width="1.6" fill="none"/></g>`,
  sparkles: (r, c) => `<path transform="scale(${r / 10})" d="M0 -13Q1.5 -1.5 13 0Q1.5 1.5 0 13Q-1.5 1.5 -13 0Q-1.5 -1.5 0 -13Z" fill="${c}"/>`,
  stars: (r, c) => `<path transform="scale(${r / 10})" d="M0 -12L3.5 -4L12 -3.5L5.5 2.5L7.5 11L0 6.5L-7.5 11L-5.5 2.5L-12 -3.5L-3.5 -4Z" fill="${c}"/>`,
  flowers: (r, c) =>
    `<g transform="scale(${r / 10})" fill="${c}">${[0, 72, 144, 216, 288].map((a) => `<ellipse cx="0" cy="-6" rx="4.2" ry="6.5" transform="rotate(${a})"/>`).join('')}<circle r="3" fill="#ffffff" fill-opacity="0.7"/></g>`,
  bubbles: (r, c) => `<circle r="${r * 0.7}" fill="none" stroke="${c}" stroke-width="${Math.max(1.5, r * 0.18)}"/><circle cx="${-r * 0.25}" cy="${-r * 0.25}" r="${r * 0.14}" fill="${c}"/>`,
  balloons: (r, c) =>
    `<g transform="scale(${r / 10})"><ellipse rx="10" ry="12.5" fill="${c}"/><path d="M-2 12L2 12L0 15Z" fill="${c}"/><path d="M0 15Q5 24 -1 33" stroke="${c}" stroke-width="0.8" fill="none"/></g>`,
};

/** Pieces gather toward the edges, leaving the middle clear for words. */
export function decorationSvg(kind: Decoration, colors: string[], seed: number, page: { width: number; height: number } = PAGE, grain = 1): string {
  if (kind === 'none' || !colors.length) return '';
  const next = random(seed);
  const { width, height } = page;
  const out: string[] = [];
  // Bigger or smaller pages get pieces in proportion, so a banner is not either bare or crowded.
  const k = Math.min(1.6, Math.max(0.5, Math.min(width, height) / 1080)) * grain;
  const count = Math.max(14, Math.round(COUNTS[kind] * ((width * height) / BASE_AREA) / (k * k)));
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const x = next() * width;
    const y = next() * height;
    const edge = Math.max(Math.abs(x / width - 0.5), Math.abs(y / height - 0.5)) * 2;
    if (next() > edge ** 5) continue;
    const r = (kind === 'balloons' ? 28 + next() * 26 : 7 + next() * 13) * k;
    const angle = kind === 'balloons' ? next() * 30 - 15 : next() * 360;
    const color = colors[Math.floor(next() * colors.length)]!;
    out.push(
      `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)})" opacity="${(0.55 + next() * 0.4).toFixed(2)}">${SHAPES[kind](r, color, next)}</g>`,
    );
  }
  return out.join('');
}
