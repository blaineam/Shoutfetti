// The one script the control plane's pages use. It builds text with textContent only (never innerHTML), so a customer's name
// or email in a table cannot run as code.
export const PAGE_JS = `
const say = (box, text, kind) => { if (box) { box.textContent = text; box.className = 'msg' + (kind ? ' ' + kind : ''); } };
const offline = () => document.body.dataset.offline;
const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw new Error(offline()); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
for (const form of document.querySelectorAll('form[data-post]')) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = form.querySelector('.msg');
    const body = {};
    for (const el of form.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    const go = form.querySelector('button[type=submit]');
    const label = go && go.textContent;
    if (go) { go.disabled = true; go.textContent = document.body.dataset.working; }
    say(box, '');
    try {
      const j = await post(form.dataset.post, body);
      if (form.dataset.token && j.token) say(box, j.token, 'ok');
      else say(box, form.dataset.ok || '', form.dataset.ok ? 'ok' : '');
      if (form.dataset.hideOnOk !== undefined) for (const el of form.querySelectorAll('label, button')) el.hidden = true;
      if (form.dataset.then) location.assign(form.dataset.then);
      else if (go && form.dataset.hideOnOk === undefined) { go.disabled = false; go.textContent = label; }
    } catch (err) { say(box, err.message, 'err'); if (go) { go.disabled = false; go.textContent = label; } }
  });
}
const enter = document.querySelector('[data-enter]');
if (enter) {
  enter.querySelector('button').addEventListener('click', async () => {
    const box = enter.querySelector('.msg');
    const go = enter.querySelector('button'); go.disabled = true;
    try {
      await post(enter.dataset.enter, { token: location.hash.slice(1) });
      history.replaceState(null, '', location.pathname);
      location.assign(enter.dataset.purpose === 'admin' ? '/cp/admin' : '/');
    } catch (err) { say(box, err.message, 'err'); go.disabled = false; }
  });
}
const admin = document.querySelector('[data-admin]');
if (admin) {
  const cell = (tr, text) => { const td = document.createElement('td'); td.textContent = text; tr.append(td); return td; };
  const load = async () => {
    const [rows, log] = await Promise.all([fetch('/cp/admin/api/overview').then((r) => r.json()), fetch('/cp/admin/api/audit').then((r) => r.json())]);
    const table = document.createElement('table');
    const head = table.insertRow();
    const L = JSON.parse(admin.dataset.labels);
    for (const h of ['ID', L.Email, L.Status, L.Plan, L.Storage, L.Running, '']) { const th = document.createElement('th'); th.textContent = h; head.append(th); }
    for (const w of rows) {
      const tr = table.insertRow();
      cell(tr, w.id); cell(tr, w.email); cell(tr, w.status === 'active' ? L.Active : w.status === 'suspended' ? L.Paused : L.Deleted); cell(tr, w.plan || '-'); cell(tr, Math.round(w.storageBytes / 1048576) + ' MB'); cell(tr, w.running ? L.Yes : L.No);
      const td = cell(tr, '');
      const act = (label, path, ask) => { const b = document.createElement('button'); b.className = 'plain'; b.textContent = label;
        b.addEventListener('click', async () => { if (ask && !confirm(admin.dataset.confirm)) return; try { await post('/cp/admin/api/workspaces/' + w.id + path, { confirm: String(w.id) }); load(); } catch (e) { say(document.querySelector('.msg'), e.message); } });
        td.append(b); };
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
