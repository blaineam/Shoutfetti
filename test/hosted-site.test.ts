// The hosted-edition marketing pages: nine languages with no missing key, honest placeholders, and a few guards on what may be claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCALES, loadData, loadStrings, renderAll, type HostedData } from '../scripts/build-hosted-site.ts';

const ROOT = join(import.meta.dirname, '..');
const en = loadStrings('en');
const data = loadData();
const withData = (over: Partial<HostedData>): HostedData => ({ ...data, ...over });

test('every language has exactly the English keys, filled in, with the same placeholders', () => {
  const keys = Object.keys(en);
  for (const l of LOCALES) {
    const t = loadStrings(l);
    assert.deepEqual(keys.filter((k) => !(k in t)), [], `${l}: missing keys`);
    assert.deepEqual(Object.keys(t).filter((k) => !(k in en)), [], `${l}: keys English does not have`);
    for (const k of keys) {
      assert.ok(typeof t[k] === 'string' && t[k].trim() !== '', `${l}.${k} is empty`);
      for (const tok of ['{year}', '{gb}']) assert.equal(t[k].includes(tok), en[k].includes(tok), `${l}.${k}: ${tok} differs from English`);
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
  assert.doesNotThrow(() => renderAll(withData({ signupUrl: 'https://signup.example.test/start', pricesConfirmed: true, plans: [{ ...data.plans[0], priceCents: 900 }] }), strict));
});

test('the optional-support note is on the pricing page and the closing of the landing page, in every language', () => {
  const pages = renderAll();
  for (const l of LOCALES) {
    const note = loadStrings(l)['note.support'].replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const dir = `hosted/${l === 'en' ? '' : l + '/'}`;
    for (const p of ['', 'pricing/']) assert.ok(pages.get(`${dir}${p}index.html`)!.includes(note), `${l} ${p || 'home'}: support note missing`);
    assert.ok(pages.get(`${dir}pricing/index.html`)!.includes(loadStrings(l)['note.leave']), `${l}: leave-with-your-data line missing`);
  }
});

test('the support note matches the Apple app wording when that folder is present', (t) => {
  const rel = 'Shoutfetti-Apple/ShoutfettiKit/Sources/ShoutfettiKit/SupportNote.swift';
  const f = [join(ROOT, '..', rel), join(process.env.HOME ?? '', 'Documents/mine/Personal/Apps', rel)].find(existsSync) ?? '';
  if (!f) return t.skip('Shoutfetti-Apple is not next to this repository');
  const swift = readFileSync(f, 'utf8');
  for (const l of LOCALES) assert.ok(swift.includes(loadStrings(l)['note.support']), `${l}: differs from SupportNote.swift`);
});

test('with no confirmed price the pricing page says so and shows no amount; with prices it shows the amount', () => {
  const pages = renderAll();
  for (const l of LOCALES) {
    const html = pages.get(`hosted/${l === 'en' ? '' : l + '/'}pricing/index.html`)!;
    assert.ok(html.includes(loadStrings(l)['pricing.tbc']), `${l}: placeholder missing`);
    assert.ok(!/[$€£¥]\s?\d|\d\s?[$€£¥]|US\$|\bUSD\b/.test(html), `${l}: an amount appeared with no confirmed price`);
  }
  const priced = renderAll(withData({ pricesConfirmed: true, plans: [{ ...data.plans[0], priceCents: 900 }] }));
  const h = priced.get('hosted/pricing/index.html')!;
  assert.ok(h.includes('$9.00') && !h.includes(en['pricing.tbc']) && !h.includes(en['pricing.tbc.note']));
  const tmp = mkdtempSync(join(tmpdir(), 'hosted-'));
  writeFileSync(join(tmp, 'h.json'), JSON.stringify({ ...data, pricesConfirmed: true }));
  assert.throws(() => loadData(join(tmp, 'h.json')), /priceCents/);
  writeFileSync(join(tmp, 'h.json'), JSON.stringify({ ...data, signupUrl: 'http://insecure.example.test' }));
  assert.throws(() => loadData(join(tmp, 'h.json')), /https/);
});

test('the sign-up button is a real link only when an address is set, in every language', () => {
  const closed = renderAll();
  const open = renderAll(withData({ signupUrl: 'https://signup.example.test/start' }));
  for (const [path, html] of closed) assert.ok(!html.includes('signup.example.test') && html.includes('is-closed'), `${path}: should be closed`);
  for (const [path, html] of open) {
    if (path.endsWith('features/index.html') && !html.includes('btn-buy')) continue;
    assert.ok(html.includes('href="https://signup.example.test/start"') && !html.includes('is-closed'), `${path}: should link to sign-up`);
  }
});

test('the pages are semantic: one h1, a language, a main landmark, no scripts that run inline', () => {
  for (const [path, html] of renderAll()) {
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
  const css = readFileSync(join(ROOT, 'docs/site/assets/hosted.css'), 'utf8').toLowerCase();
  assert.ok(!/(yellow|gold|amber|#f[a-f0-9]{2}[0-9a-f]00|#ffc|#fc0|#ffd)/.test(css));
});

test('the built pages on disk are current (run: npm run site:hosted)', () => {
  for (const [p, html] of renderAll()) {
    const f = join(ROOT, 'docs/site', p);
    assert.ok(existsSync(f), `${p} was not built`);
    assert.equal(readFileSync(f, 'utf8'), html, `${p} is stale`);
  }
});
