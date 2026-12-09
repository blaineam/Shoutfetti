// "npm run docs": turns the guides in docs/guide/ into a plain static website in dist-docs/.
// Sidebar, previous and next, search, copy buttons, light and dark, nothing to install.
// The build FAILS on a broken link, a missing picture, a missing heading anchor or a picture
// with no description, and then checks the finished pages again.
//
//   node scripts/docs.ts [--out dist-docs] [--base https://example.com/docs/]
//
// With --base (the address the site will be served from, ending in a slash) every page also names its
// own address as the canonical one, carries a share picture and links back to the project's home page,
// which is one level above the base. Without it the pages use relative links only and work from any folder.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { DOCS_CSS, DOCS_JS, THEME_JS } from './docs-assets.ts';
import { anchorsOf, escapeHtml, plain, render, type Heading } from './docs-markdown.ts';

/** What a path is, or nothing when it is missing (one call, so the file cannot change between a check and a use). */
function statOrUndefined(path: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function readTextOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

const root = resolve(import.meta.dirname, '..');
const guideDir = join(root, 'docs', 'guide');
const REPO = 'https://github.com/blaineam/Shoutfetti';
/** The address the site will be served from, when the build was given one with --base. */
let base: URL | null = null;
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 10);

interface Page {
  /** File name without the number and extension, which is also the address: `install` becomes `install.html`. */
  slug: string;
  number: string;
  file: string;
  title: string;
  description: string;
  markdown: string;
  anchors: Set<string>;
}

/** How the menu groups the pages. A page that is in no group goes under "More". */
const GROUPS: Array<[string, string[]]> = [
  ['Get set up', ['start-here', 'install', 'public-pages-cloudflare', 'register-twilio', 'telnyx', 'send-from-iphone']],
  ['Use it', ['contacts-and-consent', 'first-text', 'email', 'social-and-calendar', 'facebook-instagram', 'x', 'youtube', 'tiktok', 'haven', 'iphone-automations', 'short-links', 'live-chat', 'repeating-sends', 'flyers-and-labels']],
  ['Stay safe', ['keeping-it-safe', 'encryption', 'rules', 'troubleshooting']],
  ['Look things up', ['faq', 'glossary']],
  ['Moving on', ['move-to-worker', 'move-to-another-instance', 'hosted-mode']],
];

function frontMatter(text: string, file: string, problems: string[]): { meta: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) { problems.push(`${file}: no front matter (title and description) at the top`); return { meta: {}, body: text }; }
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]!] = kv[2]!.trim().replace(/^"(.*)"$/, '$1');
  }
  return { meta, body: text.slice(m[0].length) };
}

function loadPages(problems: string[]): Page[] {
  const pages: Page[] = [];
  for (const name of readdirSync(guideDir).filter((f) => /^\d\d-.+\.md$/.test(f)).sort()) {
    const file = join(guideDir, name);
    const { meta, body } = frontMatter(readFileSync(file, 'utf8'), name, problems);
    if (!meta.title) problems.push(`${name}: front matter has no title`);
    if (!meta.description) problems.push(`${name}: front matter has no description`);
    pages.push({ slug: name.slice(3, -3), number: name.slice(0, 2), file, title: meta.title ?? name, description: meta.description ?? '', markdown: body, anchors: anchorsOf(body) });
  }
  const seen = new Set<string>();
  for (const p of pages) {
    if (seen.has(p.title)) problems.push(`${p.file}: the title "${p.title}" is used twice`);
    seen.add(p.title);
  }
  const listed = new Set(GROUPS.flatMap(([, slugs]) => slugs));
  for (const slug of listed) if (!pages.some((p) => p.slug === slug)) problems.push(`The menu lists "${slug}" but docs/guide has no such page`);
  return pages;
}

const pageUrl = (p: Pick<Page, 'slug'>): string => `${p.slug}.html`;

function pngSize(file: string): { width: number; height: number } | null {
  if (extname(file) !== '.png') return null;
  const b = readFileSync(file);
  return b.length > 24 && b.toString('latin1', 1, 4) === 'PNG' ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null;
}

const imageFiles = new Set<string>();

function build(out: string): { problems: string[]; pages: Page[]; files: number } {
  const problems: string[] = [];
  const pages = loadPages(problems);
  const byFile = new Map(pages.map((p) => [p.file, p]));

  /** Finds where a link goes. Other guides become pages here; other repository files become GitHub links. */
  function linkFor(page: Page, target: string): string {
    if (/^(https?:|mailto:)/.test(target)) return target;
    const [path = '', frag] = target.split('#');
    if (!path) {
      if (frag && !page.anchors.has(frag)) problems.push(`${page.slug}: no heading #${frag} on this page`);
      return target;
    }
    const resolved = resolve(guideDir, path);
    const tail = frag ? `#${frag}` : '';
    const guide = byFile.get(resolved);
    if (guide) {
      if (frag && !guide.anchors.has(frag)) problems.push(`${page.slug}: ${target} has no heading #${frag}`);
      return `${pageUrl(guide)}${tail}`;
    }
    const rel = relative(root, resolved);
    const info = rel.startsWith('..') ? undefined : statOrUndefined(resolved);
    if (!info) {
      problems.push(`${page.slug}: broken link ${target}`);
      return target;
    }
    const isDir = info.isDirectory();
    if (!isDir && resolved.endsWith('.md') && frag) {
      const text = readTextOrUndefined(resolved);
      if (text === undefined || !anchorsOf(text).has(frag)) problems.push(`${page.slug}: ${target} has no heading #${frag}`);
    }
    return `${REPO}/${isDir ? 'tree' : 'blob'}/main/${rel.split(sep).join('/')}${tail}`;
  }

  /** A picture, with a dark twin when a `-dark` file sits beside a `-light` one. */
  function imageFor(page: Page, src: string, alt: string, rawAlt: string): string {
    const file = resolve(guideDir, src);
    if (!existsSync(file) || statSync(file).isDirectory()) { problems.push(`${page.slug}: missing picture ${src}`); return ''; }
    if (!rawAlt) problems.push(`${page.slug}: picture ${src} has no description (alt text)`);
    const name = relative(join(root, 'docs'), file);
    if (name.startsWith('..')) problems.push(`${page.slug}: picture ${src} is outside docs/`);
    const dark = file.replace(/-light(\.\w+)$/, '-dark$1');
    const hasDark = dark !== file && existsSync(dark);
    imageFiles.add(file);
    if (hasDark) imageFiles.add(dark);
    const tag = (f: string, extra: string): string => {
      const size = pngSize(f);
      return `<img ${extra}src="${escapeHtml(relative(join(root, 'docs'), f).split(sep).join('/'))}"${size ? ` width="${size.width}" height="${size.height}"` : ''} loading="lazy">`;
    };
    if (!hasDark) return tag(file, `alt="${alt}" `);
    return `${tag(file, `class="img-light" alt="${alt}" `)}${tag(dark, 'class="img-dark" alt="" aria-hidden="true" ')}`;
  }

  const rendered = pages.map((page) => {
    const headings: Heading[] = [];
    const html = render(page.markdown, { headings, link: (t) => linkFor(page, t), image: (s, a, r) => imageFor(page, s, a, r) });
    if (headings.filter((h) => h.level === 1).length !== 1) problems.push(`${page.slug}: needs exactly one # heading`);
    return { page, html, headings };
  });

  const css = DOCS_CSS;
  const assets = { css: `docs.${hash(css)}.css`, js: `docs.${hash(DOCS_JS)}.js`, theme: `theme.${hash(THEME_JS)}.js`, search: `search.${hash(JSON.stringify(rendered.map((r) => r.html)))}.js` };

  const files: string[] = [];
  const write = (name: string, content: string): void => {
    const target = join(out, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    files.push(name);
  };

  // The order the menu shows is the order of previous and next.
  const ordered: Page[] = GROUPS.flatMap(([, slugs]) => slugs.map((s) => pages.find((p) => p.slug === s)).filter((p): p is Page => Boolean(p)));
  for (const p of pages) if (!ordered.includes(p)) ordered.push(p);

  write(`assets/${assets.css}`, css);
  write(`assets/${assets.js}`, DOCS_JS);
  write(`assets/${assets.theme}`, THEME_JS);
  write(`assets/${assets.search}`, `window.__SF_SEARCH=${JSON.stringify(searchIndex(rendered))};\n`);
  for (const file of imageFiles) {
    const to = join(out, relative(join(root, 'docs'), file));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(file, to);
    files.push(relative(out, to));
  }

  write('index.html', layout({ title: 'Shoutfetti documentation', description: 'Step by step guides for setting up texting, email, social posts and flyers for a small business. Plain language, short steps.', home: true, current: null, body: homeBody(ordered), headings: [], assets, prev: null, next: null, ordered, source: 'docs/guide' }));
  for (const { page, html, headings } of rendered) {
    const at = ordered.indexOf(page);
    write(pageUrl(page), layout({ title: `${plain(page.title)} · Shoutfetti docs`, description: page.description, home: false, current: page, body: html, headings, assets, prev: at > 0 ? ordered[at - 1]! : null, next: at < ordered.length - 1 ? ordered[at + 1]! : null, ordered, source: relative(root, page.file).split(sep).join('/') }));
  }
  return { problems, pages, files: files.length };
}

const ICONS = {
  logo: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><g fill="currentColor"><rect x="3" y="4" width="5" height="3" rx="1" transform="rotate(-25 5.500 5.500)"/><rect x="15" y="3" width="5" height="3" rx="1" transform="rotate(30 17.500 4.500)"/><circle cx="12" cy="9" r="1.800"/><rect x="5" y="14" width="5" height="3" rx="1" transform="rotate(20 7.500 15.500)"/><circle cx="18" cy="14" r="2"/><rect x="11" y="17" width="5" height="3" rx="1" transform="rotate(-35 13.500 18.500)"/></g></svg>',
  search: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="6.500" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4.500 4.500" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  theme: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500z" fill="currentColor"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};

function homeBody(ordered: Page[]): string {
  const card = (p: Page): string => `<li><a href="${pageUrl(p)}"><strong><span class="num">${p.number}</span>${escapeHtml(plain(p.title))}</strong><span class="desc">${escapeHtml(p.description)}</span></a></li>`;
  const groups = GROUPS.map(([label, slugs]) => {
    const members = slugs.map((s) => ordered.find((p) => p.slug === s)).filter((p): p is Page => Boolean(p));
    return members.length ? `<section class="home-group"><h2>${escapeHtml(label)}</h2><ul class="cards">${members.map(card).join('')}</ul></section>` : '';
  }).join('');
  const first = ordered[0]!;
  const twilio = ordered.find((p) => p.slug === 'register-twilio');
  return `<div class="hero"><p class="hero__eyebrow">Documentation</p><h1>Texting, email and posts for your small business, one short step at a time.</h1><p class="hero__lede">Shoutfetti runs on your own computer. These guides walk you from nothing to your first text, in plain words. No technical background needed.</p><div class="hero__actions"><a class="btn btn--primary" href="${pageUrl(first)}">Start here</a>${twilio ? `<a class="btn" href="${pageUrl(twilio)}">Register for texting</a>` : ''}</div></div>
<aside class="callout"><p><strong>Early software.</strong> Texting, email and social posting have been tested only against pretend versions of Twilio, SmartPost and a mail server. None has been run against the real services yet. Each guide says what to watch for.</p></aside>
${groups}`;
}

interface LayoutInput {
  title: string; description: string; home: boolean; current: Page | null; body: string; headings: Heading[];
  assets: { css: string; js: string; theme: string; search: string }; prev: Page | null; next: Page | null; ordered: Page[]; source: string;
}

/** The project's home page: one level above the docs, when a base address was given. */
const homeUrl = (): string => new URL('../', base!).href;
const homeLink = (): string => base ? `<a class="top__link" href="${homeUrl()}">Shoutfetti home</a>` : '';

/** Canonical address, address and share picture for a page; nothing without --base. */
function baseTags(i: LayoutInput): string {
  if (!base) return '';
  const url = new URL(i.home || !i.current ? '' : pageUrl(i.current), base).href;
  const image = new URL('../assets/og.jpg', base).href;
  return `
<link rel="canonical" href="${url}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image">`;
}

function layout(i: LayoutInput): string {
  const nav = `<a href="index.html"${i.home ? ' aria-current="page"' : ''}>Overview</a>`;
  const groups = GROUPS.map(([label, slugs]) => {
    const members = slugs.map((s) => i.ordered.find((p) => p.slug === s)).filter((p): p is Page => Boolean(p));
    if (!members.length) return '';
    return `<h2>${escapeHtml(label)}</h2><ul>${members.map((p) => `<li><a href="${pageUrl(p)}"${p === i.current ? ' aria-current="page"' : ''}><span class="num">${p.number}</span>${escapeHtml(plain(p.title))}</a></li>`).join('')}</ul>`;
  }).join('');
  const toc = i.headings.filter((h) => h.level === 2 || h.level === 3);
  const pager = i.home ? '' : `<nav class="pager" aria-label="Previous and next page">${i.prev ? `<a class="pager__prev" href="${pageUrl(i.prev)}" rel="prev"><small>Previous</small><span>${escapeHtml(plain(i.prev.title))}</span></a>` : ''}${i.next ? `<a class="pager__next" href="${pageUrl(i.next)}" rel="next"><small>Next</small><span>${escapeHtml(plain(i.next.title))}</span></a>` : ''}</nav>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(i.title)}</title>
<meta name="description" content="${escapeHtml(i.description)}">
<meta property="og:title" content="${escapeHtml(i.title)}">
<meta property="og:description" content="${escapeHtml(i.description)}">
<meta property="og:type" content="article">${baseTags(i)}
<meta name="color-scheme" content="light dark">
<script src="assets/${i.assets.theme}"></script>
<link rel="stylesheet" href="assets/${i.assets.css}">
</head>
<body data-root="" data-search="assets/${i.assets.search}">
<a class="skip" href="#main">Skip to the page</a>
<header class="top" role="banner">
  <button type="button" data-menu aria-label="Menu" aria-expanded="false" aria-controls="nav">${ICONS.menu}</button>
  <a class="top__brand" href="index.html">${ICONS.logo}<span>Shoutfetti <b>docs</b></span></a>
  <button type="button" data-search-open aria-label="Search the documentation (shortcut: slash)">${ICONS.search}<span>Search</span><kbd aria-hidden="true">/</kbd></button>
  ${homeLink()}<a class="top__link" href="${REPO}" rel="noopener">GitHub</a>
  <button type="button" data-theme-toggle aria-label="Switch between light and dark">${ICONS.theme}</button>
</header>
<div class="shell${i.home ? ' shell--home' : ''}">
  <nav class="nav" id="nav" aria-label="Guide">${nav}${groups}</nav>
  <main id="main" class="doc" tabindex="-1">
    <article class="prose">
${i.body}
    </article>
    ${i.home ? '' : `<footer class="doc__foot">
      <p><a href="${REPO}/blob/main/${escapeHtml(i.source)}" rel="noopener">View this page on GitHub</a></p>
      ${pager}
    </footer>`}
  </main>
  ${toc.length > 2 && !i.home ? `<aside class="toc" aria-label="On this page"><h2>On this page</h2><ul>${toc.map((h) => `<li class="toc__${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`).join('')}</ul></aside>` : ''}
</div>
<footer class="site-foot" role="contentinfo"><p>Shoutfetti is free and open source (AGPL-3.0). ${base ? `<a href="${homeUrl()}">Shoutfetti home</a> · ` : ''}<a href="${REPO}" rel="noopener">Source code</a></p></footer>
<div id="announce" class="visually-hidden" role="status" aria-live="polite"></div>
<dialog class="finder" data-finder aria-label="Search the documentation">
  <div class="finder__body">
    <label class="finder__label" for="finder-input">Search the documentation</label>
    <input id="finder-input" type="search" autocomplete="off" placeholder="Try: STOP, passkey, Twilio" data-finder-input>
    <ul class="finder__list" data-finder-list></ul>
    <p class="finder__status" role="status" data-finder-status></p>
    <button class="finder__close" type="button" data-finder-close>Close</button>
  </div>
</dialog>
<script src="assets/${i.assets.js}" defer></script>
</body>
</html>
`;
}

const decode = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** The search index: one entry for each section of each page. */
function searchIndex(rendered: Array<{ page: Page; html: string; headings: Heading[] }>): Array<{ p: string; h: string; u: string; x: string }> {
  const out: Array<{ p: string; h: string; u: string; x: string }> = [];
  for (const { page, html, headings } of rendered) {
    for (const chunk of html.split(/(?=<h[23] id=")/)) {
      const id = /^<h[23] id="([^"]+)"/.exec(chunk)?.[1];
      const text = decode(plain(chunk.replace(/^<h[23][^>]*>[\s\S]*?<\/h[23]>/, ' ').replace(/<button[\s\S]*?<\/button>/g, ' ').replace(/<\/(p|li|tr|h\d|figure|aside|td|th)>/g, ' ')));
      if (!text) continue;
      out.push({ p: plain(page.title), h: id ? headings.find((h) => h.id === id)?.text ?? '' : '', u: `${pageUrl(page)}${id ? `#${id}` : ''}`, x: text.slice(0, 1200) });
    }
  }
  return out;
}

/** Opens every finished page again and checks what a reader would click. */
export function checkSite(out: string): string[] {
  const problems: string[] = [];
  const htmlFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.html')) htmlFiles.push(full);
    }
  };
  walk(out);
  const idsOf = new Map<string, Set<string>>();
  const texts = new Map<string, string>();
  for (const file of htmlFiles) {
    const text = readFileSync(file, 'utf8');
    texts.set(file, text);
    idsOf.set(file, new Set([...text.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!)));
  }
  for (const [file, text] of texts) {
    const name = relative(out, file);
    for (const m of text.matchAll(/<img\b[^>]*>/g)) {
      const alt = /\salt="([^"]*)"/.exec(m[0]);
      if (!alt || (!alt[1] && !/aria-hidden="true"/.test(m[0]))) problems.push(`${name}: a picture has no alt text: ${m[0].slice(0, 80)}`);
    }
    for (const m of text.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const target = decode(m[1]!);
      if (/^(https?:|mailto:|data:)/.test(target)) continue;
      const [path = '', frag] = target.split('#');
      const to = path ? resolve(dirname(file), path) : file;
      if (!to.startsWith(out) || !existsSync(to)) { problems.push(`${name}: broken link or picture ${target}`); continue; }
      if (frag && to.endsWith('.html') && !idsOf.get(to)?.has(frag)) problems.push(`${name}: ${target} points at a heading that does not exist`);
    }
  }
  return problems;
}

function main(): void {
  const args = process.argv.slice(2);
  const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : undefined;
  const baseArg = args.includes('--base') ? args[args.indexOf('--base') + 1] : undefined;
  if (args.includes('--base')) {
    if (!baseArg || !/^https:\/\/\S+\/$/.test(baseArg)) throw new Error('--base needs an https address that ends in a slash, such as https://example.com/docs/');
    base = new URL(baseArg);
  }
  const out = resolve(root, outArg ?? 'dist-docs');
  if (relative(root, out).startsWith('..') || out === root) throw new Error(`Refusing to write to ${out}: it must be a folder inside the project.`);
  rmSync(out, { recursive: true, force: true });
  const { problems, pages, files } = build(out);
  problems.push(...checkSite(out));
  if (problems.length) {
    for (const p of problems) console.error(`docs: ${p}`);
    console.error(`docs: ${problems.length} problem${problems.length === 1 ? '' : 's'}. The site was not accepted.`);
    process.exit(1);
  }
  console.log(`docs: ${pages.length} pages and ${files} files written to ${relative(root, out)}/. Links, pictures and anchors checked: all good.`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) main();
