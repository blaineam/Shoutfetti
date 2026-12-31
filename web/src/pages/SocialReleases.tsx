// Release campaigns: the posts for a new version of an app, looked at together and approved with one press.
import { Megaphone } from 'lucide-react';
import { useEffect } from 'react';
import { PLATFORMS, type Platform, type ReleaseCampaign, type ReleasePart, type SocialAccount, type SocialMedia } from '../../../src/shared/social.ts';
import { api, useLoad } from '../api.ts';
import { EmptyState, ErrorNote, useAction } from '../ui.tsx';
import { MediaThumb, PlatformBadge } from './socialParts.tsx';
import { formatDate, t, tm } from '../i18n.ts';

const PLACES: Record<string, string> = { ios: 'iPhone, iPad', mac: 'Mac', tv: 'Apple TV', watch: 'Apple Watch', vision: 'Vision Pro', android: 'Android', windows: 'Windows', linux: 'Linux', web: 'Web', page: 'Web page' };
const place = (name: string) => PLACES[name] ?? name;
const STATES: Record<ReleaseCampaign['state'], () => string> = {
  waiting: () => t('Waiting for your yes'), approved: () => t('Approved'), done: () => t('Finished'), cancelled: () => t('Cancelled'),
};

/** Every different clip or set of pictures once, and every different text once, each with the networks it goes to. */
function once<K>(parts: ReleasePart[], pick: (part: ReleasePart) => K): Array<{ value: K; networks: Platform[] }> {
  const groups = new Map<string, { value: K; networks: Platform[] }>();
  for (const part of parts) {
    const value = pick(part);
    const key = JSON.stringify(value);
    const group = groups.get(key);
    if (group) { if (!group.networks.includes(part.network)) group.networks.push(part.network); } else groups.set(key, { value, networks: [part.network] });
  }
  return [...groups.values()];
}
const Badges = ({ networks }: { networks: Platform[] }) => <p className="row">{networks.map((n) => <PlatformBadge key={n} platform={n} />)}</p>;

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
        // A campaign can go to every account of a network. Then it says which, instead of asking.
        const every = [...new Set(c.posts.flatMap((p) => p.parts.filter((x) => p.parts.some((y) => y !== x && y.network === x.network)).map((x) => x.network)))];
        // Otherwise a network with several accounts needs a choice, once for the whole campaign.
        const choices = [...new Set(c.posts.flatMap((p) => p.parts).filter((p) => accounts.filter((a) => a.platform === p.network && a.canPublish).length > 1).map((p) => p.network))].filter((n) => !every.includes(n));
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
              // The fullest version first: it says everything the shorter ones do.
              const texts = once(p.parts, (part) => part.text).sort((a, b) => b.networks.length - a.networks.length || b.value.length - a.value.length);
              return (
                <article key={p.key} className="release-post">
                  <h3>{p.name}</h3>
                  <p className="muted">
                    {made?.at ? t('On the calendar for {when}', { when: formatDate(made.at) }) : made ? tm(made.note)
                      : p.afterDays === 0 ? t('Goes out once it is on: {platforms}', { platforms: p.platforms.map(place).join(', ') })
                        : t('Goes out {days} days after it is on: {platforms}', { days: p.afterDays, platforms: p.platforms.map(place).join(', ') })}
                  </p>
                  <div className="release-media">
                    {once(p.parts, (part) => part.media).map(({ value, networks }) => (
                      <div key={value.join()} className="release-set">
                        <div className="release-files">
                          {value.map((id) => {
                            const file = media.find((m) => m.id === id);
                            if (!file) return <span key={id} className="badge bad">{t('A file is missing')}</span>;
                            return file.kind === 'video'
                              ? <video key={id} className="player" src={`/api/social/media/${id}/file#t=0.1`} controls playsInline preload="metadata" />
                              : <a key={id} href={`/api/social/media/${id}/file`} target="_blank" rel="noreferrer" aria-label={t('View {name}', { name: file.name })}><MediaThumb media={file} /></a>;
                          })}
                        </div>
                        <Badges networks={networks} />
                      </div>
                    ))}
                  </div>
                  <p className="release-words">{texts[0]!.value}</p>
                  {p.parts.some((part) => part.network === 'youtube') && <p className="muted">{t('YouTube title: {title}', { title: p.youTubeTitle })} {p.madeForKids !== null && <><br />{p.madeForKids ? t('Made for kids.') : t('Not made for kids.')}</>}</p>}
                  {texts.length > 1 && (
                    <details>
                      <summary>{t('The words on each network')}</summary>
                      {texts.map(({ value, networks }) => <div key={networks.join()} className="release-text"><Badges networks={networks} /><p className="release-words">{value}</p></div>)}
                    </details>
                  )}
                </article>
              );
            })}
            {every.map((network) => (
              <p key={network} className="muted">{PLATFORMS[network]}: {[...new Set(c.posts.flatMap((p) => p.parts).filter((x) => x.network === network).map((x) => accounts.find((a) => a.id === x.accountId)?.name ?? ''))].filter(Boolean).join(', ')}</p>
            ))}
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
