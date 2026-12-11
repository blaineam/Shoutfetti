// Facebook Pages and Instagram, connected straight to Meta with the owner's own Meta app. No SmartPost needed.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { useAction } from '../ui.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { isHosted } from '../edition.ts';
import { t } from '../i18n.ts';

export function MetaConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { meta } = status;
  const [form, setForm] = useState({ appId: meta.appId, appSecret: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <ConnectShell title={t('Facebook and Instagram, directly')} blurb={t('Post to your Facebook Page and your Instagram business account without SmartPost, using a free Meta app of your own. Pictures, several pictures, video and Stories work.')} problem={meta.problem} error={error} steps={(meta.shared || isHosted()) ? [[t('Log in'), Boolean(meta.connected)]] : [[t('Make your app'), meta.appSaved], [t('Paste its details'), meta.appSaved], [t('Log in'), meta.connected > 0]]}>
      {!meta.shared && !isHosted() && <SetupHelp network="meta" redirectUri={meta.redirectUri} />}
      {meta.shared && <div className="notice">{t('Shoutfetti provides the developer app for this network, so there is nothing to set up. Log in to connect.')}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/meta/app', 'PUT', form); setForm({ ...form, appSecret: '' }); });
      }}>
        {!meta.shared && !isHosted() && (
          <>
        <div className="grid">
          <label>{t('Meta app ID')}<input inputMode="numeric" autoComplete="off" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} /><FieldHelp network="meta" field="appId" /></label>
          <label>{t('Meta app secret')}<input type="password" autoComplete="off" value={form.appSecret} placeholder={meta.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} /><FieldHelp network="meta" field="appSecret" /></label>
        </div>
        <p className="muted">{t('In your Meta app’s settings, add this as a Valid OAuth Redirect URI:')} <code className="secret">{meta.redirectUri}</code> <CopyButton text={meta.redirectUri} /></p>
          </>
        )}
        <p className="row">
          {!meta.shared && !isHosted() && <button disabled={busy}>{t('Save app details')}</button>}
          <button type="button" className="primary" disabled={busy || !(meta.appSaved || meta.shared || isHosted())} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/meta/login', 'POST', {});
            location.assign(url);
          })}>{meta.connected ? t('Connect again with Facebook') : t('Log in with Facebook')}</button>
        </p>
      </form>
      {meta.connected > 0 && (
        <ConnectedLine text={t('{count} accounts connected.', { count: meta.connected })} confirmText={t('Disconnect Facebook and Instagram? Posts waiting here are held. Posts Facebook is already holding stay scheduled there.')} onDisconnect={() => void act(() => api('/api/social/meta', 'DELETE'))} busy={busy}>
          <button type="button" disabled={busy} onClick={() => void act(() => api('/api/social/meta/check', 'POST', {}))}>{t('Check again')}</button>
        </ConnectedLine>
      )}
    </ConnectShell>
  );
}
