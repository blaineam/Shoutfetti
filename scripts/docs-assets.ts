// The style sheet and the little bit of script for the documentation site. No fonts or files from
// anywhere else: the site uses the reader's own system fonts. No yellow, gold or amber.

const light = `
  --bg: #ffffff;
  --surface: #f6f3fc;
  --surface-2: #ece7f7;
  --text: #1c1a26;
  --muted: #55526a;
  --border: #d6d0e6;
  --accent: #5b21b6;
  --accent-text: #ffffff;
  --link: #5b21b6;
  --note-bg: #eaf1ff; --note-line: #1d4ed8;
  --tip-bg: #e9f8ee; --tip-line: #15803d;
  --warn-bg: #fdecea; --warn-line: #b42318;
  --plan-bg: #f1eafd; --plan-line: #6d28d9;
  --focus: #1d4ed8;
  --shadow: 0 1px 2px rgb(28 26 38 / 8%), 0 4px 16px rgb(28 26 38 / 6%);`;

const dark = `
  --bg: #13111b;
  --surface: #1c1928;
  --surface-2: #272336;
  --text: #ece9f6;
  --muted: #b5b0cc;
  --border: #3a3550;
  --accent: #c4b5fd;
  --accent-text: #1a1033;
  --link: #cdbffd;
  --note-bg: #17233f; --note-line: #7aa2ff;
  --tip-bg: #12281b; --tip-line: #5fd08a;
  --warn-bg: #351916; --warn-line: #ff8f84;
  --plan-bg: #261b40; --plan-line: #b9a2ff;
  --focus: #9db8ff;
  --shadow: none;`;

export const THEME_JS = `(function () {
  try {
    var saved = localStorage.getItem('sf-docs-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);
  } catch (e) {}
  document.documentElement.classList.add('js');
})();
`;

export const DOCS_CSS = `
:root {${light}
  color-scheme: light dark;
  --radius: 10px;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {${dark}
  }
}
:root[data-theme="dark"] {${dark}
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }

*, *::before, *::after { box-sizing: border-box; }
html { scroll-padding-top: 5rem; -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--text); font: 1rem/1.65 var(--font); }
img { max-width: 100%; height: auto; }
a { color: var(--link); text-underline-offset: 0.18em; }
a:hover { text-decoration-thickness: 2px; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; border-radius: 4px; }
code, pre, kbd { font-family: var(--mono); }
.skip { position: absolute; left: 1rem; top: -4rem; background: var(--accent); color: var(--accent-text); padding: 0.6rem 1rem; border-radius: 0 0 var(--radius) var(--radius); z-index: 100; font-weight: 600; }
.skip:focus { top: 0; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* Header */
.top { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 0.5rem; padding: 0.6rem 1rem; background: var(--bg); border-bottom: 1px solid var(--border); }
.top__brand { display: flex; align-items: center; gap: 0.5rem; color: var(--text); font-weight: 700; text-decoration: none; margin-right: auto; }
.top__brand b { color: var(--muted); font-weight: 600; }
.top__brand svg { color: var(--accent); }
.btn, .top button, .top__link { font: inherit; }
.top button, .top__link { display: inline-flex; align-items: center; gap: 0.4rem; min-height: 2.5rem; min-width: 2.5rem; justify-content: center; padding: 0 0.75rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); cursor: pointer; text-decoration: none; }
.top button:hover, .top__link:hover { background: var(--surface-2); }
.top kbd { font-size: 0.75rem; border: 1px solid var(--border); border-radius: 4px; padding: 0 0.3rem; color: var(--muted); }
[data-search-open], [data-menu] { display: none !important; }
.js [data-search-open] { display: inline-flex !important; }

@media (max-width: 34rem) { .top [data-search-open] span, .top [data-search-open] kbd { display: none; } .top__brand span { white-space: nowrap; } .top { gap: 0.35rem; padding: 0.5rem 0.75rem; } }

/* Page frame */
.shell { display: grid; grid-template-columns: minmax(0, 1fr); max-width: 80rem; margin: 0 auto; }
.nav { padding: 1rem; border-bottom: 1px solid var(--border); }
.doc { padding: 1.5rem 1rem 3rem; min-width: 0; }
.toc { display: none; }
@media (min-width: 52rem) {
  .shell { grid-template-columns: 17rem minmax(0, 1fr); }
  .nav { position: sticky; top: 3.75rem; align-self: start; max-height: calc(100vh - 3.75rem); overflow-y: auto; border-bottom: 0; border-right: 1px solid var(--border); padding: 1.25rem 1rem 2rem; }
  .doc { padding: 2rem 2.25rem 4rem; }
}
@media (min-width: 76rem) {
  .shell { grid-template-columns: 17rem minmax(0, 1fr) 15rem; }
  .toc { display: block; position: sticky; top: 3.75rem; align-self: start; max-height: calc(100vh - 3.75rem); overflow-y: auto; padding: 2rem 1rem; font-size: 0.875rem; }
  .shell--home { grid-template-columns: 17rem minmax(0, 1fr); }
}
@media (max-width: 51.99rem) {
  .js [data-menu] { display: inline-flex !important; }
  .js .nav { display: none; }
  .js .nav.is-open { display: block; }
}

/* Navigation */
.nav h2 { margin: 1.1rem 0 0.35rem; font-size: 0.75rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.nav h2:first-child { margin-top: 0; }
.nav ul { list-style: none; margin: 0; padding: 0; }
.nav a { display: block; padding: 0.35rem 0.6rem; border-radius: 8px; color: var(--text); text-decoration: none; }
.nav a:hover { background: var(--surface); }
.nav a[aria-current="page"] { background: var(--accent); color: var(--accent-text); font-weight: 600; }
.nav .num { display: inline-block; min-width: 1.6em; color: var(--muted); font-variant-numeric: tabular-nums; }
.nav a[aria-current="page"] .num { color: inherit; }
.toc h2 { margin: 0 0 0.5rem; font-size: 0.75rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.toc ul { list-style: none; margin: 0; padding: 0; border-left: 1px solid var(--border); }
.toc a { display: block; padding: 0.2rem 0.75rem; color: var(--muted); text-decoration: none; }
.toc a:hover { color: var(--text); }
.toc .toc__3 a { padding-left: 1.5rem; }

/* Prose */
.prose { max-width: 46rem; }
.prose > :first-child { margin-top: 0; }
.prose h1 { font-size: clamp(1.9rem, 4vw, 2.5rem); line-height: 1.15; margin: 0 0 1rem; letter-spacing: -0.01em; }
.prose h2 { font-size: 1.5rem; line-height: 1.25; margin: 2.5rem 0 0.75rem; padding-top: 0.5rem; border-top: 1px solid var(--border); }
.prose h3 { font-size: 1.2rem; margin: 1.75rem 0 0.5rem; }
.prose p, .prose ul, .prose ol { margin: 0.8rem 0; }
.prose li { margin: 0.3rem 0; }
.prose li > p { margin: 0.4rem 0; }
.prose ol { counter-reset: step; list-style: none; padding-left: 0; }
.prose ol > li { counter-increment: step; position: relative; padding-left: 2.6rem; margin: 0.8rem 0; }
.prose ol > li::before { content: counter(step); position: absolute; left: 0; top: 0.1rem; width: 1.8rem; height: 1.8rem; border-radius: 50%; background: var(--accent); color: var(--accent-text); font-weight: 700; font-size: 0.9rem; display: grid; place-items: center; }
.prose ul { padding-left: 1.4rem; }
.prose ul.tasks { list-style: none; padding-left: 0; }
.prose ul.tasks input { margin-right: 0.4rem; }
.prose ol ol, .prose ul ol { margin-top: 0.5rem; }
.anchor { margin-left: 0.4rem; text-decoration: none; opacity: 0; color: var(--muted); font-weight: 400; }
h2:hover .anchor, h3:hover .anchor, .anchor:focus { opacity: 1; }
code { background: var(--surface-2); border-radius: 5px; padding: 0.1em 0.35em; font-size: 0.9em; overflow-wrap: anywhere; }
figure.code { position: relative; margin: 1rem 0; }
figure.code pre { margin: 0; padding: 1rem 4.5rem 1rem 1rem; overflow-x: auto; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); font-size: 0.875rem; line-height: 1.5; }
figure.code code { background: none; padding: 0; font-size: inherit; overflow-wrap: normal; }
.copy { position: absolute; top: 0.5rem; right: 0.5rem; min-height: 2rem; padding: 0 0.7rem; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); font: 0.8rem var(--font); cursor: pointer; }
.copy:hover { background: var(--surface-2); }
.copy[data-state="done"] { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }
.table { overflow-x: auto; margin: 1rem 0; border: 1px solid var(--border); border-radius: var(--radius); }
table { border-collapse: collapse; width: 100%; font-size: 0.925rem; }
th, td { text-align: left; vertical-align: top; padding: 0.55rem 0.75rem; border-bottom: 1px solid var(--border); }
th { background: var(--surface); font-weight: 600; white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
img { border-radius: var(--radius); border: 1px solid var(--border); }
.img-dark { display: none; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .img-light { display: none; }
  :root:not([data-theme="light"]) .img-dark { display: block; }
}
:root[data-theme="dark"] .img-light { display: none; }
:root[data-theme="dark"] .img-dark { display: block; }
:root[data-theme="light"] .img-dark { display: none; }
.prose img { display: block; margin: 1.25rem 0; box-shadow: var(--shadow); }
.prose img.img-dark { display: none; }
blockquote { margin: 1rem 0; padding: 0.1rem 1rem; border-left: 4px solid var(--border); color: var(--muted); }
hr { border: 0; border-top: 1px solid var(--border); margin: 2rem 0; }
.callout { margin: 1.25rem 0; padding: 0.75rem 1rem; border-left: 5px solid var(--note-line); background: var(--note-bg); border-radius: 0 var(--radius) var(--radius) 0; }
.callout > :first-child { margin-top: 0; }
.callout > :last-child { margin-bottom: 0; }
.callout--tip { border-color: var(--tip-line); background: var(--tip-bg); }
.callout--warn { border-color: var(--warn-line); background: var(--warn-bg); }
.callout--plan { border-color: var(--plan-line); background: var(--plan-bg); }

/* Previous and next */
.doc__foot { max-width: 46rem; margin-top: 3rem; padding-top: 1.5rem; border-top: 1px solid var(--border); }
.doc__foot p { color: var(--muted); font-size: 0.9rem; }
.pager { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin-top: 1rem; }
.pager a { display: block; padding: 0.8rem 1rem; border: 1px solid var(--border); border-radius: var(--radius); text-decoration: none; color: var(--text); background: var(--surface); }
.pager a:hover { border-color: var(--accent); }
.pager small { display: block; color: var(--muted); }
.pager span { font-weight: 600; }
.pager__next { text-align: right; grid-column: 2; }
.pager__prev { grid-column: 1; }
@media (max-width: 34rem) { .pager { grid-template-columns: 1fr; } .pager__next, .pager__prev { grid-column: auto; text-align: left; } }
.site-foot { border-top: 1px solid var(--border); padding: 1.5rem 1rem; text-align: center; color: var(--muted); font-size: 0.9rem; }
.crumbs { font-size: 0.875rem; color: var(--muted); margin-bottom: 0.75rem; }
.crumbs a { color: var(--muted); }

/* Home */
.hero { max-width: 46rem; padding: 1rem 0 2rem; }
.hero__eyebrow { margin: 0; color: var(--muted); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; font-size: 0.8rem; }
.hero h1 { font-size: clamp(2.1rem, 5vw, 3.2rem); line-height: 1.1; margin: 0.4rem 0 1rem; letter-spacing: -0.02em; }
.hero__lede { font-size: 1.2rem; color: var(--muted); margin: 0 0 1.5rem; }
.hero__actions { display: flex; flex-wrap: wrap; gap: 0.75rem; }
.btn { display: inline-flex; align-items: center; min-height: 2.9rem; padding: 0 1.25rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); text-decoration: none; font-weight: 600; }
.btn:hover { background: var(--surface-2); }
.btn--primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
.btn--primary:hover { background: var(--accent); filter: brightness(1.08); }
.home-group { margin: 2rem 0; }
.home-group h2 { font-size: 1.15rem; margin: 0 0 0.75rem; }
.cards { display: grid; gap: 0.75rem; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); list-style: none; margin: 0; padding: 0; }
.cards a { display: block; height: 100%; padding: 0.9rem 1rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); text-decoration: none; }
.cards a:hover { border-color: var(--accent); }
.cards strong { display: block; }
.cards .num { color: var(--muted); font-variant-numeric: tabular-nums; margin-right: 0.35rem; }
.cards span.desc { display: block; margin-top: 0.25rem; color: var(--muted); font-size: 0.9rem; line-height: 1.45; }

/* Search */
.finder { width: min(38rem, calc(100vw - 2rem)); max-height: 80vh; margin: 8vh auto auto; padding: 1rem; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); color: var(--text); box-shadow: 0 20px 60px rgb(0 0 0 / 35%); }
.finder::backdrop { background: rgb(10 8 20 / 55%); }
.finder__label { display: block; font-weight: 600; margin-bottom: 0.4rem; }
.finder input { width: 100%; min-height: 2.8rem; padding: 0 0.9rem; font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); }
.finder__list { list-style: none; margin: 0.75rem 0 0; padding: 0; max-height: 50vh; overflow-y: auto; }
.finder__list a { display: block; padding: 0.6rem 0.75rem; border-radius: 8px; color: var(--text); text-decoration: none; }
.finder__list a[aria-selected="true"], .finder__list a:hover { background: var(--accent); color: var(--accent-text); }
.finder__list small { display: block; opacity: 0.85; font-size: 0.8rem; }
.finder__list mark { background: transparent; color: inherit; font-weight: 700; text-decoration: underline; }
.finder__status { margin: 0.6rem 0 0; color: var(--muted); font-size: 0.875rem; }
.finder__close { margin-top: 0.5rem; min-height: 2.4rem; padding: 0 1rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }

@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }
@media print {
  .top, .nav, .toc, .pager, .copy, .skip, .site-foot { display: none !important; }
  .shell { display: block; }
  body { background: #fff; color: #000; }
}
`;

export const DOCS_JS = `(function () {
  'use strict';
  var body = document.body;

  // Menu on small screens.
  var menu = document.querySelector('[data-menu]');
  var nav = document.getElementById('nav');
  if (menu && nav) {
    menu.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      menu.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Light and dark.
  var themeButton = document.querySelector('[data-theme-toggle]');
  if (themeButton) {
    themeButton.addEventListener('click', function () {
      var root = document.documentElement;
      var current = root.getAttribute('data-theme') ||
        (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      var next = current === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('sf-docs-theme', next); } catch (e) {}
    });
  }

  // Copy buttons.
  var announcer = document.getElementById('announce');
  document.querySelectorAll('[data-copy]').forEach(function (button) {
    button.addEventListener('click', function () {
      var code = button.parentElement.querySelector('code');
      var text = code ? code.textContent : '';
      var done = function () {
        button.textContent = 'Copied';
        button.setAttribute('data-state', 'done');
        if (announcer) announcer.textContent = 'Copied to the clipboard';
        setTimeout(function () { button.textContent = 'Copy'; button.removeAttribute('data-state'); if (announcer) announcer.textContent = ''; }, 1800);
      };
      var fallback = function () {
        var area = document.createElement('textarea');
        area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
        document.body.appendChild(area); area.select();
        try { document.execCommand('copy'); done(); } catch (e) { button.textContent = 'Press Ctrl+C'; }
        document.body.removeChild(area);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    });
  });

  // Search.
  var dialog = document.querySelector('[data-finder]');
  var input = document.querySelector('[data-finder-input]');
  var list = document.querySelector('[data-finder-list]');
  var status = document.querySelector('[data-finder-status]');
  if (!dialog || !input || !list || typeof dialog.showModal !== 'function') return;
  var index = null;
  var loading = false;
  var selected = -1;

  // Both addresses come from the build, but they are checked anyway: only a relative path (no scheme,
  // no leading slash) is ever put into a link or a script tag.
  function relativePath(value) {
    var v = String(value == null ? '' : value);
    return /^(?![a-zA-Z][a-zA-Z0-9+.-]*:)(?![\\/\\\\])[^\\u0000-\\u001f]*$/.test(v) ? v : null;
  }

  function load(then) {
    if (index) return then();
    if (window.__SF_SEARCH) { index = window.__SF_SEARCH; return then(); }
    if (loading) return;
    loading = true;
    status.textContent = 'Loading the search...';
    var script = document.createElement('script');
    var searchPath = relativePath(body.getAttribute('data-search'));
    if (!searchPath) { loading = false; status.textContent = 'Search could not be loaded.'; return; }
    script.src = searchPath;
    script.onload = function () { index = window.__SF_SEARCH || []; loading = false; status.textContent = ''; then(); };
    script.onerror = function () { loading = false; status.textContent = 'Search could not be loaded.'; };
    document.head.appendChild(script);
  }

  function words(text) { return text.toLowerCase().split(/[^\\p{L}\\p{N}]+/u).filter(Boolean); }

  function search(query) {
    var terms = words(query);
    if (!terms.length) return [];
    var results = [];
    index.forEach(function (entry) {
      var head = (entry.p + ' ' + entry.h).toLowerCase();
      var text = entry.x.toLowerCase();
      var score = 0;
      for (var i = 0; i < terms.length; i++) {
        var t = terms[i];
        var inHead = head.indexOf(t) !== -1;
        var inText = text.indexOf(t) !== -1;
        if (!inHead && !inText) return;
        score += (inHead ? 5 : 0) + (inText ? 1 : 0);
        if (entry.h && entry.h.toLowerCase().indexOf(t) === 0) score += 3;
      }
      results.push({ entry: entry, score: score });
    });
    results.sort(function (a, b) { return b.score - a.score; });
    return results.slice(0, 8).map(function (r) { return r.entry; });
  }

  function mark(target, text, terms) {
    var lower = text.toLowerCase();
    var at = 0;
    while (at < text.length) {
      var best = -1, len = 0;
      for (var i = 0; i < terms.length; i++) {
        var p = lower.indexOf(terms[i], at);
        if (p !== -1 && (best === -1 || p < best)) { best = p; len = terms[i].length; }
      }
      if (best === -1) break;
      target.appendChild(document.createTextNode(text.slice(at, best)));
      var m = document.createElement('mark');
      m.textContent = text.slice(best, best + len);
      target.appendChild(m);
      at = best + len;
    }
    target.appendChild(document.createTextNode(text.slice(at)));
  }

  function snippet(entry, terms) {
    var lower = entry.x.toLowerCase();
    var at = -1;
    for (var i = 0; i < terms.length && at === -1; i++) at = lower.indexOf(terms[i]);
    var start = Math.max(0, at - 40);
    var piece = entry.x.slice(start, start + 120);
    return (start > 0 ? '... ' : '') + piece + (start + 120 < entry.x.length ? ' ...' : '');
  }

  function select(n) {
    var links = list.querySelectorAll('a');
    if (!links.length) return;
    selected = (n + links.length) % links.length;
    links.forEach(function (a, i) { a.setAttribute('aria-selected', i === selected ? 'true' : 'false'); });
    links[selected].scrollIntoView({ block: 'nearest' });
  }

  function show() {
    var query = input.value;
    var terms = words(query);
    list.textContent = '';
    selected = -1;
    if (!terms.length) { status.textContent = ''; return; }
    var found = search(query);
    var root = body.getAttribute('data-root');
    found.forEach(function (entry) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      var target = relativePath(root + entry.u);
      if (!target) return;
      a.href = target;
      var title = document.createElement('span');
      mark(title, entry.h ? entry.p + ': ' + entry.h : entry.p, terms);
      var small = document.createElement('small');
      mark(small, snippet(entry, terms), terms);
      a.appendChild(title); a.appendChild(small);
      li.appendChild(a); list.appendChild(li);
    });
    status.textContent = found.length ? found.length + (found.length === 1 ? ' result' : ' results') : 'Nothing found. Try fewer or simpler words.';
    if (found.length) select(0);
  }

  function open() {
    if (!dialog.open) dialog.showModal();
    input.focus(); input.select();
    load(show);
  }

  document.querySelectorAll('[data-search-open]').forEach(function (b) { b.addEventListener('click', open); });
  input.addEventListener('input', function () { load(show); });
  input.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowDown') { event.preventDefault(); select(selected + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); select(selected - 1); }
    else if (event.key === 'Enter') {
      var links = list.querySelectorAll('a');
      if (links[selected]) { event.preventDefault(); window.location.href = links[selected].href; }
    }
  });
  var close = document.querySelector('[data-finder-close]');
  if (close) close.addEventListener('click', function () { dialog.close(); });
  dialog.addEventListener('click', function (event) { if (event.target === dialog) dialog.close(); });
  document.addEventListener('keydown', function (event) {
    var tag = (event.target && event.target.tagName) || '';
    if (event.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(tag) && !event.metaKey && !event.ctrlKey) { event.preventDefault(); open(); }
  });
})();
`;
