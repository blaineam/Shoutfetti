// The public marketing site at the service's own address, and the /join and /signin pages that every call to action leads to.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { harness } from './managed-cp-harness.ts';

function site(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sf-site-'));
  const put = (name: string, body: string) => { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), body); };
  put('index.html', '<h1>Front door</h1>');
  put('features/index.html', '<h1>Features</h1>');
  put('de/pricing/index.html', '<h1>Preise</h1>');
  put('assets/site.css', 'body{color:#000}');
  put('robots.txt', 'User-agent: *');
  put('404.html', '<h1>Not here</h1>');
  put('terms/index.html', '<h1>Terms</h1>');
  put('privacy/index.html', '<h1>Privacy</h1>');
  put('api/secret.html', 'must never be served');
  put('join/index.html', 'must never shadow the sign-up page');
  put('.hidden/x.css', 'hidden');
  put('notes.php', 'not an allowed type');
  return dir;
}

test('visitors get the marketing site; a signed-in customer\'s address stays theirs', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SITE_DIR: site() });
  const home = await h.req('/', { headers: { accept: 'text/html' } });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Front door/);
  assert.match(home.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  assert.equal(home.headers.get('cache-control'), 'no-cache');
  const redirect = await h.req('/features', { headers: { accept: 'text/html' } });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('location'), '/features/');
  assert.match(await (await h.req('/features/')).text(), /Features/);
  assert.match(await (await h.req('/de/pricing/')).text(), /Preise/);
  const css = await h.req('/assets/site.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  assert.equal((await h.req('/robots.txt')).status, 200);
  // A signed-in customer's "/" is their workspace, not the site.
  const jar = await h.signUp('ana@example.com');
  const mine = await h.req('/', { jar, headers: { accept: 'text/html' } });
  assert.doesNotMatch(await mine.text(), /Front door/);
  assert.equal((await h.req('/features/', { jar })).status, 200);
});

test('only listed files of allowed types are served, nothing reserved is shadowed, and unknown pages get the site\'s own 404', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SITE_DIR: site() });
  for (const path of ['/api/secret.html', '/notes.php', '/.hidden/x.css', '/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fpackage.json', '/features/../../package.json']) {
    const r = await h.req(path, { headers: { accept: 'text/html' } });
    assert.notEqual(r.status, 200, path);
    assert.doesNotMatch(await r.text(), /must never be served|not an allowed type|hidden|root:/, path);
  }
  const missing = await h.req('/nope/', { headers: { accept: 'text/html' } });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Not here/);
  const join = await (await h.req('/join', { headers: { accept: 'text/html' } })).text();
  assert.doesNotMatch(join, /must never shadow/);
  assert.match(join, /data-post="\/cp\/api\/login"/);
  assert.match(join, /name="acceptTerms"/);
  assert.match(join, /<a href="\/terms\/" target="_blank" rel="noopener">/);
  assert.match(join, /<a href="\/privacy\/" target="_blank" rel="noopener">/);
  assert.equal((await h.req('/', { method: 'POST', body: {} })).status, 401);
});

test('without a built site there is no terms checkbox that links nowhere; sign-in still works', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SITE_DIR: '' });
  const home = await (await h.req('/', { headers: { accept: 'text/html' } })).text();
  assert.doesNotMatch(home, /name="acceptTerms"/);
  assert.match(home, /Sign-up opens soon/);
  assert.match(home, /href="\/signin"/);
  const german = await (await h.req('/join', { headers: { accept: 'text/html', 'accept-language': 'de' } })).text();
  assert.doesNotMatch(german, /name="acceptTerms"/);
});

test('the terms checkbox links to the real pages in every language, in that language\'s word order', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SITE_DIR: site() });
  for (const lang of ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans']) {
    const page = await (await h.req('/join', { headers: { accept: 'text/html', 'accept-language': lang } })).text();
    assert.match(page, /<a href="\/terms\/" target="_blank" rel="noopener">[^<]+<\/a>/, lang);
    assert.match(page, /<a href="\/privacy\/" target="_blank" rel="noopener">[^<]+<\/a>/, lang);
    assert.doesNotMatch(page, /\{terms\}|\{privacy\}/, lang);
  }
});

test('/signin sends a link to an existing account without asking for the terms again, and never creates an account', async (t) => {
  const h = await harness(t, { SHOUTFETTI_CP_SITE_DIR: '' });
  const page = await (await h.req('/signin', { headers: { accept: 'text/html' } })).text();
  assert.match(page, /name="signin"/);
  assert.doesNotMatch(page, /acceptTerms/);
  await h.signUp('ana@example.com');
  const before = h.mail.sent.length;
  const ok = await h.req('/cp/api/login', { method: 'POST', body: { email: 'ana@example.com', signin: 'yes' } });
  assert.equal(ok.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.mail.sent.length, before + 1);
  // A new address gets the same answer and no mail: it has to join first.
  const stranger = await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com', signin: 'yes' } });
  assert.equal(stranger.status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.mail.sent.length, before + 1);
  // Joining still needs the terms.
  assert.equal((await h.req('/cp/api/login', { method: 'POST', body: { email: 'new@example.com' } })).status, 400);
});
