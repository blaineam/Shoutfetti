// Release campaigns: the posts for a new version of an app, looked at together and approved with one press.
import { Megaphone } from 'lucide-react';
import { useEffect } from 'react';
import { PLATFORMS, type Platform, type ReleaseCampaign, type ReleasePart, type ReleasePost, type SocialAccount, type SocialMedia } from '../../../src/shared/social.ts';
import { api, useLoad } from '../api.ts';
import { EmptyState, ErrorNote, useAction } from '../ui.tsx';
import { MediaThumb, PlatformBadge } from './socialParts.tsx';
import { formatDate, t, tm } from '../i18n.ts';

const PLACES: Record<string, string> = { ios: 'iPhone, iPad', mac: 'Mac', tv: 'Apple TV', watch: 'Apple Watch', vision: 'Vision Pro', android: 'Android', windows: 'Windows', linux: 'Linux', web: 'Web' };
const place = (name: string) => PLACES[name] ?? name;
const STATES: Record<ReleaseCampaign['state'], () => string> = {
  waiting: () => t('Waiting for your yes'), approved: () => t('Approved'), done: () => t('Finished'), cancelled: () => t('Cancelled'),
};

/** Parts with the same words and files are shown once, with every network they go to. */
function together(post: ReleasePost): Array<ReleasePart & { networks: Platform[] }> {
  const groups = new Map<string, ReleasePart & { networks: Platform[] }>();
  for (const part of post.parts) {
    const key = JSON.stringify([part.text, part.media]);
    const group = groups.get(key);
    if (group) group.networks.push(part.network);
    else groups.set(key, { ...part, networks: [part.network] });
  }
  return [...groups.values()];
}

export function SocialReleases({ accounts, media, reload }: { accounts: SocialAccount[]; media: SocialMedia[]; reload: () => void }) {
  const list = useLoad<ReleaseCampaign[]>('/api/social/releases');
  const { run, busy, error } = useAction();
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void list.reload(); }, 30_000);
    return () => clearInterval(timer);
  }, [list.reload]);
  const change = (path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) => run(async () => { await api(path, method, body); await list.reload(); reload(); });

  return (
    <>
      <ErrorNote>{list.error || error}</ErrorNote>
      {list.data?.length === 0 && (
        <div className="card"><EmptyState icon={Megaphone} title={t('No release campaigns yet')}>{t('When a new version of an app comes with posts, they wait here together. You say yes once, and each post goes out after its stores have the version.')}</EmptyState></div>
      )}
      {list.data?.map((c) => {
        const open = c.state === 'waiting' || c.state === 'approved';
        // A network with several accounts needs a choice, once for the whole campaign.
        const choices = [...new Set(c.posts.flatMap((p) => p.parts).filter((p) => accounts.filter((a) => a.platform === p.network && a.canPublish).length > 1).map((p) => p.network))];
        return (
          <section key={c.id} className={c.state === 'waiting' ? 'card attention' : 'card'} aria-labelledby={`release-${c.id}`}>
            <div className="row between">
              <h2 id={`release-${c.id}`}>{c.app} {c.version}</h2>
              <span className="badge">{STATES[c.state]()}</span>
            </div>
            {c.note && <p className="muted" role="status">{tm(c.note)}</p>}
            {open && (
              <ul className="list">
                {Object.keys(c.gates).map((name) => (
                  <li key={name} className="row between">
                    <span><strong>{place(name)}</strong> <span className="muted">{c.live[name] ? t('Has the version since {when}', { when: formatDate(c.live[name]!) }) : t('Waiting for the store to have it')}</span></span>
                    {!c.live[name] && <button type="button" disabled={busy} onClick={() => void change(`/api/social/releases/${c.id}/live`, 'POST', { platform: name })}>{t('It is out')}</button>}
                  </li>
                ))}
              </ul>
            )}
            {c.posts.map((p) => {
              const made = c.made[p.key];
              return (
                <article key={p.key} className="release-post">
                  <h3>{p.name}</h3>
                  <p className="muted">
                    {made?.at ? t('On the calendar for {when}', { when: formatDate(made.at) }) : made ? tm(made.note)
                      : p.afterDays === 0 ? t('Goes out once it is on: {platforms}', { platforms: p.platforms.map(place).join(', ') })
                        : t('Goes out {days} days after it is on: {platforms}', { days: p.afterDays, platforms: p.platforms.map(place).join(', ') })}
                  </p>
                  {together(p).map((part) => (
                    <div key={part.networks.join()} className="release-part">
                      <div className="release-media">
                        {part.media.map((id) => {
                          const file = media.find((m) => m.id === id);
                          if (!file) return <span key={id} className="badge bad">{t('A file is missing')}</span>;
                          return file.kind === 'video'
                            ? <video key={id} className="player" src={`/api/social/media/${id}/file`} controls playsInline preload="metadata" />
                            : <a key={id} href={`/api/social/media/${id}/file`} target="_blank" rel="noreferrer" aria-label={t('View {name}', { name: file.name })}><MediaThumb media={file} /></a>;
                        })}
                      </div>
                      <div>
                        <p className="row">{part.networks.map((n) => <PlatformBadge key={n} platform={n} />)}</p>
                        <p className="release-words">{part.text}</p>
                        {part.networks.includes('youtube') && <p className="muted">{t('YouTube title: {title}', { title: p.youTubeTitle })} {p.madeForKids === null ? '' : p.madeForKids ? t('Made for kids.') : t('Not made for kids.')}</p>}
                      </div>
                    </div>
                  ))}
                </article>
              );
            })}
            {c.state === 'waiting' && choices.map((network) => (
              <label key={network}>{t('{network} account', { network: PLATFORMS[network] })}
                <select value={c.posts.flatMap((p) => p.parts).find((p) => p.network === network)!.accountId} disabled={busy} onChange={(e) => void change(`/api/social/releases/${c.id}/account`, 'PUT', { network, accountId: Number(e.target.value) })}>
                  <option value={0} disabled>{t('Choose one')}</option>
                  {accounts.filter((a) => a.platform === network && a.canPublish).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            ))}
            {c.problems.map((p) => <p key={p} className="badge bad">{tm(p)}</p>)}
            {c.warnings.map((w) => <p key={w} className="muted">{tm(w)}</p>)}
            {open && (
              <p className="row">
                {c.state === 'waiting' && (
                  <button type="button" className="primary" disabled={busy || c.problems.length > 0} onClick={() => void change(`/api/social/releases/${c.id}/approve`, 'POST', { digest: c.digest })}>
                    {t('Approve all {count} posts', { count: c.posts.length })}
                  </button>
                )}
                <button type="button" className="danger" disabled={busy} onClick={() => {
                  if (confirm(t('Stop this campaign? Posts already on the calendar stay there.'))) void change(`/api/social/releases/${c.id}`, 'DELETE');
                }}>{t('Stop this campaign')}</button>
              </p>
            )}
          </section>
        );
      })}
    </>
  );
}
