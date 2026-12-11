// LinkedIn, Pinterest and Threads (beta), each connected with the owner's own developer app. Built from each network's published
// documentation and a pretend server, and not yet tried on a real account.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { useAction } from '../ui.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { isHosted } from '../edition.ts';
import { t } from '../i18n.ts';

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
    <ConnectShell title={t('{network}, directly', { network: name })} blurb={<>{t('Beta: built from {network}’s published documentation and a pretend server, and not yet tried on a real account. It may need changes, and {network} may need to approve your app first.', { network: name })}</>} problem={s.problem} error={error} steps={(s.shared || isHosted()) ? [[t('Log in'), Boolean(s.connected)]] : [[t('Make your app'), s.appSaved], [t('Paste its details'), s.appSaved], [t('Log in'), s.connected]]} beta>
      {!s.shared && !isHosted() && <SetupHelp network={network} redirectUri={s.redirectUri} />}
      {s.shared && <div className="notice">{t('Shoutfetti provides the developer app for this network, so there is nothing to set up. Log in to connect.')}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api(`/api/social/${network}/app`, 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        {!s.shared && !isHosted() && (
          <>
        <div className="grid">
          <label>{t('Client ID')}<input autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /><FieldHelp network={network} field="clientId" /></label>
          <label>{t('Client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={s.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /><FieldHelp network={network} field="clientSecret" /></label>
        </div>
        {network === 'linkedin' && (
          <label className="row"><input type="checkbox" checked={form.pages} onChange={(e) => setForm({ ...form, pages: e.target.checked })} />{t('Also post as the LinkedIn pages I manage (needs LinkedIn’s approval for your app)')}</label>
        )}
        <p className="muted">{t('In your {network} app’s settings, add this as a redirect address:', { network: name })} <code className="secret">{s.redirectUri}</code> <CopyButton text={s.redirectUri} /></p>
          </>
        )}
        <p className="row">
          {!s.shared && !isHosted() && <button disabled={busy}>{t('Save app details')}</button>}
          <button type="button" className="primary" disabled={busy || !(s.appSaved || s.shared || isHosted())} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>(`/api/social/${network}/login`, 'POST', {});
            location.assign(url);
          })}>{s.connected ? t('Add another account') : t('Log in with {network}', { network: name })}</button>
        </p>
      </form>
      {s.accounts.map((a) => (
        <div key={a.id}>
          <ConnectedLine text={t('Connected as {name}.', { name: a.name })} confirmText={t('Disconnect {network}? Posts waiting here are held.', { network: name })} onDisconnect={() => void act(() => api(`/api/social/${network}?account=${a.id}`, 'DELETE'))} busy={busy}>{network === 'pinterest' && a.boards.length > 0 && (
              <label className="row">{t('Pin to board')}
                <select value={a.board} disabled={busy} onChange={(e) => void act(() => api('/api/social/pinterest/board', 'PUT', { account: a.id, board: e.target.value }))}>
                  {a.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
            )}</ConnectedLine>
        </div>
      ))}
    </ConnectShell>
  );
}
