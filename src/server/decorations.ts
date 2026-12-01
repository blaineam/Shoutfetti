// Original background art drawn in code, so no stock or brand artwork is needed.
import { type Decoration, PAGE } from '../shared/flyer.ts';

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
  confetti: 150, snow: 120, hearts: 55, petals: 80, leaves: 60, sparkles: 55, dots: 90, balloons: 16,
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
  balloons: (r, c) =>
    `<g transform="scale(${r / 10})"><ellipse rx="10" ry="12.5" fill="${c}"/><path d="M-2 12L2 12L0 15Z" fill="${c}"/><path d="M0 15Q5 24 -1 33" stroke="${c}" stroke-width="0.8" fill="none"/></g>`,
};

/** Pieces gather toward the edges, leaving the middle clear for words. */
export function decorationSvg(kind: Decoration, colors: string[], seed: number): string {
  if (kind === 'none' || !colors.length) return '';
  const next = random(seed);
  const { width, height } = PAGE;
  const out: string[] = [];
  const count = COUNTS[kind];
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const x = next() * width;
    const y = next() * height;
    const edge = Math.max(Math.abs(x / width - 0.5), Math.abs(y / height - 0.5)) * 2;
    if (next() > edge ** 5) continue;
    const r = kind === 'balloons' ? 28 + next() * 26 : 7 + next() * 13;
    const angle = kind === 'balloons' ? next() * 30 - 15 : next() * 360;
    const color = colors[Math.floor(next() * colors.length)]!;
    out.push(
      `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)})" opacity="${(0.55 + next() * 0.4).toFixed(2)}">${SHAPES[kind](r, color, next)}</g>`,
    );
  }
  return out.join('');
}
