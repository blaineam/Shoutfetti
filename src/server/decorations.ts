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

type Scatter = 'confetti' | 'snow' | 'hearts' | 'petals' | 'leaves' | 'sparkles' | 'dots' | 'balloons' | 'stars' | 'flowers' | 'bubbles' | 'football' | 'soccer' | 'basketball' | 'dice';

const COUNTS: Record<Scatter, number> = {
  confetti: 150, snow: 120, hearts: 55, petals: 80, leaves: 60, sparkles: 55, dots: 90, balloons: 16, stars: 55, flowers: 45, bubbles: 60, football: 34, soccer: 34, basketball: 34, dice: 34,
};

const SHAPES: Record<Scatter, (r: number, color: string, next: () => number) => string> = {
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
  // A leather football: an oval with two stripes and laces.
  football: (r, c) =>
    `<g transform="scale(${r / 10})"><ellipse rx="15" ry="9" fill="${c}"/><path d="M-9 -7.4Q-11 0 -9 7.4M9 -7.4Q11 0 9 7.4" stroke="#ffffff" stroke-width="1.4" fill="none" opacity="0.9"/><path d="M-5 0H5M-3 -2.4V2.4M0 -2.4V2.4M3 -2.4V2.4" stroke="#ffffff" stroke-width="1.1" opacity="0.9"/></g>`,
  // A soccer ball: white, a dark pentagon in the middle, five more around the edge, and the seams joining them.
  soccer: (r, c) => {
    const pent = (cx: number, cy: number, radius: number, turn: number) =>
      `M${[0, 1, 2, 3, 4].map((i) => `${(cx + radius * Math.cos(((turn + i * 72) * Math.PI) / 180)).toFixed(2)} ${(cy + radius * Math.sin(((turn + i * 72) * Math.PI) / 180)).toFixed(2)}`).join('L')}Z`;
    const edge = [0, 1, 2, 3, 4].map((i) => {
      const a = ((-90 + i * 72) * Math.PI) / 180;
      return { x: 8.1 * Math.cos(a), y: 8.1 * Math.sin(a), a: -90 + i * 72 };
    });
    return `<g transform="scale(${r / 10})"><circle r="10.5" fill="#ffffff" stroke="${c}" stroke-width="1.3"/>`
      + `<path d="${pent(0, 0, 3.7, -90)}" fill="${c}"/>`
      + edge.map((e) => `<path d="${pent(e.x, e.y, 2.9, e.a + 180)}" fill="${c}"/>`).join('')
      + `<path d="${[0, 1, 2, 3, 4].map((i) => {
        const a = ((-90 + i * 72) * Math.PI) / 180;
        const b = ((-90 + 36 + i * 72) * Math.PI) / 180;
        return `M${(3.7 * Math.cos(a)).toFixed(2)} ${(3.7 * Math.sin(a)).toFixed(2)}L${(5.6 * Math.cos(a)).toFixed(2)} ${(5.6 * Math.sin(a)).toFixed(2)}M${(8.1 * Math.cos(a) - 0).toFixed(2)} ${(8.1 * Math.sin(a)).toFixed(2)}L${(7.2 * Math.cos(b)).toFixed(2)} ${(7.2 * Math.sin(b)).toFixed(2)}`;
      }).join('')}" stroke="${c}" stroke-width="0.9" fill="none" stroke-linecap="round"/></g>`;
  },
  // A basketball: a round ball with the curved seams.
  basketball: (r, c) =>
    `<g transform="scale(${r / 10})"><circle r="10.5" fill="${c}"/><g stroke="#000000" stroke-opacity="0.55" stroke-width="1.1" fill="none"><path d="M-10.5 0H10.5M0 -10.5V10.5"/><path d="M-7.4 -7.4Q-3.2 0 -7.4 7.4M7.4 -7.4Q3.2 0 7.4 7.4"/></g></g>`,
  // A die: a rounded square showing one to six pips.
  dice: (r, c, next) => {
    const spots: Record<number, Array<[number, number]>> = {
      1: [[0, 0]], 2: [[-4.6, -4.6], [4.6, 4.6]], 3: [[-4.6, -4.6], [0, 0], [4.6, 4.6]], 4: [[-4.6, -4.6], [4.6, -4.6], [-4.6, 4.6], [4.6, 4.6]],
      5: [[-4.6, -4.6], [4.6, -4.6], [0, 0], [-4.6, 4.6], [4.6, 4.6]], 6: [[-4.6, -5], [4.6, -5], [-4.6, 0], [4.6, 0], [-4.6, 5], [4.6, 5]],
    };
    const face = 1 + Math.floor(next() * 6);
    return `<g transform="scale(${r / 10})"><rect x="-10" y="-10" width="20" height="20" rx="4" fill="${c}"/><rect x="-10" y="-10" width="20" height="20" rx="4" fill="none" stroke="#000000" stroke-opacity="0.18" stroke-width="1"/>${spots[face]!.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.9" fill="#ffffff"/>`).join('')}</g>`;
  },
  balloons: (r, c) =>
    `<g transform="scale(${r / 10})"><ellipse rx="10" ry="12.5" fill="${c}"/><path d="M-2 12L2 12L0 15Z" fill="${c}"/><path d="M0 15Q5 24 -1 33" stroke="${c}" stroke-width="0.8" fill="none"/></g>`,
};

// ---- Scenes: drawn along the bottom and corners so the middle stays clear for words. ----

type Next = () => number;
const f = (n: number) => n.toFixed(1);

/** A pine: three stacked triangles on a short trunk, `h` tall, standing on (x, y). */
const pine = (x: number, y: number, h: number, c: string, trunk: string) => {
  const w = h * 0.42;
  const tier = (i: number) => {
    const top = y - h + i * h * 0.26;
    const bottom = y - h * 0.14 - (2 - i) * h * 0.2 + h * 0.06;
    const half = w * (0.5 + i * 0.28);
    return `<path d="M${f(x)} ${f(top)}L${f(x + half)} ${f(bottom)}L${f(x - half)} ${f(bottom)}Z" fill="${c}"/>`;
  };
  return `<rect x="${f(x - h * 0.04)}" y="${f(y - h * 0.16)}" width="${f(h * 0.08)}" height="${f(h * 0.16)}" fill="${trunk}"/>${tier(0)}${tier(1)}${tier(2)}`;
};

/** A palm: a leaning trunk topped with curved fronds. */
function palm(x: number, y: number, h: number, lean: number, leaf: string, trunk: string, next: Next): string {
  const tx = x + lean * h;
  const ty = y - h;
  let out = `<path d="M${f(x - h * 0.03)} ${f(y)}Q${f(x + lean * h * 0.15)} ${f(y - h * 0.55)} ${f(tx - h * 0.015)} ${f(ty)}L${f(tx + h * 0.015)} ${f(ty)}Q${f(x + lean * h * 0.15 + h * 0.03)} ${f(y - h * 0.55)} ${f(x + h * 0.03)} ${f(y)}Z" fill="${trunk}"/>`;
  const fronds = 8;
  for (let i = 0; i < fronds; i++) {
    const angle = -170 + (i * 160) / (fronds - 1) + (next() - 0.5) * 12;
    const len = h * (0.42 + next() * 0.14);
    const droop = len * 0.55;
    out += `<g transform="translate(${f(tx)} ${f(ty)}) rotate(${f(angle)})"><path d="M0 0Q${f(len * 0.55)} ${f(-len * 0.28)} ${f(len)} ${f(droop * 0.5)}Q${f(len * 0.55)} ${f(-len * 0.08)} 0 0Z" fill="${leaf}"/></g>`;
  }
  return `${out}<circle cx="${f(tx)}" cy="${f(ty + h * 0.02)}" r="${f(h * 0.035)}" fill="${trunk}"/>`;
}

/** A rolling ridge of hills or peaks across the page, filled down to the bottom. */
function ridge(width: number, height: number, base: number, rise: number, peaks: number, color: string, opacity: number, next: Next, sharp: boolean): string {
  const pts: string[] = [`M0 ${f(height)}`, `L0 ${f(base)}`];
  const step = width / peaks;
  for (let i = 0; i < peaks; i++) {
    const top = base - rise * (0.45 + next() * 0.55);
    const x0 = i * step;
    pts.push(sharp ? `L${f(x0 + step * (0.35 + next() * 0.3))} ${f(top)}L${f(x0 + step)} ${f(base - rise * 0.15 * next())}` : `Q${f(x0 + step / 2)} ${f(top)} ${f(x0 + step)} ${f(base - rise * 0.1 * next())}`);
  }
  return `<path d="${pts.join('')}L${f(width)} ${f(height)}Z" fill="${color}" opacity="${opacity}"/>`;
}

/** A band of waves along the bottom. */
function waves(width: number, height: number, y: number, amp: number, color: string, opacity: number, phase: number): string {
  const wavelength = Math.max(120, width / 7);
  let d = `M0 ${f(height)}L0 ${f(y)}`;
  for (let x = 0; x < width + wavelength; x += wavelength) {
    d += `q${f(wavelength / 4)} ${f(-amp)} ${f(wavelength / 2)} 0t${f(wavelength / 2)} 0`;
  }
  return `<g transform="translate(${f(-phase)} 0)"><path d="${d}V${f(height)}H0Z" fill="${color}" opacity="${opacity}"/></g>`;
}

const sun = (x: number, y: number, r: number, c: string, rays = 14) =>
  `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${c}"/>${Array.from({ length: rays }, (_, i) =>
    `<path transform="translate(${f(x)} ${f(y)}) rotate(${f((i * 360) / rays)})" d="M${f(r * 1.25)} ${f(-r * 0.09)}L${f(r * 1.75)} 0L${f(r * 1.25)} ${f(r * 0.09)}Z" fill="${c}"/>`).join('')}`;

/** A burst: spokes with a bead at the end of each, and a small second ring. */
function burst(x: number, y: number, r: number, c: string, next: Next): string {
  const spokes = 12 + Math.floor(next() * 6);
  let out = '';
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    const x1 = Math.cos(a);
    const y1 = Math.sin(a);
    out += `<path d="M${f(x + x1 * r * 0.35)} ${f(y + y1 * r * 0.35)}L${f(x + x1 * r * 0.85)} ${f(y + y1 * r * 0.85)}" stroke="${c}" stroke-width="${f(Math.max(2, r * 0.045))}" stroke-linecap="round"/>`;
    out += `<circle cx="${f(x + x1 * r)}" cy="${f(y + y1 * r)}" r="${f(Math.max(2.5, r * 0.05))}" fill="${c}"/>`;
    if (i % 2 === 0) out += `<circle cx="${f(x + x1 * r * 0.55)}" cy="${f(y + y1 * r * 0.55)}" r="${f(Math.max(1.5, r * 0.028))}" fill="${c}" opacity="0.8"/>`;
  }
  return `${out}<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.07)}" fill="${c}"/>`;
}

const hibiscus = (x: number, y: number, r: number, c: string, angle: number) =>
  `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)}) scale(${f(r / 10)})" fill="${c}">${[0, 72, 144, 216, 288].map((a) => `<path d="M0 0C-7 -4 -8 -12 0 -15C8 -12 7 -4 0 0Z" transform="rotate(${a})"/>`).join('')}<circle r="2.2" fill="#ffffff" fill-opacity="0.85"/></g>`;

const bigLeaf = (x: number, y: number, len: number, angle: number, c: string, opacity: number) =>
  `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(angle)})" opacity="${opacity}"><path d="M0 0C${f(len * 0.2)} ${f(-len * 0.32)} ${f(len * 0.75)} ${f(-len * 0.3)} ${f(len)} 0C${f(len * 0.75)} ${f(len * 0.3)} ${f(len * 0.2)} ${f(len * 0.32)} 0 0Z" fill="${c}"/><path d="M0 0L${f(len * 0.92)} 0" stroke="#ffffff" stroke-opacity="0.35" stroke-width="${f(len * 0.015)}"/>${[0.25, 0.45, 0.65].map((t) => `<path d="M${f(len * t)} 0L${f(len * (t + 0.14))} ${f(-len * 0.17)}M${f(len * t)} 0L${f(len * (t + 0.14))} ${f(len * 0.17)}" stroke="#ffffff" stroke-opacity="0.3" stroke-width="${f(len * 0.012)}" fill="none"/>`).join('')}</g>`;

const tent = (x: number, y: number, w: number, c: string, door: string) =>
  `<path d="M${f(x - w / 2)} ${f(y)}L${f(x)} ${f(y - w * 0.62)}L${f(x + w / 2)} ${f(y)}Z" fill="${c}"/><path d="M${f(x - w * 0.12)} ${f(y)}L${f(x)} ${f(y - w * 0.3)}L${f(x + w * 0.12)} ${f(y)}Z" fill="${door}" opacity="0.85"/>`;

const fire = (x: number, y: number, s: number, c1: string, c2: string) =>
  `<path d="M${f(x)} ${f(y - s * 1.1)}C${f(x + s * 0.55)} ${f(y - s * 0.55)} ${f(x + s * 0.5)} ${f(y)} ${f(x)} ${f(y)}C${f(x - s * 0.5)} ${f(y)} ${f(x - s * 0.55)} ${f(y - s * 0.55)} ${f(x)} ${f(y - s * 1.1)}Z" fill="${c1}"/><path d="M${f(x)} ${f(y - s * 0.6)}C${f(x + s * 0.25)} ${f(y - s * 0.3)} ${f(x + s * 0.22)} ${f(y)} ${f(x)} ${f(y)}C${f(x - s * 0.22)} ${f(y)} ${f(x - s * 0.25)} ${f(y - s * 0.3)} ${f(x)} ${f(y - s * 0.6)}Z" fill="${c2}"/><path d="M${f(x - s * 0.6)} ${f(y + s * 0.05)}L${f(x + s * 0.6)} ${f(y - s * 0.1)}M${f(x - s * 0.6)} ${f(y - s * 0.1)}L${f(x + s * 0.6)} ${f(y + s * 0.05)}" stroke="${c1}" stroke-width="${f(s * 0.12)}" stroke-linecap="round"/>`;

const SCENES = new Set<Decoration>(['fireworks', 'palms', 'tropical', 'summer', 'beach', 'mountains', 'camping', 'forest']);

function sceneSvg(kind: Decoration, colors: string[], next: Next, width: number, height: number, k: number): string {
  const c = (i: number) => colors[i % colors.length]!;
  const out: string[] = [];
  // Stars across the upper edge for night scenes.
  const night = (count: number) => {
    for (let i = 0; i < count; i++) {
      const x = next() * width;
      const y = next() ** 2 * height * 0.3;
      out.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f((2.6 + next() * 3.4) * k)}" fill="${c(colors.length > 2 ? 2 : 0)}" opacity="${(0.5 + next() * 0.5).toFixed(2)}"/>`);
    }
  };
  const ground = height * 0.86;
  switch (kind) {
    case 'fireworks': {
      const count = Math.max(5, Math.round(6 * (width * height) / BASE_AREA ** 1));
      for (let i = 0, tries = 0; i < count && tries < 200; tries++) {
        const x = next() * width;
        const y = next() * height * 0.55;
        const edge = Math.max(Math.abs(x / width - 0.5), Math.abs(y / height - 0.3) * 1.4) * 2;
        if (next() > edge ** 2.2) continue;
        out.push(burst(x, y, (70 + next() * 90) * k, c(i + Math.floor(next() * 3)), next));
        i++;
      }
      night(30);
      break;
    }
    case 'palms': {
      out.push(sun(width * 0.84, height * 0.1, 56 * k, c(2)));
      out.push(waves(width, height, ground + 40 * k, 14 * k, c(2), 0.55, 0));
      const h = Math.min(width, height) * 0.5;
      out.push(palm(width * 0.08, height + 30 * k, h, 0.18, c(0), c(1), next));
      out.push(palm(width * 0.93, height + 30 * k, h * 0.8, -0.2, c(0), c(1), next));
      out.push(palm(width * 0.2, height + 30 * k, h * 0.45, 0.1, c(0), c(1), next));
      out.push(ridge(width, height, height - 40 * k, 30 * k, 6, c(1), 0.9, next, false));
      break;
    }
    case 'tropical': {
      const len = Math.min(width, height) * 0.38;
      for (const [x, y, a] of [[0, 0, 40], [0, 0, 78], [width, 0, 140], [width, 0, 102], [0, height, -40], [0, height, -76], [width, height, -140], [width, height, -104]] as const) {
        out.push(bigLeaf(x, y, len * (0.8 + next() * 0.4), a + (next() - 0.5) * 14, c(Math.floor(next() * 2)), 0.9));
      }
      for (let i = 0; i < 9; i++) {
        const corner = Math.floor(next() * 4);
        const x = (corner % 2 ? width : 0) + (corner % 2 ? -1 : 1) * next() * width * 0.22;
        const y = (corner < 2 ? 0 : height) + (corner < 2 ? 1 : -1) * next() * height * 0.2;
        out.push(hibiscus(x, y, (22 + next() * 22) * k, c(2 + (i % 2)), next() * 72));
      }
      break;
    }
    case 'summer': {
      out.push(sun(width * 0.86, height * 0.1, 78 * k, c(0), 16));
      out.push(waves(width, height, height - 90 * k, 16 * k, c(1), 0.55, 0));
      out.push(waves(width, height, height - 55 * k, 16 * k, c(1), 0.85, 60 * k));
      for (let i = 0; i < 22; i++) {
        const x = next() * width;
        const y = height - (30 + next() * 150) * k;
        out.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f((3 + next() * 7) * k)}" fill="none" stroke="#ffffff" stroke-opacity="0.75" stroke-width="${f(2 * k)}"/>`);
      }
      for (let i = 0; i < 7; i++) out.push(`<path transform="translate(${f(next() * width)} ${f(next() * height * 0.3)}) scale(${f(k)})" d="M0 0q9 -10 18 0q9 -10 18 0" stroke="${c(2)}" stroke-width="3" fill="none" stroke-linecap="round" opacity="0.7"/>`);
      break;
    }
    case 'beach': {
      out.push(sun(width * 0.15, height * 0.11, 60 * k, c(2), 12));
      out.push(waves(width, height, height - 150 * k, 18 * k, c(0), 0.45, 0));
      out.push(waves(width, height, height - 110 * k, 18 * k, c(0), 0.7, 90 * k));
      out.push(waves(width, height, height - 70 * k, 14 * k, c(1), 0.9, 30 * k));
      out.push(`<rect x="0" y="${f(height - 34 * k)}" width="${f(width)}" height="${f(34 * k)}" fill="${c(2)}" opacity="0.9"/>`);
      for (let i = 0; i < 8; i++) {
        const x = (i % 2 ? width * 0.85 : width * 0.05) + next() * width * 0.1;
        const y = height - (6 + next() * 24) * k;
        const r = (17 + next() * 14) * k;
        out.push(i % 3 === 0
          ? `<path transform="translate(${f(x)} ${f(y)}) scale(${f(r / 10)})" d="M0 -10L2.6 -3L10 -3L4 1.6L6.2 9L0 4.6L-6.2 9L-4 1.6L-10 -3L-2.6 -3Z" fill="${c(1)}"/>`
          : `<path transform="translate(${f(x)} ${f(y)}) scale(${f(r / 10)})" d="M-10 4C-10 -8 10 -8 10 4Z" fill="#ffffff" fill-opacity="0.85"/><path transform="translate(${f(x)} ${f(y)}) scale(${f(r / 10)})" d="M0 4L0 -5M-4 4L-5 -3M4 4L5 -3" stroke="${c(1)}" stroke-width="1.2" fill="none"/>`);
      }
      break;
    }
    case 'mountains': {
      night(24);
      out.push(`<circle cx="${f(width * 0.86)}" cy="${f(height * 0.1)}" r="${f(40 * k)}" fill="${c(2)}" opacity="0.9"/>`);
      out.push(ridge(width, height, height - 150 * k, 170 * k, 5, c(0), 0.5, next, true));
      out.push(ridge(width, height, height - 90 * k, 150 * k, 6, c(0), 0.75, next, true));
      out.push(ridge(width, height, height - 30 * k, 120 * k, 7, c(1), 1, next, true));
      break;
    }
    case 'camping': {
      night(34);
      out.push(`<path transform="translate(${f(width * 0.86)} ${f(height * 0.1)}) scale(${f(k)})" d="M0 -34A34 34 0 1 0 34 0A26 26 0 0 1 0 -34Z" fill="${c(2)}"/>`);
      out.push(`<rect x="0" y="${f(ground + 20 * k)}" width="${f(width)}" height="${f(height - ground)}" fill="${c(1)}" opacity="0.95"/>`);
      out.push(pine(width * 0.05, ground + 30 * k, 330 * k, c(0), c(1)), pine(width * 0.14, ground + 24 * k, 230 * k, c(0), c(1)));
      out.push(pine(width * 0.95, ground + 30 * k, 360 * k, c(0), c(1)), pine(width * 0.87, ground + 24 * k, 240 * k, c(0), c(1)));
      out.push(tent(width * 0.25, ground + 40 * k, 190 * k, c(0), c(2)));
      out.push(tent(width * 0.76, ground + 40 * k, 160 * k, c(0), c(2)));
      out.push(fire(width * 0.5, ground + 50 * k, 44 * k, c(2), c(3)));
      break;
    }
    case 'forest': {
      const rows = [[0.7, 0.55], [0.85, 0.8], [1, 1]] as const;
      for (const [row, [opacity, size]] of rows.entries()) {
        const count = Math.round(width / (110 * k)) + 2;
        const g: string[] = [];
        for (let i = 0; i < count; i++) {
          const x = (i + next() * 0.7) * (width / (count - 1)) - 20 * k;
          g.push(pine(x, height - (4 + row * 6) * k + 20 * k, (170 + next() * 130) * k * size * 1.3, c(row % 2), c(1)));
        }
        out.push(`<g opacity="${opacity}">${g.join('')}</g>`);
      }
      for (let i = 0; i < 2; i++) {
        const x = i ? width - 70 * k : 70 * k;
        for (let y = 0.15; y < 0.7; y += 0.2) out.push(pine(x + (next() - 0.5) * 30 * k, height * y + 160 * k, (150 + next() * 80) * k, c(0), c(1)));
      }
      night(10);
      break;
    }
  }
  return out.join('');
}

/** Pieces gather toward the edges, leaving the middle clear for words. */
export function decorationSvg(kind: Decoration, colors: string[], seed: number, page: { width: number; height: number } = PAGE, grain = 1): string {
  if (kind === 'none' || !colors.length) return '';
  const next = random(seed);
  const { width, height } = page;
  if (SCENES.has(kind)) {
    const scale = Math.min(1.6, Math.max(0.5, Math.min(width, height) / 1080)) * grain;
    return sceneSvg(kind, colors, next, width, height, scale);
  }
  const scatter = kind as Scatter;
  const out: string[] = [];
  // Bigger or smaller pages get pieces in proportion, so a banner is not either bare or crowded.
  const k = Math.min(1.6, Math.max(0.5, Math.min(width, height) / 1080)) * grain;
  const count = Math.max(14, Math.round(COUNTS[scatter] * ((width * height) / BASE_AREA) / (k * k)));
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const x = next() * width;
    const y = next() * height;
    const edge = Math.max(Math.abs(x / width - 0.5), Math.abs(y / height - 0.5)) * 2;
    if (next() > edge ** 5) continue;
    const r = (scatter === 'balloons' ? 28 + next() * 26 : ['football', 'soccer', 'basketball', 'dice'].includes(scatter) ? 26 + next() * 20 : 7 + next() * 13) * k;
    const angle = scatter === 'balloons' ? next() * 30 - 15 : next() * 360;
    const color = colors[Math.floor(next() * colors.length)]!;
    out.push(
      `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)})" opacity="${(0.55 + next() * 0.4).toFixed(2)}">${SHAPES[scatter](r, color, next)}</g>`,
    );
  }
  return out.join('');
}
