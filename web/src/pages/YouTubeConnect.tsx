// YouTube, connected straight to Google with the owner's own Google Cloud app.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { CopyButton, FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { useAction } from '../ui.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { isHosted } from '../edition.ts';
import { t } from '../i18n.ts';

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
    <ConnectShell title={t('YouTube, directly')} blurb={<>{t('Upload videos and Shorts to your channel without SmartPost, using a Google Cloud app of your own. Shoutfetti uploads each video at its time, so keep it running.')} {youtube.audited
        ? t('A video went public at its time, so Google has audited this app.')
        : t('Important: until Google audits your app, YouTube keeps every upload private. Read the YouTube guide first.')}</>} problem={youtube.problem} error={error} steps={(youtube.shared || isHosted()) ? [[t('Log in'), Boolean(youtube.connected)]] : [[t('Make your app'), youtube.appSaved], [t('Paste its details'), youtube.appSaved], [t('Log in'), youtube.connected]]}>
      {!youtube.shared && !isHosted() && <SetupHelp network="youtube" redirectUri={youtube.redirectUri} />}
      {youtube.shared && <div className="notice">{t('Shoutfetti provides the developer app for this network, so there is nothing to set up. Log in to connect.')}</div>}
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/youtube/app', 'PUT', form); setForm({ ...form, clientSecret: '' }); });
      }}>
        {!youtube.shared && !isHosted() && (
          <>
        <div className="grid">
          <label>{t('Google client ID')}<input autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /><FieldHelp network="youtube" field="clientId" /></label>
          <label>{t('Google client secret')}<input type="password" autoComplete="off" value={form.clientSecret} placeholder={youtube.appSaved ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} /><FieldHelp network="youtube" field="clientSecret" /></label>
        </div>
        <p className="muted">{t('In Google Cloud, add this as an Authorized redirect URI:')} <code className="secret">{youtube.redirectUri}</code> <CopyButton text={youtube.redirectUri} /></p>
          </>
        )}
        <p className="row">
          {!youtube.shared && !isHosted() && <button disabled={busy}>{t('Save app details')}</button>}
          <button type="button" className="primary" disabled={busy || !(youtube.appSaved || youtube.shared || isHosted())} onClick={() => void act(async () => {
            const { url } = await api<{ url: string }>('/api/social/youtube/login', 'POST', {});
            location.assign(url);
          })}>{youtube.connected ? t('Add another account') : t('Log in with Google')}</button>
        </p>
      </form>
      {youtube.accounts.map((a) => (
        <ConnectedLine key={a.id} text={t('Connected to {channel}.', { channel: a.name })} confirmText={t('Disconnect YouTube? Posts waiting here are held. Videos already uploaded stay scheduled on YouTube.')} onDisconnect={() => void act(() => api(`/api/social/youtube?account=${a.id}`, 'DELETE'))} busy={busy} />
      ))}
      <p className="muted">{t('To add another {platform} account, switch to it in {platform} first, then press Add another account. Signing in to one that is already here just reconnects it.', { platform: 'Google' })}</p>
    </ConnectShell>
  );
}
