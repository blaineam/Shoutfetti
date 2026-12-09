import { ArrowLeft, Palette, TriangleAlert, Upload, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Flyer } from '../../../src/shared/flyer.ts';
import { type Destination, type PostCheck, placeOf, type SocialAccount, type SocialMedia, type SocialPost, type SocialStatus } from '../../../src/shared/social.ts';
import { api, message, useLoad } from '../api.ts';
import { Dialog, ErrorNote, useAction } from '../ui.tsx';
import { mayLeave, useUnsaved } from '../unsaved.ts';
import { duration, MediaThumb, mediaUrl, PlatformBadge, platformName } from './socialParts.tsx';
import { UploadButton, useUploader } from './SocialUpload.tsx';
import { formatDate, msg, t, tm } from '../i18n.ts';

export interface ComposerDraft {
  /** The saved draft being edited, if any. */
  id: number | null;
  content: string;
  media: number[];
  destinations: Destination[];
  /** As a date-and-time box holds it, in this device's time. */
  when: string;
  /** The post in SmartPost being changed. */
  replaces?: number;
  /** Made in SmartPost, so some of its settings could not be read. */
  fromSmartPost?: boolean;
}

export function toLocalInput(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

function tomorrowMorning(): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 10).getTime();
}

export const newDraft = (at?: number): ComposerDraft => ({
  id: null, content: '', media: [], destinations: [],
  // A day clicked on the calendar may already be past 10:00 if it is today.
  when: toLocalInput(at && at > Date.now() + 15 * 60_000 ? at : at ? Date.now() + 3600_000 : tomorrowMorning()),
});

export const fromPost = (post: SocialPost, id: number | null): ComposerDraft => ({
  id, content: post.content, media: post.media, destinations: post.destinations,
  when: toLocalInput(post.scheduledAt > Date.now() ? post.scheduledAt : tomorrowMorning()),
});

interface PlanRow { row: number; action: string; reason: string; warnings: string[] }

export function Composer({ initial, status, library, reloadLibrary, onBack }: {
  initial: ComposerDraft; status: SocialStatus; library: SocialMedia[]; reloadLibrary: () => Promise<void>; onBack: (message?: string) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(JSON.stringify(initial));
  const [check, setCheck] = useState<PostCheck | null>(null);
  const [checkError, setCheckError] = useState('');
  const [plan, setPlan] = useState<{ planId: string; rows: PlanRow[] } | null>(null);
  const [picking, setPicking] = useState<'library' | 'flyer' | null>(null);
  const [previewOf, setPreviewOf] = useState<number | null>(null);
  const [shortened, setShortened] = useState('');
  const { run, busy, error } = useAction();
  const dirty = JSON.stringify(draft) !== saved;
  const [filledIn, setFilledIn] = useState(false);
  useUnsaved(dirty);

  const scheduledAt = new Date(draft.when).getTime() || 0;
  const body = { content: draft.content, media: draft.media, destinations: draft.destinations, scheduledAt, replaces: draft.replaces };
  const key = JSON.stringify(body);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api<PostCheck>('/api/social/check', 'POST', body).then(
        (c) => { if (current) { setCheck(c); setCheckError(''); } },
        (e) => { if (current) { setCheck(null); setCheckError(message(e)); } },
      );
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [key]);

  const addMedia = (id: number) => setDraft((d) => (d.media.includes(id) ? d : { ...d, media: [...d.media, id] }));
  const uploader = useUploader((m) => { addMedia(m.id); void reloadLibrary(); });
  const files = draft.media.flatMap((id) => library.find((m) => m.id === id) ?? []);
  const chosen = draft.destinations.flatMap((d) => status.accounts.find((a) => a.id === d.accountId) ?? []);
  const toggle = (account: SocialAccount, on: boolean) => setDraft((d) => ({
    ...d, destinations: on ? [...d.destinations, { accountId: account.id }] : d.destinations.filter((x) => x.accountId !== account.id),
  }));
  const change = (accountId: number, more: Partial<Destination>) => setDraft((d) => ({
    ...d, destinations: d.destinations.map((x) => (x.accountId === accountId ? { ...x, ...more } : x)),
  }));

  const saveDraft = () => run(async () => {
    const result = await api<SocialPost>(draft.id ? `/api/social/drafts/${draft.id}` : '/api/social/drafts', draft.id ? 'PUT' : 'POST', body);
    const next = { ...draft, id: result.id };
    setDraft(next);
    setSaved(JSON.stringify(next));
  });
  const review = () => run(async () => {
    setFilledIn(false);
    setPlan(await api('/api/social/plan', 'POST', { posts: [body] }));
  });
  const schedule = () => run(async () => {
    try {
      const result = await api<{ rows: PlanRow[] }>('/api/social/apply', 'POST', { planId: plan!.planId, draftId: draft.id });
      if (result.rows[0]?.action !== 'done') throw new Error(result.rows[0]?.reason);
      setSaved(JSON.stringify(draft));
      onBack(draft.replaces
        ? t('Your change is on its way to SmartPost. Follow it on the calendar.')
        : t('Scheduled for {when}. Follow it on the calendar.', { when: formatDate(scheduledAt) }));
    } finally {
      setPlan(null);
    }
  });

  const general = check?.problems.filter((p) => p.accountId === null) ?? [];
  const shownAccount = chosen.find((a) => a.id === previewOf) ?? chosen[0];
  const caption = draft.destinations.find((d) => d.accountId === shownAccount?.id)?.caption?.trim() || draft.content;

  return (
    <>
      <div className="row between" style={{ marginBottom: '1rem' }}>
        <button onClick={() => { if (mayLeave()) onBack(); }}><ArrowLeft aria-hidden="true" />{t('Back to Social')}</button>
        <h1>{draft.replaces ? t('Edit scheduled post') : draft.id ? t('Edit draft') : t('New post')}</h1>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {draft.replaces && <div className="notice">{t('The post in SmartPost stays as it is until your change arrives there.')}</div>}
      {draft.fromSmartPost && (
        <div className="notice warn">
          <p>{t('SmartPost does not tell Shoutfetti all of this post’s settings. Fill them in again for each account: different words, Story, YouTube title, category, privacy and made for kids, TikTok privacy, and the Pin link.')}</p>
          <p>{t('Anything left empty is reset. So are settings Shoutfetti does not have, such as TikTok comment, duet and stitch choices.')}</p>
        </div>
      )}
      <div className="compose">
        <div>
          <div className="card">
            <h2>{t('What to post')}</h2>
            <label>{t('Words')}<textarea rows={5} maxLength={5000} value={draft.content} onChange={(e) => { setDraft({ ...draft, content: e.target.value }); setShortened(''); }} /></label>
            {/https?:\/\//.test(draft.content) && (
              <p className="row">
                <button type="button" onClick={() => void run(async () => {
                  const result = await api<{ text: string; changed: unknown[]; saved: number }>('/api/links/shorten', 'POST', { text: draft.content });
                  setDraft((d) => ({ ...d, content: result.text }));
                  setShortened(result.changed.length ? t('{count} link(s) made shorter, saving {saved} characters.', { count: result.changed.length, saved: result.saved }) : t('Nothing to shorten: the links here are short already, or your public address is not set up.'));
                })}>{t('Make the links short')}</button>
                {shortened && <span className="muted" role="status">{shortened}</span>}
              </p>
            )}
            <p className="muted count-line">{t('Characters: {count}', { count: [...draft.content].length })}</p>
            {files.length > 0 && (
              <ul className="attached">
                {files.map((m) => (
                  <li key={m.id}>
                    <MediaThumb media={m} />
                    <span className="muted">{m.duration ? duration(m.duration) : `${m.width}×${m.height}`}</span>
                    <button type="button" className="icon-button" aria-label={t('Remove {name}', { name: m.name })} onClick={() => setDraft({ ...draft, media: draft.media.filter((x) => x !== m.id) })}><X aria-hidden="true" /></button>
                  </li>
                ))}
              </ul>
            )}
            <ErrorNote>{uploader.error}</ErrorNote>
            <div className="row">
              <UploadButton uploader={uploader}><Upload aria-hidden="true" />{t('Add pictures or video')}</UploadButton>
              <button type="button" onClick={() => setPicking('library')}>{t('From my library')}</button>
              <button type="button" onClick={() => setPicking('flyer')}><Palette aria-hidden="true" />{t('Use a flyer')}</button>
            </div>
          </div>
          <div className="card">
            <h2>{t('Where to post')}</h2>
            {status.accounts.length === 0 && <p className="muted">{t('No accounts yet.')} <a href="#/social/connection" onClick={(e) => { if (!mayLeave()) e.preventDefault(); }}>{t('Connect an account')}</a></p>}
            {new Set(status.accounts.map(placeOf)).size > 1 && <p className="muted">{t('A post uses accounts from one place: SmartPost, or Facebook and Instagram connected directly. Make a second post for the other.')}</p>}
            <div className="account-grid">
              {status.accounts.map((a) => {
                const on = draft.destinations.some((d) => d.accountId === a.id);
                // Once an account is chosen, only accounts from the same place can join it.
                const other = !on && chosen.length > 0 && placeOf(chosen[0]!) !== placeOf(a);
                return (
                  <label key={a.id} className={`account${on ? ' on' : ''}`}>
                    <input type="checkbox" checked={on} disabled={other} onChange={(e) => toggle(a, e.target.checked)} />
                    <PlatformBadge platform={a.platform} />
                    <span><strong>{a.name}</strong>{a.beta && <> <span className="badge">{t('Beta')}</span></>}<span className="muted">{platformName(a.platform)}{a.source && a.source !== 'smartpost' ? ` · ${t('direct')}` : ''}</span></span>
                  </label>
                );
              })}
            </div>
            {chosen.map((a) => (
              <AccountOptions
                key={a.id} account={a} value={draft.destinations.find((d) => d.accountId === a.id)!} onChange={(more) => change(a.id, more)}
                check={check}
              />
            ))}
          </div>
          <div className="card">
            <h2>{t('When')}</h2>
            <label>{t('Date and time on this device')}<input type="datetime-local" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} /></label>
          </div>
        </div>
        <aside>
          <div className="card">
            <h2>{t('Preview')}</h2>
            {chosen.length > 1 && (
              <div className="row preview-pick" role="group" aria-label={t('Preview for')}>
                {chosen.map((a) => (
                  <button key={a.id} type="button" aria-pressed={a.id === shownAccount?.id} aria-label={`${platformName(a.platform)}: ${a.name}`} onClick={() => setPreviewOf(a.id)}>
                    <PlatformBadge platform={a.platform} />
                  </button>
                ))}
              </div>
            )}
            <div className="mock">
              <div className="person">
                {shownAccount && <PlatformBadge platform={shownAccount.platform} />}
                <strong>{shownAccount?.name ?? t('Your account')}</strong>
              </div>
              {caption && <p className="post-body" data-testid="post-preview">{caption}</p>}
              {files.length > 0 && (
                <div className={`mock-media${files.length > 1 ? ' many' : ''}`}>
                  {files.slice(0, 4).map((m) => (m.kind === 'video'
                    ? <video key={m.id} src={mediaUrl(m.id)} controls playsInline preload="metadata" />
                    : <img key={m.id} src={mediaUrl(m.id)} alt={m.name} />))}
                </div>
              )}
              {!caption && files.length === 0 && <p className="muted">{t('Your words, pictures and video will show here.')}</p>}
            </div>
            <p className="muted">{t('This is a guide. Each network lays posts out in its own way.')}</p>
          </div>
          <div className="card">
            <ErrorNote>{checkError}</ErrorNote>
            {general.map((p) => <p key={p.message} className="issue bad"><TriangleAlert aria-hidden="true" />{tm(p.message)}</p>)}
            {check && check.problems.length > general.length && <p className="issue bad"><TriangleAlert aria-hidden="true" />{t('Some accounts need changes, shown under each one.')}</p>}
            {check && check.problems.length === 0 && <p className="badge good">{t('Ready to schedule')}</p>}
            {!status.live && <p className="muted">{draft.replaces ? t('Social posting is off. Switch it on under Accounts to send a change.') : t('Social posting is off, so this can only be saved as a draft.')}</p>}
            <div className="row">
              {!draft.replaces && <button disabled={busy || !scheduledAt} onClick={saveDraft}>{dirty || !draft.id ? t('Save draft') : t('Saved')}</button>}
              <button className="primary" disabled={busy || !status.live || !check || check.problems.length > 0} onClick={review}>{draft.replaces ? t('Review change') : t('Review and schedule')}</button>
            </div>
          </div>
        </aside>
      </div>
      {picking === 'library' && (
        <Dialog title={t('From my library')} onClose={() => setPicking(null)}>
          {library.length === 0 && <p className="muted">{t('Nothing here yet.')}</p>}
          <ul className="media-grid">
            {library.map((m) => (
              <li key={m.id}>
                <button type="button" className="media-open" onClick={() => { addMedia(m.id); setPicking(null); }}><MediaThumb media={m} /><span className="media-name">{m.name}</span></button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      {picking === 'flyer' && <FlyerPicker onClose={() => setPicking(null)} onAdded={async (m) => { await reloadLibrary(); addMedia(m.id); setPicking(null); }} />}
      {plan && (
        <Dialog title={t('Check and schedule')} onClose={() => setPlan(null)}>
          <p><strong>{formatDate(scheduledAt)}</strong></p>
          <ul className="list">
            {chosen.map((a) => <li key={a.id} className="person"><PlatformBadge platform={a.platform} />{a.name}</li>)}
          </ul>
          {plan.rows[0]?.warnings.map((w) => <p key={w} className="issue warn"><TriangleAlert aria-hidden="true" />{tm(w)}</p>)}
          {plan.rows[0]?.action !== 'schedule' && <div className="notice bad">{tm(plan.rows[0]?.reason ?? '')}</div>}
          <p className="notice bad">{t('This publishes real posts at that time.')}</p>
          {draft.fromSmartPost && (
            <label className="check"><input type="checkbox" checked={filledIn} onChange={(e) => setFilledIn(e.target.checked)} />{' '}{t('I filled in every setting this post needs')}</label>
          )}
          <button className="primary" disabled={busy || plan.rows[0]?.action !== 'schedule' || (draft.fromSmartPost && !filledIn)} onClick={schedule}>
            {draft.replaces ? t('Replace in SmartPost') : t('Schedule post')}
          </button>
        </Dialog>
      )}
    </>
  );
}

/** YouTube's own category numbers, as the API takes them. */
const YOUTUBE_CATEGORIES: Array<[number, string]> = [
  [22, msg('People & Blogs')], [1, msg('Film & Animation')], [2, msg('Autos & Vehicles')], [10, msg('Music')], [15, msg('Pets & Animals')], [17, msg('Sports')],
  [19, msg('Travel & Events')], [20, msg('Gaming')], [23, msg('Comedy')], [24, msg('Entertainment')], [25, msg('News & Politics')], [26, msg('How-to & Style')],
  [27, msg('Education')], [28, msg('Science & Technology')], [29, msg('Nonprofits & Activism')],
];

/** Choices that only one account needs. */
function AccountOptions({ account, value, onChange, check }: {
  account: SocialAccount; value: Destination; onChange: (more: Partial<Destination>) => void; check: PostCheck | null;
}) {
  const problems = check?.problems.filter((p) => p.accountId === account.id) ?? [];
  const warnings = check?.warnings.filter((p) => p.accountId === account.id) ?? [];
  const numberBox = (field: 'youTubeCategory' | 'youTubePrivacy' | 'tikTokPrivacy', label: string) => (
    <label>{label}<input type="number" min={0} inputMode="numeric" value={value[field] ?? ''} onChange={(e) => onChange({ [field]: e.target.value === '' ? null : Number(e.target.value) })} /></label>
  );
  const direct = account.source === 'youtube';
  const directTikTok = account.source === 'tiktok';
  const needs = !direct && !directTikTok && (account.platform === 'youtube' || account.platform === 'tiktok');
  return (
    <section className="account-options" aria-label={`${platformName(account.platform)}: ${account.name}`}>
      <p className="person"><PlatformBadge platform={account.platform} /><strong>{platformName(account.platform)}</strong><span className="muted">{account.name}</span>{account.beta && <span className="badge">{t('Beta')}</span>}</p>
      {problems.map((p) => <p key={p.message} className="issue bad"><TriangleAlert aria-hidden="true" />{tm(p.message)}</p>)}
      {warnings.map((p) => <p key={p.message} className="issue warn"><TriangleAlert aria-hidden="true" />{tm(p.message)}</p>)}
      <div className="grid">
        {direct && (
          <>
            <label>{t('Video title')}<input maxLength={100} value={value.youTubeTitle ?? ''} onChange={(e) => onChange({ youTubeTitle: e.target.value })} /></label>
            <label>{t('Category')}
              <select value={value.youTubeCategory ?? 22} onChange={(e) => onChange({ youTubeCategory: Number(e.target.value) })}>
                {YOUTUBE_CATEGORIES.map(([id, name]) => <option key={id} value={id}>{tm(name)}</option>)}
              </select>
            </label>
            <label>{t('Made for kids?')}
              <select value={value.youTubeMadeForKids === true ? 'yes' : value.youTubeMadeForKids === false ? 'no' : ''}
                onChange={(e) => onChange({ youTubeMadeForKids: e.target.value === '' ? null : e.target.value === 'yes' })}>
                <option value="">{t('Not answered')}</option>
                <option value="no">{t('No')}</option>
                <option value="yes">{t('Yes')}</option>
              </select>
            </label>
          </>
        )}
        {!direct && account.platform === 'youtube' && (
          <>
            <label>{t('Video title')}<input maxLength={100} value={value.youTubeTitle ?? ''} onChange={(e) => onChange({ youTubeTitle: e.target.value })} /></label>
            {numberBox('youTubeCategory', t('Category number'))}
            {numberBox('youTubePrivacy', t('Privacy number (optional)'))}
            <label>{t('Made for kids?')}
              <select value={value.youTubeMadeForKids === true ? 'yes' : value.youTubeMadeForKids === false ? 'no' : ''}
                onChange={(e) => onChange({ youTubeMadeForKids: e.target.value === '' ? null : e.target.value === 'yes' })}>
                <option value="">{t('Not answered')}</option>
                <option value="no">{t('No')}</option>
                <option value="yes">{t('Yes')}</option>
              </select>
            </label>
          </>
        )}
        {directTikTok && (
          <>
            <label>{t('How to post it')}
              <select value={value.tikTokMode ?? 'draft'} onChange={(e) => onChange({ tikTokMode: e.target.value === 'direct' ? 'direct' : 'draft' })}>
                <option value="draft">{t('Send to my TikTok drafts, and I tap Post in TikTok')}</option>
                <option value="direct">{t('Post it directly')}</option>
              </select>
            </label>
            {value.tikTokMode === 'direct' && (
              <label>{t('Who can watch this video?')}
                <select value={value.tikTokVisibility ?? ''} onChange={(e) => onChange({ tikTokVisibility: e.target.value })}>
                  <option value="">{t('Choose one')}</option>
                  <option value="PUBLIC_TO_EVERYONE">{t('Everyone')}</option>
                  <option value="MUTUAL_FOLLOW_FRIENDS">{t('Friends')}</option>
                  <option value="FOLLOWER_OF_CREATOR">{t('Followers')}</option>
                  <option value="SELF_ONLY">{t('Only me')}</option>
                </select>
              </label>
            )}
          </>
        )}
        {!directTikTok && account.platform === 'tiktok' && numberBox('tikTokPrivacy', t('Privacy number'))}
        {account.platform === 'pinterest' && <label>{t('Link for the Pin (optional)')}<input type="url" value={value.pinterestUrl ?? ''} onChange={(e) => onChange({ pinterestUrl: e.target.value })} /></label>}
      </div>
      {needs && <p className="muted">{t('SmartPost asks for these numbers but does not document what they mean. Ask SmartPost, and check your first post.')}</p>}
      {directTikTok && value.tikTokMode === 'direct' && (
        <>
          <p className="row">
            <label className="check"><input type="checkbox" checked={Boolean(value.tikTokComments)} onChange={(e) => onChange({ tikTokComments: e.target.checked })} />{t('Allow comments')}</label>
            <label className="check"><input type="checkbox" checked={Boolean(value.tikTokDuet)} onChange={(e) => onChange({ tikTokDuet: e.target.checked })} />{t('Allow Duet')}</label>
            <label className="check"><input type="checkbox" checked={Boolean(value.tikTokStitch)} onChange={(e) => onChange({ tikTokStitch: e.target.checked })} />{t('Allow Stitch')}</label>
          </p>
          <label className="check"><input type="checkbox" checked={Boolean(value.tikTokOwnBrand)} onChange={(e) => onChange({ tikTokOwnBrand: e.target.checked })} />{t('This video promotes my own business')}</label>
          <p className="muted">{t('By posting, you agree to TikTok’s Music Usage Confirmation.')}</p>
        </>
      )}
      {direct && (
        <label className="check"><input type="checkbox" checked={Boolean(value.youTubeShort)} onChange={(e) => onChange({ youTubeShort: e.target.checked })} />{t('Make this a Short')}</label>
      )}
      {(account.platform === 'instagram' || account.platform === 'facebook') && (
        <label className="check"><input type="checkbox" checked={Boolean(value.isStory)} onChange={(e) => onChange({ isStory: e.target.checked })} />{t('Post as a Story')}</label>
      )}
      <details open={Boolean(value.caption)}>
        <summary>{t('Different words for this account')}</summary>
        <label><span className="visually-hidden">{t('Different words for this account')}</span><textarea rows={3} maxLength={5000} value={value.caption ?? ''} onChange={(e) => onChange({ caption: e.target.value })} /></label>
      </details>
    </section>
  );
}

function FlyerPicker({ onAdded, onClose }: { onAdded: (media: SocialMedia) => Promise<void>; onClose: () => void }) {
  const flyers = useLoad<Flyer[]>('/api/flyers');
  const { run, busy, error } = useAction();
  return (
    <Dialog title={t('Use a flyer')} onClose={onClose}>
      <p className="muted">{t('A post is seen by everyone, so personal details in the flyer show their fallback words.')}</p>
      <ErrorNote>{flyers.error || error}</ErrorNote>
      {flyers.data?.length === 0 && <p>{t('No flyers yet.')} <a href="#/flyers">{t('Flyers')}</a></p>}
      <div className="thumbs">
        {flyers.data?.map((f) => (
          <button key={f.id} disabled={busy} onClick={() => run(async () => onAdded(await api<SocialMedia>('/api/social/media/from-flyer', 'POST', { flyerId: f.id })))}>
            <img src={`/api/flyers/${f.id}/image.jpg?size=preview&v=${encodeURIComponent(f.updatedAt)}`} alt="" loading="lazy" />
            <span>{f.name}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
