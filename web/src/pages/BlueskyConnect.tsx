// Bluesky, connected with an app password made in Bluesky's own settings. Free; the main password is never used.
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { FieldHelp, SetupHelp } from './SetupHelp.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function BlueskyConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const { bluesky } = status;
  const [form, setForm] = useState({ handle: '', appPassword: '' });
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
  });
  return (
    <div className="card">
      <h2>{t('Bluesky, directly')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {bluesky.problem && <div className="notice bad">{tm(bluesky.problem)}</div>}
      <p className="muted">{t('Post pictures and words to Bluesky for free. In Bluesky, open Settings, then Privacy and security, then App passwords, and make one for Shoutfetti. Never use your main password.')}</p>
      <SetupHelp network="bluesky" open={!bluesky.connected} />
      <form onSubmit={(e) => {
        e.preventDefault();
        void act(async () => { await api('/api/social/bluesky', 'PUT', form); setForm({ handle: '', appPassword: '' }); });
      }}>
        <div className="grid">
          <label>{t('Bluesky handle')}<input autoComplete="off" placeholder="name.bsky.social" value={form.handle} onChange={(e) => setForm({ ...form, handle: e.target.value })} /></label>
          <label>{t('App password')}<input type="password" autoComplete="off" placeholder="abcd-efgh-ijkl-mnop" value={form.appPassword} onChange={(e) => setForm({ ...form, appPassword: e.target.value })} /><FieldHelp network="bluesky" field="appPassword" /></label>
        </div>
        <p className="row"><button className="primary" disabled={busy}>{bluesky.connected ? t('Add another account') : t('Connect Bluesky')}</button></p>
      </form>
      {bluesky.accounts.map((a) => (
        <p className="row" key={a.id}>
          <span className="muted">{t('Connected as @{username}.', { username: a.name.replace(/^@/, '') })}</span>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Disconnect Bluesky? Posts waiting here are held.'))) void act(() => api(`/api/social/bluesky?account=${a.id}`, 'DELETE'));
          }}>{t('Disconnect')}</button>
        </p>
      ))}
    </div>
  );
}
