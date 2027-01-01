// The hosted-edition marketing pages: nine languages with no missing key, honest placeholders, and a few guards on what may be claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DEFAULT_PLANS, X_LINK_UNITS } from '../src/server/managed/usage.ts';
import { LOCALES, assetFiles, legalPlaceholders, loadData, loadStrings, renderAll, type HostedData } from '../scripts/build-hosted-site.ts';

const ROOT = join(import.meta.dirname, '..');
const en = loadStrings('en');
const data = loadData();
const withData = (over: Partial<HostedData>): HostedData => ({ ...data, ...over });
const priced = (cents: number) => data.plans.map((p) => (p.key === 'trial' ? p : { ...p, priceCents: cents, priceYearCents: cents * 10 }));
const pathOf = (l: string, page = '') => `${l === 'en' ? '' : l + '/'}${page}index.html`;

test('every language has exactly the English keys, filled in, with the same placeholders', () => {
  const keys = Object.keys(en);
  for (const l of LOCALES) {
    const t = loadStrings(l);
    assert.deepEqual(keys.filter((k) => !(k in t)), [], `${l}: missing keys`);
    assert.deepEqual(Object.keys(t).filter((k) => !(k in en)), [], `${l}: keys English does not have`);
    for (const k of keys) {
      assert.ok(typeof t[k] === 'string' && t[k].trim() !== '', `${l}.${k} is empty`);
      for (const tok of ['{year}', '{gb}', '{mb}', '{n}', '{link}']) assert.equal(t[k].includes(tok), en[k].includes(tok), `${l}.${k}: ${tok} differs from English`);
      assert.equal((t[k].match(/\*/g) ?? []).length, (en[k].match(/\*/g) ?? []).length, `${l}.${k}: emphasis marks differ`);
    }
    if (l !== 'en') {
      const same = keys.filter((k) => t[k] === en[k]).length;
      assert.ok(same / keys.length < 0.1, `${l}: ${same} strings are still English`);
    }
  }
});

test('the renderer asks only for keys that exist, in every language (a missing key throws)', () => {
  const strict = (l: (typeof LOCALES)[number]) => new Proxy(loadStrings(l), {
    get(t, k) { if (typeof k === 'string' && !(k in t)) throw new Error(`missing string key: ${k}`); return (t as Record<string | symbol, string>)[k]; },
  });
  assert.doesNotThrow(() => renderAll(data, strict));
  assert.doesNotThrow(() => renderAll(withData({ signupPath: '/start-here', pricesConfirmed: true, plans: priced(900) }), strict));
});

test('the optional-support note is on the pricing page and the closing of the landing page, in every language', () => {
  const pages = renderAll();
  for (const l of LOCALES) {
    const note = loadStrings(l)['note.support'].replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    for (const p of ['', 'pricing/']) assert.ok(pages.get(pathOf(l, p))!.includes(note), `${l} ${p || 'home'}: support note missing`);
    assert.ok(pages.get(pathOf(l, 'pricing/'))!.includes(loadStrings(l)['note.leave']), `${l}: leave-with-your-data line missing`);
  }
});

test('the support note matches the Apple app wording when that folder is present', (t) => {
  const rel = 'Shoutfetti-Apple/ShoutfettiKit/Sources/ShoutfettiKit/SupportNote.swift';
  const f = [join(ROOT, '..', rel), join(process.env.HOME ?? '', 'Documents/mine/Personal/Apps', rel)].find(existsSync) ?? '';
  if (!f) return t.skip('Shoutfetti-Apple is not next to this repository');
  const swift = readFileSync(f, 'utf8');
  for (const l of LOCALES) assert.ok(swift.includes(loadStrings(l)['note.support']), `${l}: differs from SupportNote.swift`);
});

const amounts = (cents: number) => [(cents / 100).toFixed(2), (cents / 100).toFixed(2).replace('.', ',')];

test('prices come from the plans the control plane enforces, and show on the landing and pricing pages; unconfirmed shows a placeholder and no amount', () => {
  assert.equal(data.pricesConfirmed, true);
  const pages = renderAll();
  for (const e of DEFAULT_PLANS.filter((x) => x.priceCents)) {
    const site = data.plans.find((x) => x.key === e.key)!;
    assert.equal(site.priceCents, e.priceCents, `${e.key}: monthly price differs from usage.ts`);
    assert.equal(site.priceYearCents, e.yearlyCents, `${e.key}: yearly price differs from usage.ts`);
  }
  const trial = DEFAULT_PLANS.find((x) => x.key === 'trial')!;
  assert.equal(data.plans.find((x) => x.key === 'trial')!.storageMB, trial.quota.storageBytes! / 1024 ** 2);
  for (const l of LOCALES) {
    for (const page of ['', 'pricing/']) {
      const html = pages.get(pathOf(l, page))!;
      const nums = html.replace(/<[^>]+>/g, ' ');
      for (const e of DEFAULT_PLANS.filter((x) => x.priceCents))
        for (const cents of [e.priceCents!, e.yearlyCents!]) assert.ok(amounts(cents).some((a) => nums.includes(a)), `${l} ${page}: price ${cents} for ${e.key} missing`);
      assert.ok(!html.includes(loadStrings(l)['pricing.tbc']), `${l} ${page}: placeholder shown although prices are confirmed`);
      assert.ok(html.includes(loadStrings(l)['pricing.billing.later']) && html.includes(loadStrings(l)['pricing.trial.price']), `${l} ${page}: billing-not-built line or trial missing`);
    }
  }
  const unconfirmed = renderAll(withData({ pricesConfirmed: false }));
  for (const l of LOCALES) {
    const html = unconfirmed.get(pathOf(l, 'pricing/'))!;
    assert.ok(html.includes(loadStrings(l)['pricing.tbc']), `${l}: placeholder missing`);
    assert.ok(!/[$€£¥]\s?\d|\d\s?[$€£¥]|US\$|\bUSD\b/.test(html), `${l}: an amount appeared with no confirmed price`);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'hosted-'));
  writeFileSync(join(tmp, 'h.json'), JSON.stringify(data));
  const broken = DEFAULT_PLANS.map((x) => (x.key === 'pooled-social' ? { ...x, yearlyCents: null } : x));
  assert.throws(() => loadData(join(tmp, 'h.json'), broken), /priceYearCents/);
  assert.throws(() => loadData(join(tmp, 'h.json'), DEFAULT_PLANS.filter((x) => x.key !== 'starter')), /not in the control plane/);
});

test('every join button goes to the configured sign-up path and every page offers sign-in; the paths are checked', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hosted-'));
  for (const bad of ['https://evil.example.test/join', '//evil.example.test', 'join', '/a b']) {
    writeFileSync(join(tmp, 'h.json'), JSON.stringify({ ...data, signupPath: bad }));
    assert.throws(() => loadData(join(tmp, 'h.json')), /signupPath/, bad);
  }
  assert.equal(data.signupPath, '/join');
  assert.equal(data.signinPath, '/signin');
  for (const [path, html] of [...renderAll()].filter(([k]) => k.endsWith('.html'))) {
    assert.ok(html.includes('href="/join"'), `${path}: no join link`);
    assert.ok(html.includes('href="/signin"'), `${path}: no sign-in link`);
    assert.ok(!html.includes('is-closed'), `${path}: still has a closed sign-up state`);
  }
  for (const [path, html] of [...renderAll(withData({ signupPath: '/start-here', signinPath: '/login' }))].filter(([k]) => k.endsWith('.html'))) {
    assert.ok(html.includes('href="/start-here"') && !html.includes('href="/join"'), `${path}: the configured sign-up path is not used`);
    assert.ok(html.includes('href="/login"'), `${path}: the configured sign-in path is not used`);
  }
});

test('the landing page is a full funnel in every language: steps, audience, own accounts, security, plans, questions, final call', () => {
  for (const l of LOCALES) {
    const html = renderAll().get(pathOf(l))!;
    const t = loadStrings(l);
    for (const id of ['how', 'who', 'byo', 'security', 'pricing']) assert.ok(html.includes(`id="${id}"`), `${l}: section ${id} missing`);
    for (const k of ['how.1.h', 'who.2.h', 'byo.h', 'trust.h', 'plan.h', 'teaser.h', 'closing.h', 'note.support']) assert.ok(html.includes(t[k].replace(/&/g, '&amp;').replace(/"/g, '&quot;')), `${l}: ${k} missing`);
    assert.ok((html.match(/href="\/join"/g) ?? []).length >= 5, `${l}: too few join buttons for a funnel`);
  }
});

test('the site is self-contained: every style, script and picture comes from /assets and exists; internal links resolve', () => {
  const pages = renderAll();
  const assets = assetFiles();
  const known = new Set([...pages.keys()].map((k) => '/' + k.replace(/index\.html$/, '')));
  for (const [path, html] of pages) {
    if (!path.endsWith('.html')) continue;
    const refs = [...html.matchAll(/(?:<link[^>]*rel="stylesheet"[^>]*href|<script[^>]*src|<img[^>]*src|<link[^>]*rel="icon"[^>]*href)="([^"]+)"/g)].map((m) => m[1]);
    for (const m of html.matchAll(/srcset="([^"]+)"/g)) for (const part of m[1].split(',')) refs.push(part.trim().split(/\s+/)[0]);
    assert.ok(refs.length > 5, `${path}: found no assets`);
    for (const r of refs) assert.ok(r.startsWith('/assets/') && assets.has(r.slice(1)), `${path}: ${r} is not a bundled asset`);
    for (const m of html.matchAll(/<a [^>]*href="(\/[^"#]*)/g)) {
      if (['/join', '/signin'].includes(m[1])) continue;
      assert.ok(known.has(m[1]), `${path}: link to ${m[1]} goes nowhere`);
    }
    assert.ok(!/\son[a-z]+="/.test(html) && !/<style[ >]/.test(html) && !/ style="/.test(html), `${path}: inline script or style`);
    assert.ok(html.length < 70_000, `${path}: ${html.length} bytes is heavy for a static page`);
  }
  for (const [name, buf] of assets) {
    if (name.endsWith('.css')) assert.ok(!/@import|url\(\s*['"]?https?:/i.test(buf.toString('utf8')), `${name}: fetches something external`);
    if (name.endsWith('.js')) assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon|import\(|https?:\/\//.test(buf.toString('utf8')), `${name}: talks to the network`);
  }
  assert.match(pages.get('robots.txt')!, /Sitemap: https:\/\/[^\s]+sitemap\.xml/);
  assert.equal((pages.get('sitemap.xml')!.match(/<url>/g) ?? []).length, LOCALES.length * 4 + 2);
});

test('the build command works from a clean checkout', () => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/build-hosted-site.ts'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('the pages are semantic: one h1, a language, a main landmark, no scripts that run inline', () => {
  for (const [path, html] of [...renderAll()].filter(([k]) => k.endsWith('.html'))) {
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1, `${path}: needs exactly one h1`);
    assert.match(html, /<html lang="[A-Za-z-]+">/, path);
    assert.ok(html.includes('<main id="main">') && html.includes('class="sf-skip"'), `${path}: main landmark or skip link missing`);
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(html), `${path}: inline script`);
    assert.ok(!/<img(?![^>]*\balt=)/.test(html), `${path}: image without alt`);
  }
});

test('claims we cannot make stay out of the English copy', () => {
  const text = Object.values(en).join('\n').toLowerCase().replaceAll('no guaranteed response time', '');
  for (const bad of ['soc 2', 'soc2', 'hipaa', 'gdpr', 'iso 27001', 'certified', 'guarantee', 'unlimited', '100%', '99.9', 'approved by', 'verified by', 'military', 'unhackable', 'pancake'])
    assert.ok(!text.includes(bad), `forbidden claim: ${bad}`);
  assert.ok(!/(?<!not )end-to-end encrypt/.test(text), 'never describe it as end-to-end encrypted');
  // Owner decision 2026-12-11, wording from the control-plane session (MANAGED.md): customer-held keys, no operator read route while locked.
  // Never end-to-end, never "we can never read your data", never protection from a compromised operator, never "scheduled posts stay locked",
  // never that scheduled posts send while you are away (the queue is not bound to the networks yet).
  assert.ok(!/(?<!not )(?<!or )zero-knowledge/.test(text), 'zero-knowledge may only appear in a denial');
  for (const bad of ['never read', 'can never', 'only you can read', 'we hold the keys', 'we could read', 'send while you are away', 'keep sending', 'while you are away', 'protects against a compromised', 'protect you from a compromised'])
    assert.ok(!text.includes(bad), `forbidden claim: ${bad}`);
  const np = en['faq.notprotect.a'];
  for (const need of ['not end-to-end encryption', 'Scheduled posts are the exception', 'root access', 'does not protect against a compromised or malicious operator', 'queue times', 'no admin read'])
    assert.ok(np.includes(need), `the protects/does-not-protect answer must say: ${need}`);
  assert.ok(/gone/.test(en['faq.lost.a']) && /nobody, including us/.test(en['faq.lost.a']), 'lost passphrase must be stated plainly');
  for (const k of ['trust.p', 'cmp.read.hosted']) assert.ok(/root access/.test(en[k]) && /end-to-end/.test(en[k]) && /scheduled post/i.test(en[k]), `${k} must carry the exceptions`);
});

test('no yellow, gold or amber in the stylesheet', () => {
  const css = readFileSync(join(ROOT, 'site/assets/hosted.css'), 'utf8').toLowerCase();
  assert.ok(!/(yellow|gold|amber|#f[a-f0-9]{2}[0-9a-f]00|#ffc|#fc0|#ffd)/.test(css));
});

test('terms and privacy pages exist, are linked from every page footer, and match what is built', () => {
  const pages = renderAll();
  for (const [path, html] of pages) {
    if (!path.endsWith('.html')) continue;
    assert.ok(html.includes('href="/terms/"') && html.includes('href="/privacy/"'), `${path}: footer must link to /terms/ and /privacy/`);
  }
  const terms = pages.get('terms/index.html')!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const privacy = pages.get('privacy/index.html')!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const need of ['nobody, including us, can recover it', 'Texting runs through your own phone or your own carrier account', 'There is no billing yet', 'start when billing opens', 'Acceptable use', 'bring your own accounts', 'as is', 'Governing law', 'Membership is completely optional'])
    assert.ok(terms.toLowerCase().includes(need.toLowerCase()), `terms must cover: ${need}`);
  for (const need of ['not end-to-end encryption', 'could technically read it', 'IP addresses', 'no advertising, no analytics', 'no admin read', 'Cloudflare', 'scrubbed', 'Move to another instance'])
    assert.ok(privacy.toLowerCase().includes(need.toLowerCase()), `privacy must cover: ${need}`);
  for (const text of [terms, privacy]) {
    for (const bad of ['we do not log', 'no logs', 'best-effort', 'zero-knowledge', 'we can never read', 'guarantee', 'hipaa', 'gdpr compliant', 'soc 2'])
      assert.ok(!text.toLowerCase().includes(bad), `legal text must not say: ${bad}`);
    assert.ok(!/\$\s?\d|\d\s?(usd|dollars)/i.test(text), 'legal text must show no price');
  }
});

test('unset legal fields show as marked placeholders and are listed; set fields replace them', () => {
  const html = renderAll().get('terms/index.html')!;
  assert.equal(html.includes('sf-todo'), false, 'terms has no blanks once the owner values are set');
  const blank = withData({ legal: { operatorName: '', contactEmail: '', policyEmail: '', governingLaw: '', effectiveDate: '', hostingLocation: '' } });
  assert.equal(legalPlaceholders(blank).length, 6);
  assert.ok(renderAll(blank).get('terms/index.html')!.includes('[to be set: governing law]'));
  const filled = { operatorName: 'Example Operator', contactEmail: 'help@example.test', policyEmail: 'policy@example.test', governingLaw: 'Example State, USA', effectiveDate: '2026-12-11', hostingLocation: 'Example' };
  const done = renderAll(withData({ legal: filled }));
  assert.equal(legalPlaceholders(withData({ legal: filled })).length, 0);
  for (const page of ['terms/index.html', 'privacy/index.html']) {
    const h = done.get(page)!;
    assert.ok(!h.includes('sf-todo') && h.includes('mailto:policy@example.test') && h.includes('Example Operator'), `${page}: fields not applied`);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'hosted-'));
  writeFileSync(join(tmp, 'h.json'), JSON.stringify({ ...data, legal: { ...filled, contactEmail: 'not an email' } }));
  assert.throws(() => loadData(join(tmp, 'h.json')), /contactEmail/);
});

test('network allowances: the pricing page shows exactly what the control plane enforces, never promises a network is live, and the legal text covers our developer apps', () => {
  const html = renderAll().get('pricing/index.html')!;
  assert.ok(html.includes('class="sf-allowance"'));
  const rows = [...html.matchAll(/<tr><th scope="row">([^<]+)<\/th>((?:<td>[^<]+<\/td>)+)<\/tr>/g)];
  const byName = Object.fromEntries(rows.map((m) => [m[1], [...m[2].matchAll(/<td>([^<]+)<\/td>/g)].map((x) => Number(x[1].replace(/\D/g, '')))]));
  const names: Record<string, string> = { trial: 'Trial', starter: 'Starter', 'pooled-social': 'Pooled social' };
  for (const e of DEFAULT_PLANS) {
    const q = e.quota;
    assert.deepEqual(byName[names[e.key]], [q['pooledPosts:x'], q['pooledPosts:youtube'], q['pooledPosts:meta'], q['pooledPosts:instagram'], q['pooledPosts:threads']], `${e.key}: the site's allowances differ from the enforced ones`);
  }
  assert.ok(html.includes(`uses ${X_LINK_UNITS}.`), 'the link-post unit count must come from usage.ts');
  assert.ok(/per plan, per month/.test(en['pricing.allow.note']) && /may change/.test(en['pricing.allow.note']));
  const text = Object.values(en).join('\n').toLowerCase();
  for (const bad of ['shared posting is still being built', 'pooled posts', 'are live', 'now live', 'fully approved']) assert.ok(!text.includes(bad), `copy must not say: ${bad}`);
  assert.ok(en['pricing.networks.note'].includes('only after that network has approved our app'));
  const priv = readFileSync(join(ROOT, 'site/src/legal/privacy.en.json'), 'utf8');
  for (const need of ['sealed in your workspace under your key', 'sign-in code and the token', 'straight to the network', 'switch a network off', 'not end-to-end encryption while your workspace is unlocked', 'long, random address', 'about three days'])
    assert.ok(priv.includes(need), `privacy must say: ${need}`);
  assert.ok(readFileSync(join(ROOT, 'site/src/legal/terms.en.json'), 'utf8').includes('switch a network off'));
  for (const l of LOCALES) for (const t of [loadStrings(l)['faq.ownapps.a'], loadStrings(l)['pricing.allow.note']]) assert.ok(!/\b(70|100|200|300)\b/.test(t), `${l}: hand-typed allowance numbers in text`);
});
