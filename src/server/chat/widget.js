/* Shoutfetti live chat. One file, no dependencies, and it talks only to the address it was loaded from.
 * <script src="https://your-address/chat/widget.js" data-key="pk_..." async></script>
 * Options: data-lang, data-theme (auto|light|dark), data-position (right|left), data-color (#rrggbb), data-open (open at once).
 * https://github.com/blaineam/Shoutfetti/blob/main/docs/CHAT-API.md */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__shoutfettiChat) return;
  var key = script.getAttribute('data-key') || '';
  var base;
  try { base = new URL(script.src).origin; } catch (e) { return; }
  if (!key) return;
  window.__shoutfettiChat = true;

  var WORDS = /*WORDS*/null;
  var LANGS = ['en', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans'];
  function pick(list) {
    for (var i = 0; i < list.length; i++) {
      var tag = String(list[i] || '').toLowerCase();
      if (!tag) continue;
      if (tag.indexOf('zh') === 0) return 'zh-Hans';
      if (tag.indexOf('pt') === 0) return 'pt-BR';
      var b = tag.split('-')[0];
      if (LANGS.indexOf(b) >= 0) return b;
    }
    return 'en';
  }
  var lang = pick([script.getAttribute('data-lang'), document.documentElement.lang].concat(navigator.languages || [navigator.language]));
  var words = WORDS[lang] || WORDS.en;
  function say(k, business) { return String(words[k] || WORDS.en[k] || k).replace('{business}', business || ''); }

  var storeKey = 'shoutfetti-chat-' + key;
  function load() { try { return JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch (e) { return null; } }
  function save(v) { try { if (v) localStorage.setItem(storeKey, JSON.stringify(v)); else localStorage.removeItem(storeKey); } catch (e) { /* private mode */ } }

  function api(path, options) {
    options = options || {};
    return fetch(base + '/chat/api/' + path, {
      method: options.body ? 'POST' : 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: options.body ? { 'content-type': 'application/json' } : {}, body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error(data.error || ''); e.status = r.status; throw e; }
        return data;
      });
    });
  }

  var config = null;
  var state = load(); // { id, secret, last }
  var open = false;
  var rendered = false;
  var polling = null;
  var messages = [];
  var unseen = 0;

  var host = document.createElement('div');
  host.setAttribute('data-shoutfetti-chat', '');
  var root = host.attachShadow({ mode: 'open' });
  var color = /^#[0-9a-f]{6}$/i.test(script.getAttribute('data-color') || '') ? script.getAttribute('data-color') : '#6d28d9';
  function onColor(hex) {
    var n = parseInt(hex.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.4 ? '#14101d' : '#ffffff';
  }
  var theme = script.getAttribute('data-theme');
  var left = script.getAttribute('data-position') === 'left';
  var css = ':host{all:initial;--bg:#fff;--fg:#1d1530;--muted:#5d556f;--line:#cfc6e4;--soft:#f0eafd;--field:#fff;--accent:' + color + ';--on:' + onColor(color) + ';--danger:#b42318}' +
    ':host([data-theme=dark]){--bg:#1e1829;--fg:#f1edfa;--muted:#b5adc9;--line:#5a4f75;--soft:#2a2140;--field:#14101d;--danger:#ff9b8f}' +
    '@media (prefers-color-scheme:dark){:host(:not([data-theme=light])){--bg:#1e1829;--fg:#f1edfa;--muted:#b5adc9;--line:#5a4f75;--soft:#2a2140;--field:#14101d;--danger:#ff9b8f}}' +
    '*{box-sizing:border-box}.w{position:fixed;bottom:16px;' + (left ? 'left' : 'right') + ':16px;z-index:2147483000;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--fg)}' +
    'button,input,textarea{font:inherit;color:inherit}' +
    '.launch{width:56px;height:56px;border-radius:50%;border:0;background:var(--accent);color:var(--on);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.28);position:relative}' +
    '.launch svg{width:26px;height:26px}.badge{position:absolute;top:-4px;' + (left ? 'right' : 'left') + ':-4px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:var(--danger);color:#fff;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center}' +
    ':focus-visible{outline:3px solid var(--fg);outline-offset:2px}' +
    '.panel{position:absolute;bottom:68px;' + (left ? 'left' : 'right') + ':0;width:360px;max-width:calc(100vw - 32px);height:520px;max-height:calc(100vh - 100px);background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.3);display:flex;flex-direction:column;overflow:hidden}' +
    '.panel[hidden]{display:none}.head{background:var(--accent);color:var(--on);padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}.head h2{margin:0;font-size:1rem;font-weight:700}' +
    '.x{width:44px;height:44px;margin:-8px -10px -8px 0;border:0;background:transparent;color:inherit;cursor:pointer;font-size:24px;line-height:1;border-radius:8px}' +
    '.log{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:8px}.intro{background:var(--soft);border-radius:10px;padding:10px 12px;margin:0}' +
    '.m{max-width:85%;padding:8px 12px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere}.m.me{align-self:flex-end;background:var(--accent);color:var(--on);border-bottom-right-radius:4px}.m.them{align-self:flex-start;background:var(--soft);border-bottom-left-radius:4px}' +
    '.note{color:var(--muted);font-size:.9rem;margin:0}.err{color:var(--danger);font-size:.9rem;margin:0}' +
    'form{display:flex;flex-direction:column;gap:8px;padding:10px 14px 14px;border-top:1px solid var(--line)}.fill{flex:1;overflow-y:auto;border-top:0}' +
    'label{display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:.9rem}input[type=text],input[type=email],textarea{width:100%;padding:10px;border:1px solid var(--line);border-radius:9px;background:var(--field);font-size:16px}textarea{resize:vertical;min-height:44px}' +
    '.check{flex-direction:row;align-items:flex-start;gap:10px;font-weight:400}.check input{width:22px;height:22px;margin:1px 0 0;flex:none}' +
    '.row{display:flex;gap:8px;align-items:flex-end}.row textarea{flex:1;min-height:44px;max-height:120px}' +
    '.send{min-height:44px;padding:0 16px;border:0;border-radius:9px;background:var(--accent);color:var(--on);font-weight:700;cursor:pointer}.send:disabled{opacity:.55;cursor:default}' +
    '.hp,.sr{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}' +
    '@media (max-width:480px),(max-height:480px){.panel{position:fixed;inset:0;width:auto;max-width:none;height:100vh;height:100dvh;max-height:none;border-radius:0;border:0;padding-top:env(safe-area-inset-top)}.panel form{padding-bottom:max(14px,env(safe-area-inset-bottom))}.head{padding-left:max(14px,env(safe-area-inset-left));padding-right:max(14px,env(safe-area-inset-right))}}' +
    '@media (max-width:480px){.w{bottom:max(12px,env(safe-area-inset-bottom));' + (left ? 'left' : 'right') + ':max(12px,env(safe-area-inset-' + (left ? 'left' : 'right') + '))}}' +
    '@media (forced-colors:active){.launch,.send,.x,.m,.panel,input,textarea{border:1px solid CanvasText}.badge{border:1px solid CanvasText}}' +
    '@media (prefers-reduced-motion:no-preference){.m{animation:in .15s ease-out}@keyframes in{from{opacity:0;transform:translateY(4px)}}}';
  var styleEl = document.createElement('style');
  styleEl.textContent = css;
  root.appendChild(styleEl);
  if (theme === 'light' || theme === 'dark') host.setAttribute('data-theme', theme);

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) { if (k === 'text') n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); }
    (children || []).forEach(function (c) { n.appendChild(c); });
    return n;
  }
  var wrap = el('div', { class: 'w' });
  var launcher = el('button', { type: 'button', class: 'launch', 'aria-expanded': 'false', 'aria-controls': 'sf-panel' });
  launcher.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  var badge = el('span', { class: 'badge', 'aria-hidden': 'true' });
  badge.hidden = true;
  launcher.appendChild(badge);
  var panel = el('div', { class: 'panel', id: 'sf-panel', role: 'dialog', 'aria-labelledby': 'sf-title', hidden: '' });
  panel.hidden = true;
  var title = el('h2', { id: 'sf-title' });
  var closeBtn = el('button', { type: 'button', class: 'x' });
  closeBtn.textContent = '×';
  var log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  var bottom = el('div');
  panel.appendChild(el('div', { class: 'head' }, [title, closeBtn]));
  panel.appendChild(log);
  panel.appendChild(bottom);
  var announce = el('div', { class: 'sr', role: 'status', 'aria-live': 'polite' });
  wrap.appendChild(announce);
  wrap.appendChild(panel);
  wrap.appendChild(launcher);
  root.appendChild(wrap);

  function business() { return (config && config.business) || ''; }
  function labels() {
    var b = business();
    title.textContent = say('title', b);
    launcher.setAttribute('aria-label', say('open', b));
    closeBtn.setAttribute('aria-label', say('close', b));
    panel.setAttribute('aria-label', say('title', b));
  }
  function scroll() { log.scrollTop = log.scrollHeight; }
  function bubble(m) {
    messages.push(m);
    if (!rendered) return;
    var mine = m.sender === 'visitor';
    var n = el('div', { class: 'm ' + (mine ? 'me' : 'them') }, [el('span', { class: 'sr', text: (mine ? say('youSaid') : business() ? say('theySaid', business()) : say('reply')) + ': ' }), document.createTextNode(m.body)]);
    log.appendChild(n);
    scroll();
  }
  function setBadge() {
    badge.hidden = !unseen || open;
    badge.textContent = String(unseen);
    launcher.setAttribute('aria-label', say('open', business()) + (unseen && !open ? ' (' + unseen + ')' : ''));
  }

  function field(name, type, label, extra) {
    var input = el('input', Object.assign({ type: type, name: name, maxlength: type === 'email' ? '200' : '80', autocomplete: name === 'email' ? 'email' : 'name' }, extra || {}));
    return { input: input, label: el('label', { text: label }, [input]) };
  }

  function showStart() {
    var away = !config.online;
    log.textContent = '';
    messages = [];
    log.appendChild(el('p', { class: 'intro', text: !away && config && config.greeting ? config.greeting : say(away ? 'introAway' : 'intro', business()) }));
    bottom.textContent = '';
    var name = field('name', 'text', say('name'));
    var email = field('email', 'email', say(away ? 'emailRequired' : 'email'), away ? { required: '' } : {});
    var text = el('textarea', { name: 'message', rows: '4', maxlength: '2000', required: '' });
    var ta = el('label', { text: say('message') }, [text]);
    var consent = el('input', { type: 'checkbox', name: 'news' });
    var consentLabel = el('label', { class: 'check' }, [consent, el('span', { text: say('news', business()) })]);
    consentLabel.hidden = true;
    email.input.addEventListener('input', function () { consentLabel.hidden = !email.input.value.trim(); });
    var hp = el('div', { class: 'hp', 'aria-hidden': 'true' }, [el('label', { text: say('hp') }, [el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' })])]);
    var error = el('p', { class: 'err', role: 'alert' });
    var send = el('button', { class: 'send', type: 'submit', text: say('send') });
    var form = el('form', { class: 'fill' }, [name.label, email.label, ta, consentLabel, hp, error, send]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      error.textContent = '';
      send.disabled = true;
      var data = new FormData(form);
      api('start', { body: {
        key: key, name: name.input.value, email: email.input.value, message: text.value, news: consent.checked && !consentLabel.hidden,
        website: String(data.get('website') || ''), page: location.origin + location.pathname, lang: lang, offline: away,
      } }).then(function (r) {
        if (r.id && r.secret) {
          state = { id: r.id, secret: r.secret, last: 0, kind: r.kind };
          save(state);
          showThread(text.value, r.kind === 'message');
        } else {
          // Handed to the Cloudflare Worker while the computer is off: there is nothing to follow.
          log.textContent = '';
          log.appendChild(el('p', { class: 'intro', text: say('thanksAway', business()) }));
          bottom.textContent = '';
        }
      }).catch(function (err) {
        error.textContent = err.message || say('failed');
        send.disabled = false;
      });
    });
    bottom.appendChild(form);
  }

  function showThread(first, leftMessage) {
    log.textContent = '';
    messages = [];
    if (first) bubble({ sender: 'visitor', body: first });
    if (leftMessage) log.appendChild(el('p', { class: 'note', text: say('thanksAway', business()) }));
    drawComposer();
    var again = bottom.querySelector('textarea');
    if (again) again.focus();
    poll();
  }
  function drawComposer(notice) {
    bottom.textContent = '';
    var text = el('textarea', { rows: '1', maxlength: '2000', 'aria-label': say('message'), required: '' });
    var send = el('button', { class: 'send', type: 'submit', text: say('send') });
    var error = el('p', { class: 'err', role: 'alert', text: notice || '' });
    var form = el('form', {}, [error, el('div', { class: 'row' }, [text, send])]);
    text.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = text.value.trim();
      if (!body) return;
      send.disabled = true;
      error.textContent = '';
      api('send', { body: { key: key, id: state.id, secret: state.secret, message: body } }).then(function (m) {
        text.value = '';
        state.last = Math.max(state.last || 0, m.id);
        save(state);
        bubble({ sender: 'visitor', body: body, id: m.id });
        send.disabled = false;
        text.focus();
      }).catch(function (err) {
        send.disabled = false;
        if (err.status === 404 || err.status === 409) { stop(); state = null; save(null); showStart(); log.insertBefore(el('p', { class: 'note', text: say('ended') }), log.firstChild); return; }
        error.textContent = err.message || say('failed');
      });
    });
    bottom.appendChild(form);
  }

  function stop() { if (polling) { polling.abort(); polling = null; } }
  function poll() {
    if (!state || polling) return;
    var control = new AbortController();
    polling = control;
    api('poll?key=' + encodeURIComponent(key) + '&id=' + state.id + '&secret=' + encodeURIComponent(state.secret) + '&after=' + (state.last || 0) + '&wait=20', { signal: control.signal })
      .then(function (r) {
        polling = null;
        var fresh = (r.messages || []).filter(function (m) { return m.id > (state.last || 0); });
        fresh.forEach(function (m) {
          state.last = Math.max(state.last || 0, m.id);
          if (m.sender === 'visitor' && messages.some(function (x) { return x.id === m.id; })) return;
          if (m.sender === 'visitor' && messages.length && !messages[messages.length - 1].id && messages[messages.length - 1].body === m.body) { messages[messages.length - 1].id = m.id; return; }
          bubble(m);
          if (m.sender === 'owner' && !open) { unseen++; announce.textContent = ''; announce.textContent = (business() ? say('newMessage', business()) : say('newMessageNoName')); }
        });
        if (fresh.length) save(state);
        setBadge();
        setTimeout(poll, fresh.length ? 100 : 500);
      }).catch(function (err) {
        polling = null;
        if (control.signal.aborted) return;
        if (err.status === 404) { state = null; save(null); return; }
        setTimeout(poll, 8000);
      });
  }

  function openPanel(on) {
    open = on;
    panel.hidden = !on;
    launcher.setAttribute('aria-expanded', String(on));
    if (on) {
      unseen = 0;
      setBadge();
      if (!rendered) { rendered = true; if (state) replay(); else showStart(); }
      var first = bottom.querySelector('input:not([type=checkbox]),textarea');
      if (first) first.focus();
      scroll();
    } else {
      launcher.focus();
    }
  }
  function replay() {
    // A conversation from an earlier visit: fetch everything said so far.
    log.textContent = '';
    messages = [];
    state.last = 0;
    drawComposer();
    stop();
    poll();
  }
  launcher.addEventListener('click', function () { openPanel(!open); });
  closeBtn.addEventListener('click', function () { openPanel(false); });
  panel.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.stopPropagation(); openPanel(false); return; }
    if (e.key !== 'Tab') return;
    var items = panel.querySelectorAll('button:not([disabled]),input:not([tabindex="-1"]):not([disabled]),textarea:not([disabled])');
    var visible = Array.prototype.filter.call(items, function (n) { return !n.closest('[hidden]'); });
    if (!visible.length) return;
    var a = visible[0], z = visible[visible.length - 1], active = root.activeElement;
    if (e.shiftKey && active === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && active === z) { e.preventDefault(); a.focus(); }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });

  api('config?key=' + encodeURIComponent(key) + '&lang=' + encodeURIComponent(lang)).then(function (c) {
    if (!c || !c.enabled) return;
    config = c;
    // The owner's own choices, unless the page's tag already says: a color for the button, and a first line.
    if (!script.getAttribute('data-color') && /^#[0-9a-f]{6}$/i.test(c.color || '')) {
      host.style.setProperty('--accent', c.color);
      host.style.setProperty('--on', onColor(c.color));
    }
    labels();
    var mount = function () { document.body.appendChild(host); };
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    if (state) { stop(); poll(); }
    if (script.hasAttribute('data-open')) openPanel(true);
  }).catch(function () { /* the chat is not reachable: show nothing rather than something broken */ });
})();
