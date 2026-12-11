// Builds the hosted-edition marketing pages (landing, features, pricing, FAQ) as plain static HTML in nine languages.
// Source of truth: docs/site/hosted-src/ (hosted.json = the one file the owner edits; strings/<lang>.json = all visible text).
// Output: docs/site/hosted/ (English) and docs/site/hosted/<lang>/. No JavaScript is needed to read them.
// Run: node --disable-warning=ExperimentalWarning scripts/build-hosted-site.ts   (add --check to fail if the output is stale)
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCALES = ['en', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans'] as const;
export type Locale = (typeof LOCALES)[number];
const NATIVE: Record<Locale, string> = {
  en: 'English', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어', 'pt-BR': 'Português (Brasil)', 'zh-Hans': '简体中文',
};
export const PAGES = ['', 'features/', 'pricing/', 'faq/'] as const;

export interface Plan { key: string; enabled: boolean; priceCents: number | null; period: 'month'; storageGB: number }
export interface HostedData {
  signupUrl: string; publicBase: string; guideUrl: string; repoUrl: string; currency: string; pricesConfirmed: boolean; plans: Plan[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'docs/site/hosted-src');
const OUT = join(ROOT, 'docs/site/hosted');

export function loadData(path = join(SRC, 'hosted.json')): HostedData {
  const d = JSON.parse(readFileSync(path, 'utf8')) as HostedData;
  for (const p of d.plans) {
    if (p.enabled && d.pricesConfirmed && !(Number.isInteger(p.priceCents) && (p.priceCents as number) > 0)) {
      throw new Error(`pricesConfirmed is true but plan "${p.key}" has no valid priceCents (whole cents)`);
    }
  }
  if (d.signupUrl && !/^https:\/\//.test(d.signupUrl)) throw new Error('signupUrl must be an https:// address (or empty while sign-up is closed)');
  return d;
}
export function loadStrings(l: Locale, dir = join(SRC, 'strings')): Record<string, string> {
  return JSON.parse(readFileSync(join(dir, `${l}.json`), 'utf8'));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** `*word*` becomes <em>. Everything else is escaped. */
const rich = (s: string) => esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>');

/** Directory of a page, relative to docs/site. */
const dirOf = (l: Locale, page: string) => posix.join('hosted', l === 'en' ? '' : l, page);
/** A relative link from one page directory to another path under docs/site. */
const rel = (fromDir: string, to: string) => {
  const r = posix.relative(fromDir, to.replace(/\/$/, '')) || '.';
  return (r.endsWith('/') ? r : r + '/');
};

interface Ctx { l: Locale; t: Record<string, string>; d: HostedData; page: string; dir: string; year: number }

function priceFor(c: Ctx, p: Plan): string | null {
  if (!c.d.pricesConfirmed || p.priceCents === null) return null;
  return new Intl.NumberFormat(c.l, { style: 'currency', currency: c.d.currency }).format(p.priceCents / 100);
}

function head(c: Ctx, title: string, desc: string): string {
  const assets = rel(c.dir, 'assets').replace(/\/$/, '');
  const self = (l: Locale) => `${c.d.publicBase}${l === 'en' ? '' : l + '/'}${c.page}`;
  const alts = LOCALES.map((l) => `  <link rel="alternate" hreflang="${l}" href="${self(l)}">`).join('\n');
  return `<!DOCTYPE html>
<html lang="${c.l}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${self(c.l)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${self(c.l)}">
  <meta name="theme-color" content="#24104f">
  <link rel="icon" href="${assets}/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/apps/app-showcase.css">
  <link rel="stylesheet" href="/apps/_shared/depth.css">
  <link rel="stylesheet" href="/tools/_shared/tools.css">
  <link rel="stylesheet" href="${assets}/shoutfetti.css">
  <link rel="stylesheet" href="${assets}/hosted.css">
${alts}
  <link rel="alternate" hreflang="x-default" href="${self('en')}">
</head>
`;
}

function nav(c: Ctx): string {
  const here = (p: string) => (c.page === p ? ' aria-current="page"' : '');
  const href = (p: string) => (rel(c.dir, dirOf(c.l, p)));
  const assets = rel(c.dir, 'assets').replace(/\/$/, '');
  return `<body>
  <a class="sf-skip" href="#main">${esc(c.t['skip'])}</a>
  <nav class="app-nav" aria-label="${esc(c.t['nav.main'])}">
    <div class="nav-container">
      <a href="${rel(c.dir, '')}../" class="nav-logo nav-brand" title="${esc(c.t['nav.back'])}" aria-label="${esc(c.t['nav.back'])}">
        <span class="nav-brand-back" aria-hidden="true">←</span>
        <img class="nav-brand-icon" src="${assets}/icon.svg" alt="" width="60" height="60">
        <span class="nav-brand-name">Shoutfetti</span>
      </a>
      <button class="mobile-menu-toggle" aria-label="${esc(c.t['nav.menu'])}">☰</button>
      <ul class="nav-links">
        <li><a href="${href('')}" class="nav-link"${here('')}>${esc(c.t['nav.overview'])}</a></li>
        <li><a href="${href('features/')}" class="nav-link"${here('features/')}>${esc(c.t['nav.features'])}</a></li>
        <li><a href="${href('pricing/')}" class="nav-link"${here('pricing/')}>${esc(c.t['nav.pricing'])}</a></li>
        <li><a href="${href('faq/')}" class="nav-link"${here('faq/')}>${esc(c.t['nav.faq'])}</a></li>
        <li><a href="${esc(c.d.guideUrl)}" class="nav-link">${esc(c.t['nav.guide'])}</a></li>
        <li><a href="${esc(c.d.repoUrl)}" class="btn-buy" target="_blank" rel="noopener noreferrer">GitHub</a></li>
      </ul>
    </div>
  </nav>
`;
}

function footer(c: Ctx): string {
  const langs = LOCALES.map((l) =>
    `<li><a href="${rel(c.dir, dirOf(l, c.page))}" hreflang="${l}" lang="${l}"${l === c.l ? ' aria-current="true"' : ''}>${esc(NATIVE[l])}</a></li>`).join('\n          ');
  return `  <footer class="footer">
    <div class="footer-content">
      <nav class="sf-langs" aria-label="${esc(c.t['lang.label'])}">
        <p>${esc(c.t['lang.label'])}</p>
        <ul>
          ${langs}
        </ul>
      </nav>
      <div class="footer-links">
        <a href="/tools/" class="footer-link">${esc(c.t['footer.tools'])}</a>
        <a href="/privacy/" class="footer-link">${esc(c.t['footer.privacy'])}</a>
        <a href="/terms/" class="footer-link">${esc(c.t['footer.terms'])}</a>
        <a href="/support/" class="footer-link">${esc(c.t['footer.support'])}</a>
      </div>
      <p class="sf-copy">${esc(c.t['footer.copy'].replace('{year}', String(c.year)))}</p>
    </div>
  </footer>
  <script src="/apps/app-showcase.js" defer></script>
  <script src="/tools/_shared/tools.js" defer></script>
</body>
</html>
`;
}

/** The sign-up button: a link when a sign-up address is set, otherwise an honest, non-clickable "not open yet". */
function cta(c: Ctx): string {
  if (c.d.signupUrl) return `<a class="btn-buy" href="${esc(c.d.signupUrl)}">${esc(c.t['cta.open'])}</a>`;
  return `<span class="btn-buy is-closed" role="note">${esc(c.t['cta.closed'])}</span><p class="sf-closed-hint">${esc(c.t['cta.closedHint'])}</p>`;
}

function picture(c: Ctx, name: string, sizes: [number, number], dims: [number, number], altKey: string, cls = 'tl-shot'): string {
  const assets = rel(c.dir, 'assets/screens').replace(/\/$/, '');
  const [a, b] = sizes;
  return `<picture>
            <source media="(prefers-color-scheme: dark)" srcset="${assets}/${name}-dark-${a}.webp ${a}w, ${assets}/${name}-dark-${b}.webp ${b}w" sizes="(max-width: 612px) 92vw, ${a}px">
            <img class="${cls}" src="${assets}/${name}-light-${b}.webp" srcset="${assets}/${name}-light-${a}.webp ${a}w, ${assets}/${name}-light-${b}.webp ${b}w" sizes="(max-width: 612px) 92vw, ${a}px" width="${dims[0]}" height="${dims[1]}" alt="${esc(c.t[altKey])}" loading="lazy" decoding="async">
          </picture>`;
}

const FAQ_GROUPS: { id: string; key: string; items: string[] }[] = [
  { id: 'edition', key: 'faq.g.edition', items: ['edition', 'why', 'open', 'networks'] },
  { id: 'security', key: 'faq.g.security', items: ['encrypted', 'notprotect', 'lost', 'others'] },
  { id: 'accounts', key: 'faq.g.accounts', items: ['byo', 'keys'] },
  { id: 'texting', key: 'faq.g.texting', items: ['textoff', 'textself', 'textsoon'] },
  { id: 'leaving', key: 'faq.g.leaving', items: ['leave', 'stop', 'cost', 'help', 'optional'] },
];
const faqAnswerKey = (c: Ctx, id: string) => (id === 'open' ? (c.d.signupUrl ? 'faq.open.a.open' : 'faq.open.a.closed') : id === 'optional' ? 'note.support' : `faq.${id}.a`);

function faqItem(c: Ctx, id: string): string {
  return `<div class="faq-item" id="${id}">
            <h3 class="faq-q"><button class="faq-question" aria-expanded="false" aria-controls="a-${id}"><span>${esc(c.t[`faq.${id}.q`])}</span><span class="faq-icon" aria-hidden="true">▼</span></button></h3>
            <div class="faq-answer" id="a-${id}"><p>${esc(c.t[faqAnswerKey(c, id)])}</p></div>
          </div>`;
}

function pageHome(c: Ctx): string {
  const { t } = c;
  const story = (n: number, flipped: boolean, figure: string) => `    <section class="tl-chapter${flipped ? ' is-flipped' : ''}">
      <div class="tl-spread">
        <div class="tl-copy">
          <p class="tl-eyebrow"><span class="tl-num">0${n}</span><span>${esc(t[`story.${n}.eyebrow`])}</span></p>
          <h2 class="tl-display">${esc(t[`story.${n}.h`])}</h2>
          <p class="tl-lede">${esc(t[`story.${n}.p`])}</p>
        </div>${figure}
      </div>
    </section>`;
  const fig = (inner: string, cls = '') => `
        <figure class="tl-figure${cls}">
          ${inner}
        </figure>`;
  const teaser = ['edition', 'encrypted', 'byo', 'textoff', 'leave'].map((id) => `<li><a href="${rel(c.dir, dirOf(c.l, 'faq/'))}#${id}">${esc(t[`faq.${id}.q`])}</a></li>`).join('\n          ');
  return head(c, t['home.title'], t['home.description']) + nav(c) + `
  <header class="tl-hero">
    <p class="tl-hero-kicker">Shoutfetti · ${esc(t['badge.hosted'])}</p>
    <h1>${rich(t['home.h1'])}</h1>
    <p class="tl-hero-standfirst">${esc(t['home.standfirst'])}</p>
    <div class="tl-cta">
      ${cta(c)}
    </div>
    <p class="tl-alt-links"><a href="${rel(c.dir, dirOf(c.l, 'pricing/'))}">${esc(t['cta.prices'])}</a><span aria-hidden="true">·</span><a href="${rel(c.dir, '')}">${esc(t['cta.self'])}</a></p>
  </header>

  <section class="tl-statement">
    <span class="tl-ornament" aria-hidden="true"></span>
    <p>${esc(t['home.statement'])}</p>
  </section>

  <main id="main">
${story(1, false, fig(picture(c, 'social', [560, 1100], [1100, 780], 'shot.social.alt')))}
${story(2, true, fig(picture(c, 'home', [560, 1100], [1100, 780], 'shot.home.alt')))}
${story(3, false, fig(picture(c, 'join', [320, 640], [640, 1385], 'shot.join.alt'), ' is-phone'))}
${story(4, true, '')}
${story(5, false, '')}
  </main>

  <section class="tl-trust">
    <div class="tl-trust-inner">
      <p class="tl-eyebrow">${esc(t['trust.eyebrow'])}</p>
      <h2 class="tl-display">${esc(t['trust.h'])}</h2>
      <p class="tl-lede">${esc(t['trust.p'])}</p>
      <p class="tl-trust-more"><a class="learn-more" href="${rel(c.dir, dirOf(c.l, 'faq/'))}#encrypted">${esc(t['trust.link'])}</a></p>
    </div>
  </section>

  <section class="dp-section sf-teaser" aria-labelledby="teaser">
    <h2 id="teaser">${esc(t['teaser.h'])}</h2>
    <ul class="sf-teaser-list">
          ${teaser}
    </ul>
    <p><a class="learn-more" href="${rel(c.dir, dirOf(c.l, 'faq/'))}">${esc(t['cta.faq'])}</a></p>
  </section>

  <section class="dp-closing">
    <h2>${esc(t['closing.h'])}</h2>
    ${cta(c)}
    <p class="sf-note">${esc(t['note.support'])}</p>
    <p class="sf-note">${esc(t['note.leave'])}</p>
  </section>

` + footer(c);
}

function pageHeader(c: Ctx, h1: string, stand: string, jumps: [string, string][] = []): string {
  const j = jumps.length ? `\n      <ul class="dp-jumps">\n${jumps.map(([id, k]) => `        <li><a href="#${id}">${esc(c.t[k])}</a></li>`).join('\n')}\n      </ul>` : '';
  return `    <header class="dp-header">
      <p class="dp-eyebrow">Shoutfetti · ${esc(c.t['badge.hosted'])}</p>
      <h1>${esc(h1)}</h1>
      <p class="dp-standfirst">${esc(stand)}</p>${j}
    </header>`;
}

function closing(c: Ctx): string {
  return `  <section class="dp-closing">
    <h2>${esc(c.t['closing.h'])}</h2>
    ${cta(c)}
    <p class="dp-alt"><a href="${rel(c.dir, dirOf(c.l, ''))}">${esc(c.t['nav.overview'])}</a></p>
  </section>

`;
}

function pageFeatures(c: Ctx): string {
  const { t } = c;
  const group = (id: string, titleKey: string, prefix: string, n: number) => `    <section class="dp-section" id="${id}">
      <h2>${esc(t[titleKey])}</h2>
      <ul class="sf-points">
${Array.from({ length: n }, (_, i) => `        <li>${esc(t[`${prefix}.${i + 1}`])}</li>`).join('\n')}
      </ul>
    </section>`;
  const groups: [string, string, string, number][] = [
    ['social', 'features.g.social', 'features.social', 3], ['email', 'features.g.email', 'features.email', 2],
    ['contacts', 'features.g.contacts', 'features.contacts', 2], ['flyers', 'features.g.flyers', 'features.flyers', 2],
    ['more', 'features.g.more', 'features.more', 3], ['different', 'features.g.diff', 'features.diff', 3], ['soon', 'features.g.soon', 'features.soon', 1],
  ];
  return head(c, t['features.title'], t['features.description']) + nav(c) + `  <main id="main">
${pageHeader(c, t['features.h1'], t['features.standfirst'], groups.map(([id, k]) => [id, k] as [string, string]))}
${groups.map((g) => group(...g)).join('\n')}
  </main>

` + closing(c) + footer(c);
}

function pagePricing(c: Ctx): string {
  const { t, d } = c;
  const plan = d.plans.filter((p) => p.enabled).map((p) => {
    const price = priceFor(c, p);
    const priceHtml = price
      ? `<p class="dp-price">${esc(price)} <span class="sf-per">${esc(t['pricing.per.month'])}</span></p>`
      : `<p class="dp-price sf-tbc">${esc(t['pricing.tbc'])}</p><p class="sf-tbc-note">${esc(t['pricing.tbc.note'])}</p>`;
    return `        <div class="dp-plan is-featured">
          <span class="dp-plan-badge">${esc(t['badge.hosted'])}</span>
          <p class="dp-plan-name">${esc(t['pricing.plan.hosted'])}</p>
          ${priceHtml}
          <p>${esc(t['pricing.plan.hosted.p'])}</p>
          <ul class="sf-points">
            <li>${esc(t['pricing.plan.storage'].replace('{gb}', String(p.storageGB)))}</li>
            <li>${esc(t['pricing.plan.byo'])}</li>
            <li>${esc(t['pricing.plan.all'])}</li>
            <li>${esc(t['pricing.plan.texting.off'])}</li>
          </ul>
          <div class="sf-plan-cta">${cta(c)}</div>
        </div>`;
  }).join('\n');
  const rows: [string, string, string][] = [
    ['cmp.cost', 'cmp.cost.self', 'cmp.cost.hosted'], ['cmp.runs', 'cmp.runs.self', 'cmp.runs.hosted'], ['cmp.data', 'cmp.data.self', 'cmp.data.hosted'],
    ['cmp.read', 'cmp.read.self', 'cmp.read.hosted'], ['cmp.accounts', 'cmp.accounts.both', 'cmp.accounts.both'], ['cmp.texting', 'cmp.texting.self', 'cmp.texting.hosted'],
    ['cmp.setup', 'cmp.setup.self', 'cmp.setup.hosted'], ['cmp.help', 'cmp.help.self', 'cmp.help.hosted'], ['cmp.leave', 'cmp.leave.self', 'cmp.leave.hosted'],
  ];
  return head(c, t['pricing.title'], t['pricing.description']) + nav(c) + `  <main id="main">
${pageHeader(c, t['pricing.h1'], t['pricing.standfirst'], [['plans', 'pricing.plans'], ['others', 'pricing.others.h'], ['compare', 'pricing.compare'], ['paying', 'note.heading']])}
    <section class="dp-section" id="plans">
      <h2>${esc(t['pricing.plans'])}</h2>
      <div class="dp-plans">
${plan}
        <div class="dp-plan">
          <p class="dp-plan-name">${esc(t['pricing.plan.self'])}</p>
          <p class="dp-price">${esc(t['pricing.free'])}</p>
          <p>${esc(t['pricing.plan.self.p'])}</p>
          <ul class="sf-points">
            <li>${esc(t['pricing.self.item.1'])}</li>
            <li>${esc(t['pricing.self.item.2'])}</li>
            <li>${esc(t['pricing.self.item.3'])}</li>
          </ul>
          <div class="sf-plan-cta"><a class="learn-more" href="${esc(d.repoUrl)}" target="_blank" rel="noopener noreferrer">${esc(t['cta.self'])}</a></div>
        </div>
      </div>
    </section>

    <section class="dp-section" id="others">
      <h2>${esc(t['pricing.others.h'])}</h2>
      <p class="dp-lede">${esc(t['pricing.others.p'])}</p>
    </section>

    <section class="dp-section" id="compare">
      <h2>${esc(t['pricing.compare'])}</h2>
      <div class="dp-table-wrap">
        <table class="dp-compare">
          <caption>${esc(t['pricing.compare.caption'])}</caption>
          <thead>
            <tr><th scope="col">${esc(t['pricing.compare.what'])}</th><th scope="col">${esc(t['pricing.plan.self'])}</th><th scope="col" class="is-us">${esc(t['pricing.plan.hosted'])}</th></tr>
          </thead>
          <tbody>
${rows.map(([a, b, h]) => `            <tr><th scope="row">${esc(t[a])}</th><td>${esc(t[b])}</td><td class="is-us">${esc(t[h])}</td></tr>`).join('\n')}
          </tbody>
        </table>
      </div>
    </section>

    <section class="dp-section" id="paying">
      <h2>${esc(t['note.heading'])}</h2>
      <p class="dp-lede">${esc(t['note.support'])}</p>
      <p class="dp-lede">${esc(t['note.leave'])}</p>
    </section>
  </main>

` + closing(c) + footer(c);
}

function pageFaq(c: Ctx): string {
  const { t } = c;
  return head(c, t['faq.title'], t['faq.description']) + nav(c) + `  <main id="main">
${pageHeader(c, t['faq.h1'], t['faq.standfirst'], FAQ_GROUPS.map((g) => [g.id, g.key] as [string, string]))}
    <section class="dp-section" id="faq">
${FAQ_GROUPS.map((g) => `      <div class="dp-faq-group" id="${g.id}">
        <h2>${esc(t[g.key])}</h2>
        <div class="faq-list">
          ${g.items.map((id) => faqItem(c, id)).join('\n          ')}
        </div>
      </div>`).join('\n')}
    </section>
  </main>

` + closing(c) + footer(c);
}

/** Every file the build would write, keyed by path under docs/site. Pure: no disk writes. */
export function renderAll(data = loadData(), strings: (l: Locale) => Record<string, string> = loadStrings, year = 2026): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of LOCALES) {
    const t = strings(l);
    for (const page of PAGES) {
      const dir = dirOf(l, page);
      const c: Ctx = { l, t, d: data, page, dir, year };
      const html = page === '' ? pageHome(c) : page === 'features/' ? pageFeatures(c) : page === 'pricing/' ? pagePricing(c) : pageFaq(c);
      out.set(posix.join(dir, 'index.html'), html);
    }
  }
  return out;
}

function writeAll(files: Map<string, string>): void {
  for (const e of readdirSync(OUT, { withFileTypes: true }).filter((x) => x.isDirectory() || x.name === 'index.html')) {
    rmSync(join(OUT, e.name), { recursive: true, force: true });
  }
  for (const [p, html] of files) {
    const f = join(ROOT, 'docs/site', p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, html);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = renderAll();
  if (process.argv.includes('--check')) {
    const stale = [...files].filter(([p, h]) => !existsSync(join(ROOT, 'docs/site', p)) || readFileSync(join(ROOT, 'docs/site', p), 'utf8') !== h);
    if (stale.length) { console.error(`stale: ${stale.length} page(s), e.g. ${stale[0][0]}. Run the build.`); process.exit(1); }
    console.log(`ok: ${files.size} pages are up to date`);
  } else {
    mkdirSync(OUT, { recursive: true });
    writeAll(files);
    console.log(`wrote ${files.size} pages to docs/site/hosted`);
  }
}
