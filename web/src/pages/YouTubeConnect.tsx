// YouTube, connected straight to Google with the owner's own Google Cloud app.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function YouTubeConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { youtube } = status;
  const [form, setForm] = useState({ clientId: youtube.clientId, clientSecret: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <div className="card">
      <h2>{t('YouTube, directly')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {youtube.problem && <div className="notice bad">{tm(youtube.problem)}</div>}
      <p className="muted">{t('Upload videos and Shorts to your channel without SmartPost, using a Google Cloud app of your own. YouTube publishes each video at its time, even if this computer is off.')}</p>
      <p className="muted">{youtube.audited
        ? t('A video went public at its time, so Google has audited this app.')
        : t('Important: until Google audits your app, YouTube keeps every upload private. Read the YouTube guide first.')}</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/youtube/app', 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        <div className="grid">
          <label>{t('Google client ID')}<input autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /></label>
          <label>{t('Google client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={youtube.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /></label>
        </div>
        <p className="muted">{t('In Google Cloud, add this as an Authorized redirect URI:')} <code className="secret">{youtube.redirectUri}</code></p>
        <p className="row">
          <button disabled={busy}>{t('Save app details')}</button>
          <button type="button" className="primary" disabled={busy || !youtube.appSaved} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/youtube/login', 'POST', {});
            location.assign(url);
          })}>{youtube.connected ? t('Connect again with Google') : t('Log in with Google')}</button>
        </p>
      </form>
      <label className="check">
        <input type="checkbox" checked={youtube.takeBack} disabled={busy} onChange={(e) => void act(() => api('/api/social/youtube/take-back', 'PUT', { on: e.target.checked }))} />
        {t('Let Shoutfetti take videos back')}
      </label>
      <p className="muted">{t('Needed to move or cancel a post once its video is on YouTube. It asks Google for wider access, so it is off unless you turn it on; connect again with Google afterwards.')}</p>
      {youtube.connected && (
        <p className="row">
          <span className="muted">{t('Connected to {channel}.', { channel: youtube.channel })}</span>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect YouTube? Posts waiting here are held. Videos already uploaded stay scheduled on YouTube.'))) void act(() => api('/api/social/youtube', 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      )}
    </div>
  );
}
