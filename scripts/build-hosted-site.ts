// Builds the hosted-edition marketing site (landing, features, pricing, FAQ) as a self-contained static folder in nine languages.
// Source of truth: site/src/ (hosted.json = the one file the owner edits; strings/<lang>.json = all visible text).
// Output: site/dist/ , served by the control plane at "/" (English) and "/<lang>/". Root-absolute links, no external fetches,
// no script at all (the control plane's policy allows none). Run: npm run site:build   (add --check to build into memory and verify only)
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PLANS, X_LINK_UNITS, type Plan as EnforcedPlan } from '../src/server/managed/usage.ts';

export const LOCALES = ['en', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans'] as const;
export type Locale = (typeof LOCALES)[number];
const NATIVE: Record<Locale, string> = {
  en: 'English', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어', 'pt-BR': 'Português (Brasil)', 'zh-Hans': '简体中文',
};
export const PAGES = ['', 'features/', 'pricing/', 'faq/'] as const;
/** Legal pages: English only until the owner or a lawyer has approved the text. Served at /terms/ and /privacy/. */
export const LEGAL_PAGES = ['terms/', 'privacy/'] as const;
export interface Legal { operatorName: string; contactEmail: string; policyEmail: string; governingLaw: string; effectiveDate: string; hostingLocation: string }

/** priceCents is the monthly price and priceYearCents the yearly one, both in whole cents. The trial plan has neither. */
export interface Plan { key: 'trial' | 'starter' | 'pooled-social'; enabled: boolean; priceCents: number | null; priceYearCents?: number | null; storageGB?: number; storageMB?: number; allowance?: Record<'x' | 'youtube' | 'facebook' | 'instagram' | 'threads', number> }
export interface HostedData {
  /** Where every "join" button goes (the control plane's sign-up), and where "Sign in" goes. Paths on the same origin. */
  signupPath: string; signinPath: string;
  /** The public address of the site, with a trailing slash. Used only for canonical, language and sitemap addresses. */
  publicBase: string; guideUrl: string; repoUrl: string; legalBase: string;
  currency: string; pricesConfirmed: boolean; plans: Plan[]; legal: Legal;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'site/src');
const OUT = join(ROOT, 'site/dist');
const ASSETS_FROM: [string, string][] = [
  ['site/assets/hosted.css', 'assets/hosted.css'],
  ['docs/site/assets/shoutfetti.css', 'assets/shoutfetti.css'], ['docs/site/assets/icon.svg', 'assets/icon.svg'], ['docs/site/assets/og.jpg', 'assets/og.jpg'],
  ['site/vendor/app-showcase.css', 'assets/vendor/app-showcase.css'], ['site/vendor/depth.css', 'assets/vendor/depth.css'], ['site/vendor/tools.css', 'assets/vendor/tools.css'],
];

const NETWORK_QUOTA = { x: 'pooledPosts:x', youtube: 'pooledPosts:youtube', facebook: 'pooledPosts:meta', instagram: 'pooledPosts:instagram', threads: 'pooledPosts:threads' } as const;
/** Price, storage and allowance of a plan, read from the plan the control plane enforces, so the site can never show other numbers. */
function fromEnforced(key: Plan['key'], enabled: boolean, enforced: readonly EnforcedPlan[]): Plan {
  const e = enforced.find((x) => x.key === key);
  if (!e) throw new Error(`plan "${key}" is not in the control plane's plan table (usage.ts)`);
  const bytes = e.quota.storageBytes ?? 0;
  const allowance = Object.fromEntries(Object.entries(NETWORK_QUOTA).map(([n, q]) => [n, e.quota[q] ?? 0])) as NonNullable<Plan['allowance']>;
  return { key, enabled, priceCents: e.priceCents, priceYearCents: e.yearlyCents ?? null, allowance, ...(bytes >= 1024 ** 3 ? { storageGB: bytes / 1024 ** 3 } : { storageMB: Math.round(bytes / 1024 ** 2) }) };
}

export function loadData(path = join(SRC, 'hosted.json'), enforced: readonly EnforcedPlan[] = DEFAULT_PLANS): HostedData {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Omit<HostedData, 'plans'> & { plans: { key: Plan['key']; enabled: boolean }[] };
  const d = { ...raw, plans: raw.plans.map((p) => fromEnforced(p.key, p.enabled, enforced)) } as HostedData;
  for (const p of d.plans) {
    const whole = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
    if (p.key !== 'trial' && p.enabled && d.pricesConfirmed && !(whole(p.priceCents) && whole(p.priceYearCents))) {
      throw new Error(`pricesConfirmed is true but plan "${p.key}" has no valid priceCents and priceYearCents (whole cents)`);
    }
  }
  for (const k of ['signupPath', 'signinPath'] as const) {
    if (!/^\/[A-Za-z0-9._~\-/]*$/.test(d[k]) || d[k].startsWith('//')) throw new Error(`${k} must be a path on this site, like /join`);
  }
  for (const k of ['contactEmail', 'policyEmail'] as const) if (d.legal[k] && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(d.legal[k])) throw new Error(`legal.${k} is not an email address`);
  if (!/^https:\/\/[^/]+\/$/.test(d.publicBase)) throw new Error('publicBase must be an https:// address ending in /');
  if (!/^https:\/\/[^/]+$/.test(d.legalBase)) throw new Error('legalBase must be an https:// origin with no trailing slash');
  return d;
}
export function loadStrings(l: Locale, dir = join(SRC, 'strings')): Record<string, string> {
  return JSON.parse(readFileSync(join(dir, `${l}.json`), 'utf8'));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** `*word*` becomes <em>. Everything else is escaped. */
const rich = (s: string) => esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>');

/** The address of a page on this site: "/" for English, "/de/" for German, then the page ("features/"). */
const urlOf = (l: Locale, page: string) => `/${l === 'en' ? '' : l + '/'}${page}`;

interface Ctx { l: Locale; t: Record<string, string>; d: HostedData; page: string; year: number }

const trialMB = (c: Ctx) => c.d.plans.find((p) => p.key === 'trial')?.storageMB ?? 512;

function priceFor(c: Ctx, cents: number | null | undefined): string | null {
  if (!c.d.pricesConfirmed || !cents) return null;
  return new Intl.NumberFormat(c.l, { style: 'currency', currency: c.d.currency }).format(cents / 100);
}

function head(c: Ctx, title: string, desc: string): string {
  const assets = '/assets';
  const self = (l: Locale) => `${c.d.publicBase}${urlOf(l, c.page).slice(1)}`;
  const legal = (LEGAL_PAGES as readonly string[]).includes(c.page) || c.page === '404/';
  const alts = legal ? '' : LOCALES.map((l) => `  <link rel="alternate" hreflang="${l}" href="${self(l)}">`).join('\n');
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
  <meta property="og:image" content="${c.d.publicBase}assets/og.jpg">
  <meta name="theme-color" content="#24104f">
  <link rel="icon" href="${assets}/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${assets}/vendor/app-showcase.css">
  <link rel="stylesheet" href="${assets}/vendor/depth.css">
  <link rel="stylesheet" href="${assets}/vendor/tools.css">
  <link rel="stylesheet" href="${assets}/shoutfetti.css">
  <link rel="stylesheet" href="${assets}/hosted.css">
${alts}${legal ? '' : `
  <link rel="alternate" hreflang="x-default" href="${self('en')}">`}
</head>
`;
}

function nav(c: Ctx): string {
  const here = (p: string) => (c.page === p ? ' aria-current="page"' : '');
  const href = (p: string) => urlOf(c.l, p);
  const assets = '/assets';
  return `<body>
  <a class="sf-skip" href="#main">${esc(c.t['skip'])}</a>
  <nav class="app-nav" aria-label="${esc(c.t['nav.main'])}">
    <div class="nav-container">
      <a href="${href('')}" class="nav-logo nav-brand" aria-label="Shoutfetti">
        <img class="nav-brand-icon" src="${assets}/icon.svg" alt="" width="60" height="60">
        <span class="nav-brand-name">Shoutfetti</span>
      </a>
      <a class="sf-signin-quick" href="${esc(c.d.signinPath)}">${esc(c.t['nav.signin'])}</a>
      <ul class="nav-links">
        <li><a href="${href('')}" class="nav-link"${here('')}>${esc(c.t['nav.overview'])}</a></li>
        <li><a href="${href('features/')}" class="nav-link"${here('features/')}>${esc(c.t['nav.features'])}</a></li>
        <li><a href="${href('pricing/')}" class="nav-link"${here('pricing/')}>${esc(c.t['nav.pricing'])}</a></li>
        <li><a href="${href('faq/')}" class="nav-link"${here('faq/')}>${esc(c.t['nav.faq'])}</a></li>
        <li><a href="${esc(c.d.guideUrl)}" class="nav-link">${esc(c.t['nav.guide'])}</a></li>
        <li class="sf-nav-signin"><a href="${esc(c.d.signinPath)}" class="nav-link">${esc(c.t['nav.signin'])}</a></li>
        <li><a href="${esc(c.d.signupPath)}" class="btn-buy">${esc(c.t['nav.join'])}</a></li>
      </ul>
    </div>
  </nav>
`;
}

function footer(c: Ctx): string {
  const langs = LOCALES.map((l) =>
    `<li><a href="${urlOf(l, (LEGAL_PAGES as readonly string[]).includes(c.page) || c.page === '404/' ? '' : c.page)}" hreflang="${l}" lang="${l}"${l === c.l ? ' aria-current="true"' : ''}>${esc(NATIVE[l])}</a></li>`).join('\n          ');
  return `  <footer class="footer">
    <div class="footer-content">
      <nav class="sf-langs" aria-label="${esc(c.t['lang.label'])}">
        <p>${esc(c.t['lang.label'])}</p>
        <ul>
          ${langs}
        </ul>
      </nav>
      <div class="footer-links">
        <a href="${esc(c.d.repoUrl)}" class="footer-link" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="/privacy/" class="footer-link">${esc(c.t['footer.privacy'])}</a>
        <a href="/terms/" class="footer-link">${esc(c.t['footer.terms'])}</a>
        <a href="${esc(c.d.legalBase)}/support/" class="footer-link">${esc(c.t['footer.support'])}</a>
      </div>
      <p class="sf-copy">${esc(c.t['footer.copy'].replace('{year}', String(c.year)))}</p>
    </div>
  </footer>
</body>
</html>
`;
}

/** Every "join" button on the site: one link to the configured sign-up address. */
function cta(c: Ctx): string {
  return `<a class="btn-buy" href="${esc(c.d.signupPath)}">${esc(c.t['cta.open'])}</a>`;
}
const signin = (c: Ctx) => `<a href="${esc(c.d.signinPath)}">${esc(c.t['cta.signin'])}</a>`;

function picture(c: Ctx, name: string, sizes: [number, number], dims: [number, number], altKey: string, cls = 'tl-shot'): string {
  const assets = '/assets/screens';
  const [a, b] = sizes;
  return `<picture>
            <source media="(prefers-color-scheme: dark)" srcset="${assets}/${name}-dark-${a}.webp ${a}w, ${assets}/${name}-dark-${b}.webp ${b}w" sizes="(max-width: 612px) 92vw, ${a}px">
            <img class="${cls}" src="${assets}/${name}-light-${b}.webp" srcset="${assets}/${name}-light-${a}.webp ${a}w, ${assets}/${name}-light-${b}.webp ${b}w" sizes="(max-width: 612px) 92vw, ${a}px" width="${dims[0]}" height="${dims[1]}" alt="${esc(c.t[altKey])}" loading="lazy" decoding="async">
          </picture>`;
}

const FAQ_GROUPS: { id: string; key: string; items: string[] }[] = [
  { id: 'edition', key: 'faq.g.edition', items: ['edition', 'why', 'open', 'networks'] },
  { id: 'security', key: 'faq.g.security', items: ['encrypted', 'notprotect', 'lost', 'others'] },
  { id: 'accounts', key: 'faq.g.accounts', items: ['byo', 'ownapps', 'keys'] },
  { id: 'texting', key: 'faq.g.texting', items: ['textoff', 'textself', 'textsoon'] },
  { id: 'leaving', key: 'faq.g.leaving', items: ['leave', 'stop', 'cost', 'tax', 'android', 'help', 'optional'] },
];
const faqAnswerKey = (_c: Ctx, id: string) => (id === 'open' ? 'faq.open.a' : id === 'optional' ? 'note.support' : `faq.${id}.a`);

function faqItem(c: Ctx, id: string): string {
  return `<div class="faq-item" id="${id}">
            <h3 class="faq-q">${esc(c.t[`faq.${id}.q`])}</h3>
            <div class="faq-answer" id="a-${id}"><p>${esc(c.t[faqAnswerKey(c, id)])}</p></div>
          </div>`;
}

/** The plan cards, driven by hosted.json: the trial plan, the paid plan (price only once confirmed) and self-hosting. */
function allowanceTable(c: Ctx): string {
  const { t, d } = c;
  const nets: [keyof NonNullable<Plan['allowance']>, string][] = [['x', 'X'], ['youtube', 'YouTube'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['threads', 'Threads']];
  const names: Record<Plan['key'], string> = { trial: t['pricing.plan.trial'], starter: t['pricing.plan.starter'], 'pooled-social': t['pricing.plan.pooled'] };
  const plans = d.plans.filter((p) => p.enabled && p.allowance);
  return `      <div class="sf-allowance">
        <h3>${esc(t['pricing.allow.h'])}</h3>
        <div class="dp-table-wrap">
          <table class="dp-compare">
            <caption>${esc(t['pricing.allow.caption'])}</caption>
            <thead><tr><th scope="col">${esc(t['pricing.allow.plan'])}</th>${nets.map(([, n]) => `<th scope="col">${n}</th>`).join('')}</tr></thead>
            <tbody>
${plans.map((p) => `              <tr><th scope="row">${esc(names[p.key])}</th>${nets.map(([k]) => `<td>${new Intl.NumberFormat(c.l).format(p.allowance![k])}</td>`).join('')}</tr>`).join('\n')}
            </tbody>
          </table>
        </div>
        <p class="sf-note">${esc(t['pricing.allow.note'].replace('{link}', String(X_LINK_UNITS)))}</p>
        <p class="sf-note">${esc(t['pricing.networks.note'])}</p>
      </div>`;
}

function planCards(c: Ctx): string {
  const { t, d } = c;
  const card = (p: Plan): string => {
    const trial = p.key === 'trial';
    const month = priceFor(c, p.priceCents), year = priceFor(c, p.priceYearCents);
    const priceHtml = trial
      ? `<p class="dp-price">${esc(t['pricing.trial.price'])}</p>`
      : month
        ? `<p class="dp-price">${esc(month)} <span class="sf-per">${esc(t['pricing.per.month'])}</span></p>${year ? `<p class="sf-or-year">${esc(t['pricing.or'])} ${esc(year)} <span class="sf-per">${esc(t['pricing.per.year'])}</span></p>` : ''}`
        : `<p class="dp-price sf-tbc">${esc(t['pricing.tbc'])}</p><p class="sf-tbc-note">${esc(t['pricing.tbc.note'])}</p>`;
    const storage = trial ? t['pricing.trial.storage'].replace('{mb}', String(p.storageMB)) : t['pricing.plan.storage'].replace('{gb}', String(p.storageGB));
        const bullets = [storage, t['pricing.plan.allowance'], t['pricing.plan.email'], t['pricing.plan.all'], t['pricing.plan.texting.off']];
    const name = trial ? t['pricing.plan.trial'] : p.key === 'pooled-social' ? t['pricing.plan.pooled'] : t['pricing.plan.starter'];
    const blurb = trial ? t['pricing.plan.trial.p'] : p.key === 'pooled-social' ? t['pricing.plan.pooled.p'] : t['pricing.plan.starter.p'];
    return `        <div class="dp-plan${trial ? ' is-featured' : ''}">
          <span class="dp-plan-badge">${esc(trial ? t['pricing.badge.now'] : t['pricing.badge.later'])}</span>
          <p class="dp-plan-name">${esc(name)}</p>
          ${priceHtml}
          <p>${esc(blurb)}</p>
          <ul class="sf-points">
${bullets.map((b) => `            <li>${esc(b)}</li>`).join('\n')}
          </ul>
          <div class="sf-plan-cta">${cta(c)}</div>
        </div>`;
  };
  return `      <div class="dp-plans">
${d.plans.filter((p) => p.enabled).map(card).join('\n')}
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
${allowanceTable(c)}
      <p class="dp-lede sf-billing-later">${esc(t['pricing.billing.later'])}</p>
      <p class="dp-lede">${esc(t['pricing.tax'])}</p>
      <p class="dp-lede">${esc(t['pricing.android'])}</p>`;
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
  const teaser = ['edition', 'encrypted', 'byo', 'textoff', 'leave'].map((id) => `<li><a href="${urlOf(c.l, 'faq/')}#${id}">${esc(t[`faq.${id}.q`])}</a></li>`).join('\n          ');
  return head(c, t['home.title'], t['home.description']) + nav(c) + `
  <header class="tl-hero">
    <p class="tl-hero-kicker">Shoutfetti · ${esc(t['badge.hosted'])}</p>
    <h1>${rich(t['home.h1'])}</h1>
    <p class="tl-hero-standfirst">${esc(t['home.standfirst'])}</p>
    <div class="tl-cta">
      ${cta(c)}
    </div>
    <p class="tl-alt-links"><a href="${urlOf(c.l, 'pricing/')}">${esc(t['cta.prices'])}</a><span aria-hidden="true">·</span><a href="${esc(c.d.repoUrl)}" target="_blank" rel="noopener noreferrer">${esc(t['cta.self'])}</a><span aria-hidden="true">·</span>${signin(c)}</p>
  </header>

  <section class="tl-statement">
    <span class="tl-ornament" aria-hidden="true"></span>
    <p>${esc(t['home.statement'])}</p>
  </section>

  <section class="dp-section sf-steps" id="how" aria-labelledby="how-h">
    <h2 id="how-h">${esc(t['how.h'])}</h2>
    <ol class="sf-step-list">
${[1, 2, 3].map((n) => `      <li><span class="sf-step-num" aria-hidden="true">${n}</span><h3>${esc(t[`how.${n}.h`])}</h3><p>${esc(t[`how.${n}.p`])}</p></li>`).join('\n')}
    </ol>
    <p class="sf-section-cta">${cta(c)}</p>
  </section>

  <section class="dp-section sf-who" id="who" aria-labelledby="who-h">
    <h2 id="who-h">${esc(t['who.h'])}</h2>
    <ul class="sf-cards">
${[1, 2, 3].map((n) => `      <li><h3>${esc(t[`who.${n}.h`])}</h3><p>${esc(t[`who.${n}.p`])}</p></li>`).join('\n')}
    </ul>
  </section>

  <main id="main">
${story(1, false, fig(picture(c, 'social', [560, 1100], [1100, 780], 'shot.social.alt')))}
${story(2, true, fig(picture(c, 'home', [560, 1100], [1100, 780], 'shot.home.alt')))}
${story(3, false, fig(picture(c, 'join', [320, 640], [640, 1385], 'shot.join.alt'), ' is-phone'))}
${story(4, true, '')}
${story(5, false, '')}
  </main>

  <section class="dp-section sf-byo" id="byo" aria-labelledby="byo-h">
    <h2 id="byo-h">${esc(t['byo.h'])}</h2>
    <p class="dp-lede">${esc(t['byo.p'])}</p>
    <ul class="sf-points">
${[1, 2, 3].map((n) => `      <li>${esc(t[`byo.${n}`])}</li>`).join('\n')}
    </ul>
    <p><a class="learn-more" href="${urlOf(c.l, 'faq/')}#byo">${esc(t['byo.link'])}</a></p>
  </section>

  <section class="tl-trust" id="security">
    <div class="tl-trust-inner">
      <p class="tl-eyebrow">${esc(t['trust.eyebrow'])}</p>
      <h2 class="tl-display">${esc(t['trust.h'])}</h2>
      <p class="tl-lede">${esc(t['trust.p'])}</p>
      <p class="tl-trust-more"><a class="learn-more" href="${urlOf(c.l, 'faq/')}#encrypted">${esc(t['trust.link'])}</a></p>
    </div>
  </section>

  <section class="dp-section sf-plans" id="pricing" aria-labelledby="plans-h">
    <h2 id="plans-h">${esc(t['plan.h'])}</h2>
    <p class="dp-lede">${esc(t['plan.p'].replace('{mb}', String(trialMB(c))))}</p>
${planCards(c)}
    <p><a class="learn-more" href="${urlOf(c.l, 'pricing/')}">${esc(t['cta.prices'])}</a></p>
  </section>

  <section class="dp-section sf-teaser" aria-labelledby="teaser">
    <h2 id="teaser">${esc(t['teaser.h'])}</h2>
    <ul class="sf-teaser-list">
          ${teaser}
    </ul>
    <p><a class="learn-more" href="${urlOf(c.l, 'faq/')}">${esc(t['cta.faq'])}</a></p>
  </section>

  <section class="dp-closing">
    <h2>${esc(t['closing.h'])}</h2>
    ${cta(c)}
    <p class="dp-alt">${signin(c)}</p>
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
    <p class="dp-alt">${signin(c)}<span aria-hidden="true"> · </span><a href="${urlOf(c.l, '')}">${esc(c.t['nav.overview'])}</a></p>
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
  const { t } = c;
  const rows: [string, string, string][] = [
    ['cmp.cost', 'cmp.cost.self', 'cmp.cost.hosted'], ['cmp.runs', 'cmp.runs.self', 'cmp.runs.hosted'], ['cmp.data', 'cmp.data.self', 'cmp.data.hosted'],
    ['cmp.read', 'cmp.read.self', 'cmp.read.hosted'], ['cmp.accounts', 'cmp.accounts.both', 'cmp.accounts.hosted'], ['cmp.texting', 'cmp.texting.self', 'cmp.texting.hosted'],
    ['cmp.setup', 'cmp.setup.self', 'cmp.setup.hosted'], ['cmp.help', 'cmp.help.self', 'cmp.help.hosted'], ['cmp.leave', 'cmp.leave.self', 'cmp.leave.hosted'],
  ];
  return head(c, t['pricing.title'], t['pricing.description']) + nav(c) + `  <main id="main">
${pageHeader(c, t['pricing.h1'], t['pricing.standfirst'], [['plans', 'pricing.plans'], ['others', 'pricing.others.h'], ['compare', 'pricing.compare'], ['paying', 'note.heading']])}
    <section class="dp-section" id="plans">
      <h2>${esc(t['pricing.plans'])}</h2>
${planCards(c)}
      <p class="dp-lede sf-trial-note">${esc(t['plan.p'].replace('{mb}', String(trialMB(c))))}</p>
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

const LEGAL_FIELDS: [keyof Legal, string][] = [
  ['operatorName', 'operator name (who runs the service, in the terms and the privacy notice)'], ['contactEmail', 'general contact email address'], ['policyEmail', 'policy contact email address (terms, privacy, legal)'],
  ['governingLaw', 'governing law and courts (terms section 14)'], ['effectiveDate', 'date the terms and notice were last updated'],
  ['hostingLocation', 'where the service runs (privacy section 11)'],
];
/** The legal fields the owner has not filled in yet. Each shows as a marked "to be set" in the text until then. */
export const legalPlaceholders = (d: HostedData) => LEGAL_FIELDS.filter(([k]) => !d.legal[k].trim()).map(([k, what]) => `legal.${k}: ${what}`);

interface LegalDoc { title: string; description: string; h1: string; standfirst: string; sections: { id: string; h: string; p?: string[]; ul?: string[] }[] }
function pageLegal(c: Ctx, kind: 'terms' | 'privacy'): string {
  const doc = JSON.parse(readFileSync(join(SRC, 'legal', `${kind}.en.json`), 'utf8')) as LegalDoc;
  const L = c.d.legal;
  const trial = c.d.plans.find((p) => p.key === 'trial')?.storageMB ?? 512;
  const todo = (label: string) => `<span class="sf-todo">[to be set: ${esc(label)}]</span>`;
  const val = (v: string, label: string) => (v.trim() ? esc(v.trim()) : todo(label));
  const mail = (v: string, label: string) => (v.trim() ? `<a href="mailto:${esc(v.trim())}">${esc(v.trim())}</a>` : todo(label));
  const tokens: Record<string, string> = {
    operator: val(L.operatorName, 'operator name'), email: mail(L.contactEmail, 'contact email'), policy: mail(L.policyEmail, 'policy email'),
    law: val(L.governingLaw, 'governing law'), date: val(L.effectiveDate, 'date'), hosting: val(L.hostingLocation, 'hosting location'),
    trial: `${trial} MB`, support: esc(c.t['note.support']),
  };
  const fill = (text: string) => esc(text).replace(/\{(\w+)\}/g, (m, k: string) => tokens[k] ?? m)
    .replace(/&lt;privacy&gt;(.*?)&lt;\/privacy&gt;/g, '<a href="/privacy/">$1</a>').replace(/&lt;terms&gt;(.*?)&lt;\/terms&gt;/g, '<a href="/terms/">$1</a>');
  const body = doc.sections.map((sec) => `    <section class="dp-section sf-legal" id="${sec.id}">
      <h2>${esc(sec.h)}</h2>
${(sec.p ?? []).map((x) => `      <p>${fill(x)}</p>`).join('\n')}${sec.ul ? `\n      <ul class="sf-points">\n${sec.ul.map((x) => `        <li>${fill(x)}</li>`).join('\n')}\n      </ul>` : ''}
    </section>`).join('\n');
  return head(c, doc.title, doc.description) + nav(c) + `  <main id="main">
${pageHeader(c, doc.h1, doc.standfirst)}
${body}
  </main>

` + closing(c) + footer(c);
}

const read = (rel: string) => readFileSync(join(ROOT, rel));
const lastmod = (year: number) => `${year}-12-11`;

/** Every file the build would write, keyed by path under site/dist. Pure: no disk writes. Text files are strings; assets are bytes. */
export function renderAll(data = loadData(), strings: (l: Locale) => Record<string, string> = loadStrings, year = 2026): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of LOCALES) {
    const t = strings(l);
    for (const page of PAGES) {
      const c: Ctx = { l, t, d: data, page, year };
      const html = page === '' ? pageHome(c) : page === 'features/' ? pageFeatures(c) : page === 'pricing/' ? pagePricing(c) : pageFaq(c);
      out.set(posix.join(urlOf(l, page).slice(1), 'index.html'), html);
    }
  }
  const en = strings('en');
  for (const page of LEGAL_PAGES) out.set(posix.join(page, 'index.html'), pageLegal({ l: 'en', t: en, d: data, page, year }, page === 'terms/' ? 'terms' : 'privacy'));
  out.set('404.html', head({ l: 'en', t: en, d: data, page: '404/', year }, 'Page not found · Shoutfetti', 'That page does not exist.') + nav({ l: 'en', t: en, d: data, page: '404/', year }) + `  <main id="main">
${pageHeader({ l: 'en', t: en, d: data, page: '404/', year }, 'Page not found', 'That page does not exist. It may have moved.')}
    <section class="dp-section"><p class="dp-lede"><a class="learn-more" href="/">${esc(en['nav.overview'])}</a></p></section>
  </main>

` + footer({ l: 'en', t: en, d: data, page: '404/', year }));
  out.set('robots.txt', `User-agent: *\nAllow: /\nDisallow: /cp/\n\nSitemap: ${data.publicBase}sitemap.xml\n`);
  const entries = LOCALES.flatMap((l) => PAGES.map((page) => {
    const alts = LOCALES.map((a) => `    <xhtml:link rel="alternate" hreflang="${a}" href="${data.publicBase}${urlOf(a, page).slice(1)}"/>`).join('\n');
    return `  <url>\n    <loc>${data.publicBase}${urlOf(l, page).slice(1)}</loc>\n    <lastmod>${lastmod(year)}</lastmod>\n${alts}\n  </url>`;
  }));
  for (const page of LEGAL_PAGES) entries.push(`  <url>\n    <loc>${data.publicBase}${page}</loc>\n    <lastmod>${lastmod(year)}</lastmod>\n  </url>`);
  out.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`);
  return out;
}

/** The static files copied as they are: styles, the small script, the icon, the share picture and the screenshots. */
export function assetFiles(): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const [from, to] of ASSETS_FROM) out.set(to, read(from));
  const shots = join(ROOT, 'docs/site/assets/screens');
  for (const f of readdirSync(shots).filter((n) => n.endsWith('.webp'))) out.set(`assets/screens/${f}`, readFileSync(join(shots, f)));
  return out;
}

function writeAll(files: Map<string, string>, assets: Map<string, Buffer>): void {
  rmSync(OUT, { recursive: true, force: true });
  for (const [p, body] of [...files, ...assets]) {
    const f = join(OUT, p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = renderAll();
  const assets = assetFiles();
  if (process.argv.includes('--check')) {
    console.log(`ok: ${files.size} pages and ${assets.size} assets would be written to site/dist`);
  } else {
    writeAll(files, assets);
    console.log(`wrote ${files.size} pages and ${assets.size} assets to site/dist`);
    const todo = legalPlaceholders(loadData());
    if (todo.length) console.log(`LEGAL DRAFT: the terms and privacy notice are a draft for the owner/lawyer to review (see site/LEGAL-DRAFT.md). Unset placeholders:\n  - ${todo.join('\n  - ')}`);
  }
}
