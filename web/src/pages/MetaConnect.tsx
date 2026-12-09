// Facebook Pages and Instagram, connected straight to Meta with the owner's own Meta app. No SmartPost needed.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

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
    <div className="card">
      <h2>{t('Facebook and Instagram, directly')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {meta.problem && <div className="notice bad">{tm(meta.problem)}</div>}
      <p className="muted">{t('Post to your Facebook Page and your Instagram business account without SmartPost, using a free Meta app of your own. Pictures, several pictures, video and Stories work.')}</p>
      <SetupHelp network="meta" redirectUri={meta.redirectUri} open={!meta.connected} />
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/meta/app', 'PUT', form); setForm({ ...form, appSecret: '' }); });
      }}>
        <div className="grid">
          <label>{t('Meta app ID')}<input inputMode="numeric" autoComplete="off" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} /><FieldHelp network="meta" field="appId" /></label>
          <label>{t('Meta app secret')}<input type="password" autoComplete="off" value={form.appSecret} placeholder={meta.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} /><FieldHelp network="meta" field="appSecret" /></label>
        </div>
        <p className="muted">{t('In your Meta app’s settings, add this as a Valid OAuth Redirect URI:')} <code className="secret">{meta.redirectUri}</code> <CopyButton text={meta.redirectUri} /></p>
        <p className="row">
          <button disabled={busy}>{t('Save app details')}</button>
          <button type="button" className="primary" disabled={busy || !meta.appSaved} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/meta/login', 'POST', {});
            location.assign(url);
          })}>{meta.connected ? t('Connect again with Facebook') : t('Log in with Facebook')}</button>
        </p>
      </form>
      {meta.connected > 0 && (
        <p className="row">
          <span className="muted">{t('{count} accounts connected.', { count: meta.connected })}</span>
          <button disabled={busy} onClick={() => void act(() => api('/api/social/meta/check', 'POST', {}))}>{t('Check again')}</button>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect Facebook and Instagram? Posts waiting here are held. Posts Facebook is already holding stay scheduled there.'))) void act(() => api('/api/social/meta', 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      )}
    </div>
  );
}
