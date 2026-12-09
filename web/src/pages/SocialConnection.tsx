import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import type { SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction, when } from '../ui.tsx';
import { PlatformBadge, platformName } from './socialParts.tsx';
import { InstagramConnect } from './InstagramConnect.tsx';
import { MetaConnect } from './MetaConnect.tsx';
import { XConnect } from './XConnect.tsx';
import { BlueskyConnect } from './BlueskyConnect.tsx';
import { NetworkConnect } from './NetworkConnect.tsx';
import { HavenConnect } from './HavenConnect.tsx';
import { TikTokConnect } from './TikTokConnect.tsx';
import { YouTubeConnect } from './YouTubeConnect.tsx';
import { t, tm } from '../i18n.ts';

export function SocialConnection({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [limit, setLimit] = useState(String(status.slotLimit || ''));
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  const form = (
    <form onSubmit={(e) => {
      e.preventDefault();
      void act(async () => {
        await api('/api/social/token', 'PUT', { token });
        setToken('');
        setReplacing(false);
      });
    }}>
      <label>{t('SmartPost API token')}<input type="password" autoComplete="off" required value={token} onChange={(e) => setToken(e.target.value)} /></label>
      <p><button className="primary" disabled={busy}>{t('Connect')}</button></p>
    </form>
  );

  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      {status.problem && <div className="notice bad">{tm(status.problem)}</div>}
      <MetaConnect status={status} reload={reload} />
      <InstagramConnect status={status} reload={reload} />
      <XConnect status={status} reload={reload} />
      <BlueskyConnect status={status} reload={reload} />
      {(['linkedin', 'pinterest', 'threads'] as const).map((key) => <NetworkConnect key={key} network={key} status={status} reload={reload} />)}
      <YouTubeConnect status={status} reload={reload} />
      <TikTokConnect status={status} reload={reload} />
      <HavenConnect status={status} reload={reload} />
      {!status.connected && status.meta.connected === 0 && status.meta.instagram.connected === 0 && !status.x.connected && !status.youtube.connected && !status.tiktok.connected && !status.haven.connected ? (
        <div className="card">
          <h2>{t('Connect SmartPost')}</h2>
          <ol>
            <li>{t('Create a SmartPost account and connect your social accounts there.')}</li>
            <li>{t('In the SmartPost web app, open Settings, then API, and create a token with read and write access.')}</li>
            <li>{t('Paste it here. It is stored encrypted on this computer.')}</li>
          </ol>
          {form}
        </div>
      ) : (
        <>
          <div className="card">
            <h2>{status.live ? t('Social posting is ON') : t('Social posting is off')}</h2>
            {status.connected && <p className="muted">
              {status.live
                ? t('Posts you schedule are sent to SmartPost, which publishes them at their time. Switching off holds anything still waiting here; posts already in SmartPost still go out unless you cancel them.')
                : t('While this is off, nothing is sent to SmartPost. You can still plan drafts.')}
            </p>}
            {(status.meta.connected > 0 || status.meta.instagram.connected > 0 || status.x.connected || status.youtube.connected || status.tiktok.connected || status.haven.connected) && <p className="muted">{t('Posts to Facebook, Instagram, X and YouTube connected directly are sent by Shoutfetti at their time, so keep it running. Facebook can hold a post made ahead, even if this computer is off.')}</p>}
            <button className={status.live ? '' : 'primary'} disabled={busy} onClick={() => act(() => api('/api/social/live', 'POST', { on: !status.live }))}>
              {status.live ? t('Switch posting off') : t('Switch posting on')}
            </button>
          </div>
          <div className="card">
            <div className="row between">
              <h2>{t('Your accounts')}</h2>
              <button disabled={busy} onClick={() => act(() => api('/api/social/accounts/refresh', 'POST', {}))}><RefreshCw aria-hidden="true" />{t('Check again')}</button>
            </div>
            <p className="muted">{status.connected && t('Add or remove accounts in SmartPost.')}{status.accountsAt && ` ${t('Last checked {when}.', { when: when(status.accountsAt) })}`}</p>
            {status.accounts.length === 0 && <p>{t('No connected accounts yet.')}</p>}
            <ul className="list">
              {status.accounts.map((a) => (
                <li key={a.id} className="row between">
                  <span className="person"><PlatformBadge platform={a.platform} /><span><strong>{a.name}</strong>{a.beta && <> <span className="badge">{t('Beta')}</span></>}<br /><span className="muted">{platformName(a.platform)}{a.source && a.source !== 'smartpost' ? ` · ${t('direct')}` : ''}</span></span></span>
                  {a.needsReactivation ? <span className="badge bad">{a.source && a.source !== 'smartpost' ? t('Connect again below') : t('Reconnect in SmartPost')}</span>
                    : a.canPublish ? <span className="badge good">{t('Ready')}</span> : <span className="badge warn">{t('Cannot publish')}</span>}
                </li>
              ))}
            </ul>
            {status.usage && <p className="muted">{t('{plan} plan: {used} of {limit} API requests used, until {when}.', { plan: status.usage.plan, used: status.usage.used, limit: status.usage.limit, when: when(status.usage.resetsAt) })}</p>}
          </div>
          {status.connected && <form className="card" onSubmit={(e) => {
            e.preventDefault();
            void act(() => api('/api/social/limit', 'PUT', { limit: Number(limit) || 0 }));
          }}>
            <h2>{t('Room in SmartPost')}</h2>
            <p className="muted">{t('SmartPost holds a limited number of scheduled posts, and each account in a post counts as one. Enter your plan’s limit, shown in SmartPost under Settings, Usage & Plan, and posts wait here until there is room. Keep Shoutfetti running while they wait.')}</p>
            <label>{t('Posts SmartPost can hold (optional)')}<input type="number" min={0} max={100000} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
            <p><button disabled={busy}>{t('Save')}</button></p>
          </form>}
          {status.connected && <div className="card">
            <h2>{t('Schedule drafts by themselves')}</h2>
            <p className="muted">{t('Normally a draft is never sent. Switch this on and, whenever there is room in SmartPost, Shoutfetti schedules your drafts for you, earliest first, with the same checks as when you schedule one yourself. Keep Shoutfetti running. A draft that fails a check is left alone, with the reason on it.')}</p>
            <label className="row">
              <input type="checkbox" checked={status.autoFill} disabled={busy || (!status.slotLimit && !status.autoFill) || !status.live} onChange={(e) => void act(() => api('/api/social/auto-fill', 'PUT', { on: e.target.checked }))} />
              {t('Schedule my drafts as room opens')}
            </label>
            {!status.slotLimit && <p className="muted">{t('Save how many posts SmartPost can hold first.')}</p>}
          </div>}
          {status.connected ? <div className="card">
            <h2>{t('Connection')}</h2>
            {replacing ? form : (
              <p className="row">
                <button onClick={() => setReplacing(true)}>{t('Use a different token')}</button>
                <button className="danger" disabled={busy} onClick={() => {
                  if (confirm(t('Disconnect SmartPost? Posts waiting here are held. Posts already in SmartPost stay scheduled there.'))) {
                    void act(() => api('/api/social/token', 'DELETE'));
                  }
                }}>{t('Disconnect')}</button>
              </p>
            )}
          </div> : <div className="card"><h2>{t('Connect SmartPost')}</h2><p className="muted">{t('SmartPost can reach more networks than the ones connected directly.')}</p>{form}</div>}
        </>
      )}
    </>
  );
}
