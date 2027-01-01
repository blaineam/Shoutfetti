// The one script the control plane's pages use. It builds text with textContent only (never innerHTML), so a customer's name
// or email in a table cannot run as code.
import { createHash } from 'node:crypto';

export const PAGE_JS = `
const say = (box, text, kind) => { if (box) { box.textContent = text; box.className = 'msg' + (kind ? ' ' + kind : ''); } };
const offline = () => document.body.dataset.offline;
const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw new Error(offline()); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const busy = (btn, on) => { if (!btn) return; btn.disabled = on; if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy'); };
for (const form of document.querySelectorAll('form[data-post]')) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = form.querySelector('.msg');
    const body = {};
    for (const el of form.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    const go = form.querySelector('button[type=submit]');
    const label = go && go.textContent;
    busy(go, true); if (go) go.textContent = document.body.dataset.working;
    say(box, '');
    try {
      const j = await post(form.dataset.post, body);
      if (form.dataset.leave !== undefined && j.url) return location.assign(j.url);
      if (form.dataset.token !== undefined && j.token) say(box, j.token, 'ok');
      else say(box, form.dataset.ok || '', form.dataset.ok ? 'ok' : '');
      if (form.dataset.hideOnOk !== undefined) for (const el of form.querySelectorAll('label, button')) el.hidden = true;
      const sent = form.dataset.sent && form.parentElement.querySelector('.sent');
      if (sent) {
        sent.querySelector('[data-sent-text]').textContent = form.dataset.sent.replace('{email}', body.email);
        form.hidden = true; sent.hidden = false; sent.querySelector('[data-again]').focus();
        sent.querySelector('[data-again]').onclick = () => { sent.hidden = true; form.hidden = false; busy(go, false); if (go) go.textContent = label; say(box, ''); const f = form.querySelector('input[type=email]'); if (f) { f.value = ''; f.focus(); } };
      }
      if (form.dataset.then) location.assign(form.dataset.then);
      else if (go && form.dataset.hideOnOk === undefined && !sent) { busy(go, false); go.textContent = label; }
    } catch (err) { say(box, err.message, 'err'); busy(go, false); if (go) go.textContent = label; }
  });
}
const enter = document.querySelector('[data-enter]');
if (enter) {
  const token = location.hash.slice(1);
  const show = (name) => { for (const el of enter.querySelectorAll('[data-checking], [data-ready], [data-invalid], [data-pending]')) el.hidden = !el.hasAttribute('data-' + name); };
  const box = enter.querySelector('.msg');
  const go = enter.querySelector('[data-go]');
  const fail = (text) => { enter.querySelector('[data-invalid-text]').textContent = text || enter.dataset.tInvalid; show('invalid'); };
  (async () => {
    if (!token) return fail();
    try {
      const r = await fetch(enter.dataset.peek, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => { throw new Error(offline()); });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return fail(j.error);
      enter.querySelector('[data-who]').textContent = j.email;
      enter.querySelector('[data-what]').textContent = (j.firstTime ? enter.dataset.tCreate : enter.dataset.tSignin).replace('{email}', j.email);
      enter.querySelector('[data-expires]').textContent = enter.dataset.tExpires.replace('{minutes}', j.minutes);
      if (j.firstTime) { const st = document.querySelector('[data-steps]'); if (st) st.hidden = false; }
      show('ready'); go.focus();
    } catch (err) { say(box, err.message, 'err'); show('checking'); }
  })();
  go.addEventListener('click', async () => {
    busy(go, true); const label = go.textContent; go.textContent = document.body.dataset.working;
    try {
      const done = await post(enter.dataset.enter, { token });
      history.replaceState(null, '', location.pathname);
      if (done.pending) { const st = document.querySelector('[data-steps]'); if (st) st.hidden = true; show('pending'); return; }
      const back = localStorage.getItem('sf-back');
      localStorage.removeItem('sf-back');
      location.assign(enter.dataset.purpose === 'admin' ? '/cp/admin' : back === '/cp/campaigns' ? back : '/');
    } catch (err) { say(box, err.message, 'err'); busy(go, false); go.textContent = label; }
  });
}
const line = document.querySelector('[data-line]');
if (line) (async () => {
  const show = (name) => { for (const el of line.querySelectorAll('[data-checking], [data-out], [data-in]')) el.hidden = !el.hasAttribute('data-' + name); };
  const box = line.lastElementChild;
  try {
    const r = await fetch('/cp/api/line').catch(() => { throw new Error(offline()); });
    // Signed out: the emailed link brings them back here, in this browser.
    if (r.status === 401) { localStorage.setItem('sf-back', '/cp/campaigns'); return show('out'); }
    const j = await r.json().catch(() => ({}));
    const rows = (j.accounts || []).map((a) => { const li = document.createElement('li'); li.textContent = a.name + ' (' + a.platform + ')' + (a.canPublish ? '' : ' ' + line.dataset.tAgain); return li; });
    if (!rows.length) { const li = document.createElement('li'); li.textContent = line.dataset.tNone; rows.push(li); }
    line.querySelector('[data-accounts]').replaceChildren(...rows);
    line.querySelector('[data-added]').hidden = !(j.accounts || []).some((a) => a.added);
    const problem = line.querySelector('[data-problem]');
    problem.textContent = j.problem || j.error || ''; problem.hidden = !problem.textContent;
    show('in');
  } catch (err) { show(''); say(box, err.message, 'err'); }
})();
const review = document.querySelector('[data-review]');
if (review) {
  const token = location.hash.slice(1);
  const show = (name) => { for (const el of review.querySelectorAll('[data-checking], [data-ready], [data-done], [data-invalid]')) el.hidden = !el.hasAttribute('data-' + name); };
  const box = review.querySelector('.msg');
  const fail = () => { review.querySelector('[data-invalid-text]').textContent = review.dataset.tInvalid; show('invalid'); };
  (async () => {
    if (!token) return fail();
    try {
      const j = await post('/cp/admin/api/review/peek', { token });
      review.querySelector('[data-who]').textContent = review.dataset.tWho.replace('{email}', j.email);
      show('ready');
    } catch (err) { fail(); }
  })();
  const decide = async (decision, btn) => {
    busy(btn, true);
    try {
      const j = await post('/cp/admin/api/review/decide', { token, decision });
      history.replaceState(null, '', location.pathname);
      review.querySelector('[data-done-text]').textContent = j.result === 'approved' ? review.dataset.tApproved : j.result === 'declined' ? review.dataset.tDeclined : review.dataset.tAlready;
      show('done');
    } catch (err) { say(box, err.message, 'err'); busy(btn, false); }
  };
  review.querySelector('[data-approve]').addEventListener('click', (e) => decide('approve', e.currentTarget));
  review.querySelector('[data-decline]').addEventListener('click', (e) => decide('reject', e.currentTarget));
}
const b64 = (buf) => { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, ''); };
const unb64 = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0));
for (const form of document.querySelectorAll('form[data-passkey]')) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const adding = form.dataset.passkey === 'register';
    const at = '/cp/admin/api/passkey/' + form.dataset.passkey;
    const box = form.querySelector('.msg'); const go = form.querySelector('button');
    busy(go, true); say(box, '');
    try {
      const o = await post(at + '/options', adding && form.elements.code ? { code: form.elements.code.value } : {});
      const ids = (list) => (list || []).map((x) => ({ ...x, id: unb64(x.id) }));
      const c = adding
        ? await navigator.credentials.create({ publicKey: { ...o, challenge: unb64(o.challenge), user: { ...o.user, id: unb64(o.user.id) }, excludeCredentials: ids(o.excludeCredentials) } })
        : await navigator.credentials.get({ publicKey: { ...o, challenge: unb64(o.challenge), allowCredentials: ids(o.allowCredentials) } });
      const a = c.response;
      const response = adding
        ? { clientDataJSON: b64(a.clientDataJSON), attestationObject: b64(a.attestationObject), transports: a.getTransports ? a.getTransports() : [] }
        : { clientDataJSON: b64(a.clientDataJSON), authenticatorData: b64(a.authenticatorData), signature: b64(a.signature), userHandle: a.userHandle ? b64(a.userHandle) : undefined };
      await post(at + '/verify', { response: { id: c.id, rawId: b64(c.rawId), type: c.type, clientExtensionResults: {}, response } });
      location.assign('/cp/admin');
    } catch (err) { say(box, err.message, 'err'); busy(go, false); }
  });
}
const requestsBox = document.querySelector('[data-requests]');
const loadRequests = async () => {
  if (!requestsBox) return;
  const L = JSON.parse(document.querySelector('[data-admin]').dataset.labels);
  const rows = await fetch('/cp/admin/api/requests').then((r) => r.json());
  if (!rows.length) { const p = document.createElement('p'); p.className = 'note'; p.textContent = L.NoRequests; requestsBox.replaceChildren(p); return; }
  const table = document.createElement('table'); const head = table.insertRow();
  for (const h of ['ID', L.Email, L.Status, '']) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
  for (const q of rows) {
    const tr = table.insertRow();
    for (const v of [q.id, q.email, q.approval === 'pending' ? L.Waiting : q.approval === 'rejected' ? L.Declined : L.Revoked]) { const td = tr.insertCell(); td.textContent = v; }
    const td = tr.insertCell();
    const button = (label, path, ask) => { const b = document.createElement('button'); b.className = 'plain'; b.textContent = label;
      b.addEventListener('click', async () => { let body = {}; if (ask) { const reason = (prompt(requestsBox.closest('body').querySelector('[data-admin]').dataset.decline) || '').trim(); if (!reason) return; body = { reason }; }
        try { await post('/cp/admin/api/accounts/' + q.id + path, body); location.reload(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
      td.append(b); };
    if (q.approval !== 'approved') button(L.Approve, '/approve', false);
    if (q.approval === 'pending') button(L.Decline, '/reject', true);
  }
  requestsBox.replaceChildren(table);
};
loadRequests().catch(() => undefined);
const marginBox = document.querySelector('[data-margin]');
if (marginBox) {
  // Operator-only: the margin level, and per plan how much room is left. Prices, plan keys and counts only; never a customer's content.
  fetch('/cp/admin/api/plans').then((r) => r.json()).then((d) => {
    const p = document.createElement('p');
    p.textContent = 'Margin level ' + Math.round(d.level * 100) + '% (reserve for refunds, chargebacks and tax ' + Math.round(d.reserve * 100) + '%). X: ' + d.x.note;
    const table = document.createElement('table');
    const head = table.insertRow();
    for (const h of ['Plan', 'Channel', 'Period', 'Price', 'Margin left', 'Headroom', 'Headroom at 40%', 'Min price', 'Max X units']) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    const money = (c) => '$' + (c / 100).toFixed(2);
    for (const pl of d.plans) for (const a of pl.assessments) {
      const tr = table.insertRow();
      for (const v of [pl.key + (pl.problems.length ? ' (BELOW LEVEL)' : ''), a.channel, a.period, money(a.price), Math.round(a.margin * 100) + '%', money(a.headroomCents), money(a.headroom40Cents), money(a.minPriceCents), a.maxXUnits === null ? '-' : a.maxXUnits + ' (plan has ' + pl.xQuota + ')']) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
    }
    const used = document.createElement('p');
    used.textContent = 'Whole service so far: ' + d.shared.totals.filter((t) => t.dayCap !== null || t.monthCap !== null || t.day || t.month).map((t) => t.network + ' today ' + t.day + (t.dayCap !== null ? '/' + t.dayCap : '') + ', month ' + t.month + (t.monthCap !== null ? '/' + t.monthCap : '')).join('; ') + (d.shared.alerts.length ? '. LIMITS REACHED: ' + d.shared.alerts.map((a) => a.network + ' ' + a.period).join(', ') : '');
    marginBox.replaceChildren(p, table, used);
  }).catch(() => undefined);
}
const admin = document.querySelector('[data-admin]');
if (admin) {
  const cell = (tr, text) => { const td = document.createElement('td'); td.textContent = text; tr.append(td); return td; };
  const load = async () => {
    const [rows, log] = await Promise.all([fetch('/cp/admin/api/overview').then((r) => r.json()), fetch('/cp/admin/api/audit').then((r) => r.json())]);
    const table = document.createElement('table');
    const head = table.insertRow();
    const L = JSON.parse(admin.dataset.labels);
    for (const h of ['ID', L.Email, L.Status, L.Plan, L.Storage, L.Running, L.Texting, '']) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    for (const w of rows) {
      const tr = table.insertRow();
      cell(tr, w.id); cell(tr, w.email); cell(tr, w.status === 'active' ? L.Active : w.status === 'suspended' ? L.Paused : L.Deleted); cell(tr, w.plan || '-'); cell(tr, Math.round(w.storageBytes / 1048576) + ' MB'); cell(tr, w.running ? L.Yes : L.No); cell(tr, w.texting ? L.Yes : L.No);
      const td = cell(tr, '');
      const act = (label, path, ask) => { const b = document.createElement('button'); b.className = 'plain'; b.textContent = label;
        b.addEventListener('click', async () => { if (ask && !confirm(admin.dataset.confirm)) return; try { await post('/cp/admin/api/workspaces/' + w.id + path, { confirm: String(w.id) }); load(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
        td.append(b); };
      if (w.status !== 'deleted' && w.texting) { const b = document.createElement('button'); b.className = 'plain'; b.textContent = L.TextingOff;
        b.addEventListener('click', async () => { const reason = (prompt(admin.dataset.reason) || '').trim(); if (!reason) return; try { await post('/cp/admin/api/workspaces/' + w.id + '/texting', { enabled: false, reason }); load(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
        td.append(b); }
      if (w.status !== 'deleted' && w.comped) { const b = document.createElement('button'); b.className = 'plain'; b.textContent = L.Uncomp;
        b.addEventListener('click', async () => { const reason = (prompt(admin.dataset.uncomp) || '').trim(); if (!reason) return; try { await post('/cp/admin/api/workspaces/' + w.id + '/uncomp', { reason }); load(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
        td.append(b); }
      if (w.approval === 'approved' && w.status !== 'deleted') { const b = document.createElement('button'); b.className = 'plain'; b.textContent = L.Revoke;
        b.addEventListener('click', async () => { const reason = (prompt(admin.dataset.revoke) || '').trim(); if (!reason) return; try { await post('/cp/admin/api/accounts/' + w.accountId + '/revoke', { reason }); location.reload(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
        td.append(b); }
      if (w.status === 'active') act(L.Suspend, '/suspend'); if (w.status === 'suspended') act(L.Resume, '/resume'); if (w.status !== 'deleted') act(L.Delete, '/delete', true);
    }
    admin.replaceChildren(table);
    const a = document.querySelector('[data-audit]'); const ul = document.createElement('table');
    for (const e of log) { const tr = ul.insertRow(); cell(tr, new Date(e.at).toISOString()); cell(tr, e.actor); cell(tr, e.action); cell(tr, e.workspaceId ?? ''); cell(tr, e.detail); }
    a.replaceChildren(ul);
  };
  load();
}
`;

/** A short content hash, so the script's address changes whenever its text does. */
export const PAGE_JS_VERSION = createHash('sha256').update(PAGE_JS).digest('hex').slice(0, 12);
