// LinkedIn, Pinterest and Threads (beta), each connected with the owner's own developer app. Built from each network's published
// documentation and a pretend server, and not yet tried on a real account.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

type Network = 'linkedin' | 'pinterest' | 'threads';
const NAMES: Record<Network, string> = { linkedin: 'LinkedIn', pinterest: 'Pinterest', threads: 'Threads' };

export function NetworkConnect({ network, status, reload }: { network: Network; status: SocialStatus; reload: () => void }) {
  const s = status.networks[network];
  const name = NAMES[network];
  const [form, setForm] = useState({ clientId: s.clientId, clientSecret: '', pages: s.pages });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
  });
  return (
    <div className="card">
      <h2>{t('{network}, directly', { network: name })} <span className="badge">{t('Beta')}</span></h2>
      <ErrorNote>{error}</ErrorNote>
      <p className="muted">{t('Beta: built from {network}’s published documentation and a pretend server, and not yet tried on a real account. It may need changes, and {network} may need to approve your app first.', { network: name })}</p>
      {s.problem && <div className="notice bad">{tm(s.problem)}</div>}
      <SetupHelp network={network} redirectUri={s.redirectUri} open={!s.connected} />
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api(`/api/social/${network}/app`, 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        <div className="grid">
          <label>{t('Client ID')}<input autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /><FieldHelp network={network} field="clientId" /></label>
          <label>{t('Client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={s.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /><FieldHelp network={network} field="clientSecret" /></label>
        </div>
        {network === 'linkedin' && (
          <label className="row"><input type="checkbox" checked={form.pages} onChange={(e) => setForm({ ...form, pages: e.target.checked })} />{t('Also post as the LinkedIn pages I manage (needs LinkedIn’s approval for your app)')}</label>
        )}
        <p className="muted">{t('In your {network} app’s settings, add this as a redirect address:', { network: name })} <code className="secret">{s.redirectUri}</code> <CopyButton text={s.redirectUri} /></p>
        <p className="row">
          <button disabled={busy}>{t('Save app details')}</button>
          <button type="button" className="primary" disabled={busy || !s.appSaved} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>(`/api/social/${network}/login`, 'POST', {});
            location.assign(url);
          })}>{s.connected ? t('Add another account') : t('Log in with {network}', { network: name })}</button>
        </p>
      </form>
      {s.accounts.map((a) => (
        <div key={a.id}>
          <p className="row">
            <span className="muted">{t('Connected as {name}.', { name: a.name })}</span>
            {network === 'pinterest' && a.boards.length > 0 && (
              <label className="row">{t('Pin to board')}
                <select value={a.board} disabled={busy} onChange={(e) => void act(() => api('/api/social/pinterest/board', 'PUT', { account: a.id, board: e.target.value }))}>
                  {a.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
            )}
            <button className="danger" disabled={busy} onClick={() => {
              if (confirm(t('Disconnect {network}? Posts waiting here are held.', { network: name }))) void act(() => api(`/api/social/${network}?account=${a.id}`, 'DELETE'));
            }}>{t('Disconnect')}</button>
          </p>
        </div>
      ))}
    </div>
  );
}
