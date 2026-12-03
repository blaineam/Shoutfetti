// Haven circles, reached through the owner's own Haven agent. Shoutfetti holds only the agent's address and token.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function HavenConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { haven } = status;
  const [form, setForm] = useState({ url: haven.url, token: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <div className="card">
      <h2>{t('Haven circles')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {haven.problem && <div className="notice bad">{tm(haven.problem)}</div>}
      <p className="muted">{t('Post to your Haven circles on a schedule. Your Haven agent, a device of your own Haven account, sends each post at its time, so it must be running then. Words can go to several circles; a picture or video to one. Read the Haven guide first.')}</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/haven/agent', 'PUT', form); setForm({ ...form, token: '' }); });
      }}>
        <div className="grid">
          <label>{t('Haven agent address')}<input autoComplete="off" placeholder="https://" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></label>
          <label>{t('Haven agent token')}<input type="password" autoComplete="off" value={form.token} placeholder={haven.connected ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, token: e.target.value })} /></label>
        </div>
        <p className="row"><button className="primary" disabled={busy || !form.url}>{haven.connected ? t('Save and check') : t('Connect Haven')}</button></p>
      </form>
      {haven.connected && (
        <p className="row">
          <span className="muted">{t('Connected to {name}. {count} circles.', { name: haven.device, count: haven.circles })}</span>
          <button disabled={busy} onClick={() => void act(() => api('/api/social/haven/refresh', 'POST', {}))}>{t('Check for new circles')}</button>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect Haven? Posts waiting here are held.'))) void act(() => api('/api/social/haven', 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      )}
    </div>
  );
}
