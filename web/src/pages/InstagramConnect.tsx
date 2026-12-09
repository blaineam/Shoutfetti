// Instagram, signed in to directly with an Instagram app of your own. No Facebook Page is needed.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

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
    <div className="card">
      <h2>{t('Instagram, directly')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {ig.problem && <div className="notice bad">{tm(ig.problem)}</div>}
      <p className="muted">{t('Post to an Instagram professional account by signing in as that account, with no Facebook Page needed. Uses the Instagram app in your Meta app.')}</p>
      <SetupHelp network="instagram" redirectUri={ig.redirectUri} open={!ig.connected} />
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/instagram/app', 'PUT', form); setForm({ ...form, appSecret: '' }); });
      }}>
        <div className="grid">
          <label>{t('Instagram app ID')}<input inputMode="numeric" autoComplete="off" value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} /><FieldHelp network="instagram" field="appId" /></label>
          <label>{t('Instagram app secret')}<input type="password" autoComplete="off" value={form.appSecret} placeholder={ig.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} /><FieldHelp network="instagram" field="appSecret" /></label>
        </div>
        <p className="muted">{t('In your Meta app’s settings, add this as a Valid OAuth Redirect URI:')} <code className="secret">{ig.redirectUri}</code> <CopyButton text={ig.redirectUri} /></p>
        <p className="row">
          <button disabled={busy}>{t('Save app details')}</button>
          <button type="button" className="primary" disabled={busy || !ig.appSaved} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/instagram/login', 'POST', {});
            location.assign(url);
          })}>{ig.connected ? t('Connect again with Instagram') : t('Log in with Instagram')}</button>
        </p>
      </form>
      {ig.connected > 0 && (
        <p className="row">
          <span className="muted">{t('{count} accounts connected.', { count: ig.connected })}</span>
          <button disabled={busy} onClick={() => void act(() => api('/api/social/instagram/check', 'POST', {}))}>{t('Check again')}</button>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect Instagram? Posts waiting here for it are held.'))) void act(() => api('/api/social/instagram', 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      )}
    </div>
  );
}
