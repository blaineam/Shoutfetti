// TikTok, connected straight to TikTok with the owner's own TikTok developer app.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function TikTokConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { tiktok } = status;
  const [form, setForm] = useState({ clientKey: tiktok.clientKey, clientSecret: '', direct: tiktok.direct, drafts: tiktok.drafts });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <div className="card">
      <h2>{t('TikTok, directly')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {tiktok.problem && <div className="notice bad">{tm(tiktok.problem)}</div>}
      <p className="muted">{t('Send videos to TikTok without SmartPost, using a TikTok developer app of your own. Until TikTok audits your app, a video posted directly can only be private. Sending to your TikTok drafts needs one tap in the TikTok app. Read the TikTok guide first.')}</p>
      <SetupHelp network="tiktok" redirectUri={tiktok.redirectUri} open={!tiktok.connected} />
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/tiktok/app', 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        <div className="grid">
          <label>{t('TikTok client key')}<input autoComplete="off" value={form.clientKey} onChange={(e) => setForm({ ...form, clientKey: e.target.value })} /><FieldHelp network="tiktok" field="clientKey" /></label>
          <label>{t('TikTok client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={tiktok.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /><FieldHelp network="tiktok" field="clientSecret" /></label>
        </div>
        <p><label className="check"><input type="checkbox" checked={form.drafts} onChange={(e) => setForm({ ...form, drafts: e.target.checked })} />{' '}{t('Send to my TikTok drafts (my app has the video.upload permission)')}</label></p>
        <p><label className="check"><input type="checkbox" checked={form.direct} onChange={(e) => setForm({ ...form, direct: e.target.checked })} />{' '}{t('Post directly (my app has the video.publish permission)')}</label></p>
        <p className="muted">{t('In your TikTok app’s Login Kit settings, add this as a Redirect URI:')} <code className="secret">{tiktok.redirectUri}</code> <CopyButton text={tiktok.redirectUri} /></p>
        <p className="row">
          <button disabled={busy}>{t('Save app details')}</button>
          <button type="button" className="primary" disabled={busy || !tiktok.appSaved} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/tiktok/login', 'POST', {});
            location.assign(url);
          })}>{tiktok.connected ? t('Add another account') : t('Log in with TikTok')}</button>
        </p>
      </form>
      {tiktok.accounts.map((a) => (
        <p className="row" key={a.id}>
          <span className="muted">{t('Connected as {name}.', { name: a.name })}</span>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect TikTok? Posts waiting here are held.'))) void act(() => api(`/api/social/tiktok?account=${a.id}`, 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      ))}
      <p className="muted">{t('To add another {platform} account, switch to it in {platform} first, then press Add another account. Signing in to one that is already here just reconnects it.', { platform: 'TikTok' })}</p>
    </div>
  );
}
