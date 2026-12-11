// Instagram, signed in to directly with an Instagram app of your own. No Facebook Page is needed.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { useAction } from '../ui.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { isHosted } from '../edition.ts';
import { t } from '../i18n.ts';

export function InstagramConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const ig = status.meta.instagram;
  const [form, setForm] = useState({ appId: ig.appId, appSecret: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <ConnectShell title={t('Instagram, directly')} blurb={t('Post to an Instagram professional account by signing in as that account, with no Facebook Page needed. Uses the Instagram app in your Meta app.')} problem={ig.problem} error={error} steps={(ig.shared || isHosted()) ? [[t('Log in'), Boolean(ig.connected)]] : [[t('Make your app'), ig.appSaved], [t('Paste its details'), ig.appSaved], [t('Log in'), ig.connected > 0]]}>
      {!ig.shared && !isHosted() && <SetupHelp network="instagram" redirectUri={ig.redirectUri} />}
      {ig.shared && <div className="notice">{t('Shoutfetti provides the developer app for this network, so there is nothing to set up. Log in to connect.')}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/instagram/app', 'PUT', form); setForm({ ...form, appSecret: '' }); });
      }}>
        {!ig.shared && !isHosted() && (
          <>
        <div className="grid">
          <label>{t('Instagram app ID')}<input inputMode="numeric" autoComplete="off" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} /><FieldHelp network="instagram" field="appId" /></label>
          <label>{t('Instagram app secret')}<input type="password" autoComplete="off" value={form.appSecret} placeholder={ig.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} /><FieldHelp network="instagram" field="appSecret" /></label>
        </div>
        <p className="muted">{t('In your Meta app’s settings, add this as a Valid OAuth Redirect URI:')} <code className="secret">{ig.redirectUri}</code> <CopyButton text={ig.redirectUri} /></p>
          </>
        )}
        <p className="row">
          {!ig.shared && !isHosted() && <button disabled={busy}>{t('Save app details')}</button>}
          <button type="button" className="primary" disabled={busy || !(ig.appSaved || ig.shared || isHosted())} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/instagram/login', 'POST', {});
            location.assign(url);
          })}>{ig.connected ? t('Connect again with Instagram') : t('Log in with Instagram')}</button>
        </p>
      </form>
      {ig.connected > 0 && (
        <ConnectedLine text={t('{count} accounts connected.', { count: ig.connected })} confirmText={t('Disconnect Instagram? Posts waiting here for it are held.')} onDisconnect={() => void act(() => api('/api/social/instagram', 'DELETE'))} busy={busy}>
          <button type="button" disabled={busy} onClick={() => void act(() => api('/api/social/instagram/check', 'POST', {}))}>{t('Check again')}</button>
        </ConnectedLine>
      )}
    </ConnectShell>
  );
}
