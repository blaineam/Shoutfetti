// X, connected straight to X with the owner's own X developer app. X bills each post to that developer account.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { useAction } from '../ui.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { isHosted } from '../edition.ts';
import { t } from '../i18n.ts';

export function XConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { x } = status;
  const [form, setForm] = useState({ clientId: x.clientId, clientSecret: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <ConnectShell title={t('X, directly')} blurb={t('Post to X without SmartPost, using an X developer app of your own. X no longer has a free plan: it bills each post to your developer account, about 1.5 cents, or 20 cents if the post has a link. Shoutfetti posts at the time you choose, so keep it running.')} problem={x.problem} error={error} steps={(x.shared || isHosted()) ? [[t('Log in'), Boolean(x.connected)]] : [[t('Make your app'), x.appSaved], [t('Paste its details'), x.appSaved], [t('Log in'), x.connected]]}>
      {!x.shared && !isHosted() && <SetupHelp network="x" redirectUri={x.redirectUri} />}
      {x.shared && <div className="notice">{t('Shoutfetti provides the developer app for this network, so there is nothing to set up. Log in to connect.')}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/x/app', 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        {!x.shared && !isHosted() && (
          <>
        <div className="grid">
          <label>{t('X client ID')}<input autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /><FieldHelp network="x" field="clientId" /></label>
          <label>{t('X client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={x.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /><FieldHelp network="x" field="clientSecret" /></label>
        </div>
        <p className="muted">{t('In your X app’s settings, add this as a Callback URI:')} <code className="secret">{x.redirectUri}</code> <CopyButton text={x.redirectUri} /></p>
          </>
        )}
        <p className="row">
          {!x.shared && !isHosted() && <button disabled={busy}>{t('Save app details')}</button>}
          <button type="button" className="primary" disabled={busy || !(x.appSaved || x.shared || isHosted())} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/x/login', 'POST', {});
            location.assign(url);
          })}>{x.connected ? t('Add another account') : t('Log in with X')}</button>
        </p>
      </form>
      {x.accounts.map((a) => (
        <ConnectedLine key={a.id} text={t('Connected as @{username}.', { username: a.name.replace(/^@/, '') })} confirmText={t('Disconnect X? Posts waiting here are held.')} onDisconnect={() => void act(() => api(`/api/social/x?account=${a.id}`, 'DELETE'))} busy={busy} />
      ))}
      <p className="muted">{t('To add another {platform} account, switch to it in {platform} first, then press Add another account. Signing in to one that is already here just reconnects it.', { platform: 'X' })}</p>
    </ConnectShell>
  );
}
