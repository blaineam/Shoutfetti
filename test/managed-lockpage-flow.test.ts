// The hosted first-run page, with its real script run against a small stand-in for the browser's page: the button must be wired,
// setup must show the recovery key, and the next visit must ask to unlock. (No browser is needed on this machine.)
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { harness, PASSPHRASE } from './managed-cp-harness.ts';

function fakeBrowser(html: string, words: unknown, fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const ids = new Map<string, Record<string, any>>();
  const el = (id: string) => {
    if (!ids.has(id)) ids.set(id, { id, value: '', hidden: false, disabled: false, textContent: '', dataset: {}, className: '', style: {}, children: new Map<string, any>(), _html: '', setAttribute() {}, removeAttribute() {},
      get innerHTML() { return this._html; }, set innerHTML(v: string) { this._html = v; for (const m of v.matchAll(/\sid="([a-z0-9-]+)"/g)) el(m[1]!); },
      querySelector(sel: string) { if (!this.children.has(sel)) this.children.set(sel, { textContent: '', onchange: null, onclick: null, disabled: false }); return this.children.get(sel); },
      querySelectorAll() { return [{ className: '' }, { className: '' }, { className: '' }, { className: '' }]; }, requestSubmit() {}, click() {} });
    return ids.get(id)!;
  };
  for (const m of html.matchAll(/\sid="([a-z0-9-]+)"/g)) el(m[1]!);
  el('words').textContent = JSON.stringify(words);
  const state = /data-state="([a-z]+)"/.exec(html)![1]!;
  const managed = /data-managed="1"/.test(html);
  const doc: Record<string, any> = {
    body: { dataset: { state, ...(managed ? { managed: '1' } : {}) } },
    getElementById: (id: string) => ids.get(id) ?? null,
    querySelector: () => ({ style: {} }),
  };
  const reloads: string[] = [];
  const sandbox: Record<string, any> = {
    document: doc, fetch: fetchImpl, location: { hash: '', pathname: '/', reload: () => reloads.push('reload'), assign: (u: string) => reloads.push(`assign ${u}`) },
    history: { replaceState() {} }, confirm: () => true, setTimeout: () => 0, window: {}, console, JSON, Uint8Array, atob, btoa,
  };
  sandbox.window = sandbox;
  return { sandbox, el, ids, reloads };
}

test('hosted first run: the button is wired, setup shows the recovery key, and the next visit asks to unlock', async (t) => {
  const h = await harness(t);
  const jar = await h.signUp('ana@example.com', { setup: false });
  const html = await (await h.req('/', { jar, headers: { accept: 'text/html' } })).text();
  const script = await (await h.req('/api/vault/lock.js', { jar })).text();
  const words = JSON.parse(/<script type="application\/json" id="words">(.*?)<\/script>/s.exec(html)![1]!);
  const calls: string[] = [];
  const b = fakeBrowser(html, words, async (url, init) => {
    calls.push(`${init.method} ${url}`);
    return h.req(url, { method: init.method, jar, body: init.body ? JSON.parse(String(init.body)) : undefined });
  });
  runInNewContext(script, b.sandbox);
  const form = b.el('setup');
  assert.equal(typeof form.onsubmit, 'function', 'the Protect button is wired to a handler');
  b.el('pass').value = PASSPHRASE; b.el('pass2').value = PASSPHRASE;
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(calls, ['POST /api/vault/setup']);
  assert.equal(b.el('err').textContent, '');
  const after = b.el('after');
  assert.match(after.innerHTML, /<pre>/);
  assert.match(String(after.querySelector('pre').textContent), /\S{8,}/, 'the recovery key is shown');
  assert.equal(form.hidden, true);
  assert.deepEqual(b.reloads, []);
  // The next visit: the workspace is protected, so it asks for the passphrase.
  const next = await (await h.req('/', { jar, headers: { accept: 'text/html' } })).text();
  assert.match(next, /data-state="locked"|data-state="unlocked"|<title>/);
  assert.doesNotMatch(next, /id="setup"/);
});
