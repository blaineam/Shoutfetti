// The Accounts tab: one list of everything that is connected, one button to connect more, and each network's own steps only once you
// pick it. Posting on/off and the SmartPost limits sit at the edges, not between the accounts and the button.
import { Plug, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import type { SocialAccount, SocialStatus } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { isHosted } from '../edition.ts';
import { EmptyState, ErrorNote, useAction, when } from '../ui.tsx';
import { BlueskyConnect } from './BlueskyConnect.tsx';
import { ConnectedLine, ConnectShell } from './ConnectShell.tsx';
import { HavenConnect } from './HavenConnect.tsx';
import { InstagramConnect } from './InstagramConnect.tsx';
import { MetaConnect } from './MetaConnect.tsx';
import { NetworkConnect } from './NetworkConnect.tsx';
import { PlatformBadge, platformName } from './socialParts.tsx';
import { SocialMove } from './SocialMove.tsx';
import { TikTokConnect } from './TikTokConnect.tsx';
import { XConnect } from './XConnect.tsx';
import { YouTubeConnect } from './YouTubeConnect.tsx';
import { YouTubeWaiting } from './YouTubeWaiting.tsx';
import { t } from '../i18n.ts';

type Net = 'smartpost' | 'bluesky' | 'meta' | 'instagram' | 'x' | 'youtube' | 'tiktok' | 'linkedin' | 'pinterest' | 'threads' | 'haven';

/** Where each way of connecting is listed, and the one line that says what it takes. */
const CHOICES: Array<{ key: Net; name: string; line: () => string; easy?: boolean; beta?: boolean }> = [
  { key: 'smartpost', name: 'SmartPost', line: () => t('One account that reaches many networks. The easiest start.'), easy: true },
  { key: 'bluesky', name: 'Bluesky', line: () => t('Free. Needs an app password from Bluesky.'), easy: true },
  { key: 'meta', name: 'Facebook', line: () => t('Needs a free Meta app of your own.') },
  { key: 'instagram', name: 'Instagram', line: () => t('Instagram on its own, with no Facebook Page.') },
  { key: 'x', name: 'X', line: () => t('Needs an X developer app. X bills each post.') },
  { key: 'youtube', name: 'YouTube', line: () => t('Needs a Google Cloud app. Videos stay private until Google audits it.') },
  { key: 'tiktok', name: 'TikTok', line: () => t('Needs a TikTok developer app.') },
  { key: 'linkedin', name: 'LinkedIn', line: () => t('Needs a {network} developer app.', { network: 'LinkedIn' }), beta: true },
  { key: 'pinterest', name: 'Pinterest', line: () => t('Needs a {network} developer app.', { network: 'Pinterest' }), beta: true },
  { key: 'threads', name: 'Threads', line: () => t('Needs a {network} developer app.', { network: 'Threads' }), beta: true },
  { key: 'haven', name: 'Haven', line: () => t('Your own Haven agent sends posts to your circles.') },
];

/** The way an account was connected, so "Manage" opens the right screen. */
function netOf(a: SocialAccount): Net {
  if (!a.source || a.source === 'smartpost') return 'smartpost';
  return a.source === 'meta' && a.platform === 'instagram' ? 'meta' : a.source;
}

export function SocialAccounts({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const [view, setView] = useState<'list' | 'choose' | Net>('list');
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  const back = () => setView('list');

  if (view !== 'list' && view !== 'choose') {
    const props = { status, reload };
    return (
      <>
        <p><button type="button" className="link" onClick={() => setView('choose')}>{t('Back to all networks')}</button></p>
        {view === 'smartpost' && <SmartPostConnect status={status} reload={reload} />}
        {view === 'bluesky' && <BlueskyConnect {...props} />}
        {view === 'meta' && <MetaConnect {...props} />}
        {view === 'instagram' && <InstagramConnect {...props} />}
        {view === 'x' && <XConnect {...props} />}
        {view === 'youtube' && <YouTubeConnect {...props} />}
        {view === 'tiktok' && <TikTokConnect {...props} />}
        {(view === 'linkedin' || view === 'pinterest' || view === 'threads') && <NetworkConnect network={view} {...props} />}
        {view === 'haven' && <HavenConnect {...props} />}
        <p><button type="button" onClick={back}>{t('Done')}</button></p>
      </>
    );
  }

  if (view === 'choose') {
    return (
      <>
        <div className="row between">
          <h2>{t('Connect an account')}</h2>
          <button type="button" onClick={back}>{t('Cancel')}</button>
        </div>
        {isHosted() && <div className="notice">{CHOICES.some((c) => isShared(status, c.key))
          ? t('Where a network says Shoutfetti provides the app, you only log in. Every other network connects with your own account or your own developer app.')
          : t('Every network connects with your own account or your own developer app. Shared posting through Shoutfetti is not available yet.')}</div>}
        {[true, false].map((easy) => (
          <section key={String(easy)} className="card">
            <h3>{easy ? t('Easiest way') : t('Use your own developer app')}</h3>
            <ul className="list choices-list">
              {CHOICES.filter((c) => Boolean(c.easy || isShared(status, c.key)) === easy).map((c) => (
                <li key={c.key}>
                  <button type="button" className="item pick" onClick={() => setView(c.key)}>
                    <span className="person">
                      {c.key === 'smartpost' ? <span className="platform" aria-hidden="true">SP</span> : <PlatformBadge platform={c.key === 'meta' ? 'facebook' : c.key} />}
                      <span><strong>{c.name}</strong>{c.beta && <> <span className="badge">{t('Beta')}</span></>}<br /><span className="muted">{isShared(status, c.key) ? t('Log in. Shoutfetti provides the developer app.') : c.line()}</span></span>
                    </span>
                    {isConnected(status, c.key) && <span className="badge good">{t('Connected')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </>
    );
  }

  const groups = new Map<string, SocialAccount[]>();
  for (const a of status.accounts) groups.set(platformName(a.platform), [...(groups.get(platformName(a.platform)) ?? []), a]);
  const anything = status.accounts.length > 0 || status.connected;
  const direct = status.accounts.some((a) => a.source && a.source !== 'smartpost');
  const problems = status.accounts.filter((a) => a.needsReactivation || !a.canPublish).length;

  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      {status.problem && <ErrorNote>{status.problem}</ErrorNote>}
      {anything && (
        <section className="card posting">
          <div className="row between">
            <div>
              <h2>{status.live ? t('Social posting is ON') : t('Social posting is off')}</h2>
              <p className="muted">
                {status.live
                  ? (status.connected ? t('Posts you schedule are sent to SmartPost, which publishes them at their time. Switching off holds anything still waiting here; posts already in SmartPost still go out unless you cancel them.') : t('Posts to Facebook, Instagram, X and YouTube connected directly are sent by Shoutfetti at their time, so keep it running. Facebook can hold a post made ahead, even if this computer is off.'))
                  : t('While this is off, nothing is sent to SmartPost. You can still plan drafts.')}
              </p>
            </div>
            <button className={status.live ? '' : 'primary'} disabled={busy} onClick={() => act(() => api('/api/social/live', 'POST', { on: !status.live }))}>
              {status.live ? t('Switch posting off') : t('Switch posting on')}
            </button>
          </div>
        </section>
      )}
      <section className="card">
        <div className="row between">
          <h2>{t('Your accounts')}</h2>
          <span className="row">
            {anything && <button type="button" disabled={busy} onClick={() => act(() => api('/api/social/accounts/refresh', 'POST', {}))}><RefreshCw aria-hidden="true" />{t('Check again')}</button>}
            <button type="button" className="primary" onClick={() => setView('choose')}><Plus aria-hidden="true" />{t('Connect an account')}</button>
          </span>
        </div>
        {anything && <p className="muted">
          {problems > 0 ? t('Accounts needing attention: {count}', { count: problems }) : t('All connected accounts are ready.')}
          {status.accountsAt && ` ${t('Last checked {when}.', { when: when(status.accountsAt) })}`}
        </p>}
        {status.accounts.length === 0 && (
          <EmptyState icon={Plug} title={t('No accounts connected yet')}>
            {t('Connect an account to post from here. Until then you can plan drafts and collect pictures and videos.')}
          </EmptyState>
        )}
        {[...groups].map(([name, list]) => (
          <div key={name} className="account-group">
            <h3>{name}</h3>
            <ul className="list">
              {list.map((a) => {
                const bad = a.needsReactivation || !a.canPublish;
                return (
                  <li key={a.id} className="row between account-row">
                    <span className="person"><PlatformBadge platform={a.platform} /><span><strong>{a.name}</strong>{a.beta && <> <span className="badge">{t('Beta')}</span></>}<br /><span className="muted">{netOf(a) === 'smartpost' ? t('Through SmartPost') : t('Connected directly')}</span></span></span>
                    <span className="row">
                      <span className={`badge ${bad ? 'warn' : 'good'}`}>{bad ? t('Needs attention') : t('Ready')}</span>
                      <button type="button" onClick={() => setView(netOf(a))}>{bad ? (a.needsReactivation ? t('Reconnect') : t('Fix')) : t('Manage')}</button>
                    </span>
                    {bad && <span className="muted account-hint">{a.needsReactivation ? (netOf(a) === 'smartpost' ? t('Reconnect in SmartPost') : t('Connect again below')) : t('Cannot publish')}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
      <YouTubeWaiting />
      {anything && (
        <details className="card advanced">
          <summary>{t('Advanced')}</summary>
          {status.connected && <SmartPostLimits status={status} busy={busy} act={act} />}
          {status.usage && <p className="muted">{t('{plan} plan: {used} of {limit} API requests used, until {when}.', { plan: status.usage.plan, used: status.usage.used, limit: status.usage.limit, when: when(status.usage.resetsAt) })}</p>}
          {status.connected && direct && <SocialMove reload={reload} />}
        </details>
      )}
    </>
  );
}

/** Hosted edition: the service provides this network's developer app, so there is nothing to enter. */
function isShared(status: SocialStatus, key: Net): boolean {
  switch (key) {
    case 'meta': return status.meta.shared === true;
    case 'instagram': return status.meta.instagram.shared === true;
    case 'x': return status.x.shared === true;
    case 'youtube': return status.youtube.shared === true;
    case 'linkedin': case 'pinterest': case 'threads': return status.networks[key].shared === true;
    default: return false;
  }
}

function isConnected(status: SocialStatus, key: Net): boolean {
  switch (key) {
    case 'smartpost': return status.connected;
    case 'bluesky': return status.bluesky.connected;
    case 'meta': return status.meta.connected > 0;
    case 'instagram': return status.meta.instagram.connected > 0;
    case 'x': return status.x.connected;
    case 'youtube': return status.youtube.connected;
    case 'tiktok': return status.tiktok.connected;
    case 'haven': return status.haven.connected;
    default: return status.networks[key].connected;
  }
}

/** How many posts SmartPost can hold, and drafts that fill the room by themselves. Most people never open this. */
function SmartPostLimits({ status, busy, act }: { status: SocialStatus; busy: boolean; act: (work: () => Promise<unknown>) => Promise<void> }) {
  const [limit, setLimit] = useState(String(status.slotLimit || ''));
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); void act(() => api('/api/social/limit', 'PUT', { limit: Number(limit) || 0 })); }}>
        <h3>{t('Room in SmartPost')}</h3>
        <p className="muted">{t('SmartPost holds a limited number of scheduled posts, and each account in a post counts as one. Enter your plan’s limit, shown in SmartPost under Settings, Usage & Plan, and posts wait here until there is room. Keep Shoutfetti running while they wait.')}</p>
        <label>{t('Posts SmartPost can hold (optional)')}<input type="number" min={0} max={100000} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
        <p><button disabled={busy}>{t('Save')}</button></p>
      </form>
      <h3>{t('Schedule drafts by themselves')}</h3>
      <p className="muted">{t('Normally a draft is never sent. Switch this on and, whenever there is room in SmartPost, Shoutfetti schedules your drafts for you, earliest first, with the same checks as when you schedule one yourself. Keep Shoutfetti running. A draft that fails a check is left alone, with the reason on it.')}</p>
      <label className="check">
        <input type="checkbox" checked={status.autoFill} disabled={busy || (!status.slotLimit && !status.autoFill) || !status.live} onChange={(e) => void act(() => api('/api/social/auto-fill', 'PUT', { on: e.target.checked }))} />
        {t('Schedule my drafts as room opens')}
      </label>
      {!status.slotLimit && <p className="muted">{t('Save how many posts SmartPost can hold first.')}</p>}
    </>
  );
}

/** SmartPost: one token from its web app. */
function SmartPostConnect({ status, reload }: { status: SocialStatus; reload: () => void }) {
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const { run, busy, error } = useAction();
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    reload();
    dispatchEvent(new Event('texting-changed'));
  });
  const form = (
    <form onSubmit={(e) => {
      e.preventDefault();
      void act(async () => { await api('/api/social/token', 'PUT', { token }); setToken(''); setReplacing(false); });
    }}>
      <label>{t('SmartPost API token')}<input type="password" autoComplete="off" required value={token} onChange={(e) => setToken(e.target.value)} /></label>
      <p><button className="primary" disabled={busy}>{t('Connect')}</button></p>
    </form>
  );
  return (
    <ConnectShell
      title="SmartPost" error={error} problem={status.problem}
      blurb={t('SmartPost can reach more networks than the ones connected directly.')}
      steps={[[t('Get a token in SmartPost'), status.connected], [t('Paste it here'), status.connected]]}
    >
      {status.connected ? (
        replacing ? form : (
          <ConnectedLine
            text={t('Posts are sent through your SmartPost account.')} busy={busy}
            confirmText={t('Disconnect SmartPost? Posts waiting here are held. Posts already in SmartPost stay scheduled there.')}
            onDisconnect={() => void act(() => api('/api/social/token', 'DELETE'))}
          >
            <button type="button" onClick={() => setReplacing(true)}>{t('Use a different token')}</button>
          </ConnectedLine>
        )
      ) : (
        <>
          <ol>
            <li>{t('Create a SmartPost account and connect your social accounts there.')}</li>
            <li>{t('In the SmartPost web app, open Settings, then API, and create a token with read and write access.')}</li>
            <li>{t('Paste it here. It is stored encrypted on this computer.')}</li>
          </ol>
          {form}
        </>
      )}
    </ConnectShell>
  );
}
