import { CalendarDays, Plug, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SocialMedia, SocialPost, SocialStatus } from '../../../src/shared/social.ts';
import { api, useLoad } from '../api.ts';
import { Dialog, ErrorNote, PageHead, Tabs, useAction } from '../ui.tsx';
import { mayLeave } from '../unsaved.ts';
import { Calendar, type CalendarRun, type PlannedRepeat } from './SocialCalendar.tsx';
import type { Schedule } from './Schedules.tsx';
import { type ComposerDraft, Composer, newDraft } from './SocialComposer.tsx';
import { SocialMissed } from './SocialMissed.tsx';
import { YouTubeWaiting } from './YouTubeWaiting.tsx';
import { SocialMove } from './SocialMove.tsx';
import { SocialConnection } from './SocialConnection.tsx';
import { PostDetails } from './SocialDetails.tsx';
import { OutsideDetails, OutsideNote, useOutsidePosts } from './SocialOutside.tsx';
import { duration, fileSize, MediaThumb, PostRow } from './socialParts.tsx';
import { useUploader, UploadButton } from './SocialUpload.tsx';
import { t } from '../i18n.ts';

type Tab = 'calendar' | 'library' | 'connection';
const ATTENTION = ['held', 'failed', 'partial', 'unknown'];

export function Social({ action }: { action: string }) {
  const status = useLoad<SocialStatus>('/api/social');
  const media = useLoad<SocialMedia[]>('/api/social/media');
  const posts = useLoad<SocialPost[]>('/api/social/posts');
  const runs = useLoad<CalendarRun[]>('/api/runs');
  const repeats = useLoad<{ schedules: Schedule[] }>('/api/schedules');
  const planned: PlannedRepeat[] = (repeats.data?.schedules ?? []).flatMap((s) => s.upcoming.map((at) => ({ at, name: s.name, channel: s.channel })));
  const [tab, setTab] = useState<Tab>(action === 'library' || action === 'connection' ? action : 'calendar');
  const [draft, setDraft] = useState<ComposerDraft | null>(() => (action === 'new' ? newDraft() : null));
  const [open, setOpen] = useState<number | null>(null);
  const [done, setDone] = useState('');
  const outside = useOutsidePosts();
  const [openOutside, setOpenOutside] = useState<number | null>(null);

  // Posts move along by themselves, so keep looking.
  useEffect(() => {
    const timer = setInterval(() => void posts.reload(), 5000);
    return () => clearInterval(timer);
  }, [posts.reload]);

  const reload = () => {
    void posts.reload();
    void status.reload();
    void media.reload();
    void outside.load();
  };

  if (draft && status.data && media.data) {
    return (
      <Composer
        initial={draft} status={status.data} library={media.data} reloadLibrary={media.reload}
        onBack={(message) => {
          setDraft(null);
          setDone(message ?? '');
          setTab('calendar');
          if (action === 'new') history.replaceState(null, '', '#/social');
          reload();
        }}
      />
    );
  }

  const accounts = status.data?.accounts ?? [];
  const attention = (posts.data ?? []).filter((p) => ATTENTION.includes(p.state));
  const opened = posts.data?.find((p) => p.id === open);
  const openedOutside = outside.data?.posts.find((p) => p.ids[0] === openOutside);

  return (
    <>
      <PageHead title={t('Social')} subtitle={t('Plan posts with pictures and video for all your accounts.')}>
        <button className="primary" onClick={() => { setDone(''); setDraft(newDraft()); }}><Plus aria-hidden="true" />{t('New post')}</button>
      </PageHead>
      <ErrorNote>{status.error || posts.error || media.error}</ErrorNote>
      {done && <div className="notice good" role="status">{done}</div>}
      {status.data && !status.data.connected && !status.data.meta.connected && !status.data.meta.instagram.connected && !status.data.x.connected && !status.data.youtube.connected && !status.data.tiktok.connected && tab !== 'connection' && (
        <div className="card banner">
          <Plug aria-hidden="true" />
          <div>
            <strong>{t('Connect your social accounts')}</strong>
            <p className="muted">{t('Shoutfetti posts through your SmartPost account. Until you connect it, you can plan drafts and collect pictures and videos.')}</p>
          </div>
          <button className="primary" onClick={() => setTab('connection')}>{t('Connect SmartPost')}</button>
        </div>
      )}
      <Tabs
        label={t('Show')} value={tab} onChange={(next) => { if (mayLeave()) setTab(next); }}
        options={[['calendar', t('Calendar')], ['library', t('Pictures and video')], ['connection', t('Accounts')]]}
      />
      {tab === 'calendar' && (
        <>
          <SocialMissed accounts={accounts} reload={reload} />
          {attention.length > 0 && (
            <section className="card attention">
              <h2>{t('Posts that need you')}</h2>
              <ul className="list">
                {attention.map((p) => <li key={p.id}><PostRow post={p} accounts={accounts} media={media.data ?? []} onOpen={() => setOpen(p.id)} /></li>)}
              </ul>
            </section>
          )}
          {status.data?.connected && <OutsideNote outside={outside} />}
          <Calendar
            posts={(posts.data ?? []).filter((p) => p.state !== 'cancelled')} accounts={accounts} media={media.data ?? []}
            outside={status.data?.connected ? outside.data?.posts ?? [] : []} onOpenOutside={setOpenOutside}
            runs={runs.data ?? []} planned={planned} onOpenRun={() => { location.hash = '#/history'; }}
            onPlan={(channel, at) => { location.hash = `#/messages/${channel === 'email' ? 'email' : 'text'}@${at}`; }}
            onOpen={setOpen} onDay={(at) => { setDone(''); setDraft(newDraft(at)); }}
          />
        </>
      )}
      {tab === 'library' && <Library media={media.data} reload={media.reload} used={status.data?.storageBytes ?? 0} />}
      {tab === 'connection' && status.data && <SocialConnection status={status.data} reload={reload} />}
      {tab === 'connection' && <YouTubeWaiting />}
      {tab === 'connection' && status.data?.connected && status.data.accounts.some((a) => a.source && a.source !== 'smartpost') && <SocialMove reload={reload} />}
      {openedOutside && (
        <OutsideDetails
          post={openedOutside} onClose={() => setOpenOutside(null)} onChanged={reload}
          onEdit={(next) => { setOpenOutside(null); setDone(''); void media.reload().then(() => setDraft(next)); }}
        />
      )}
      {opened && (
        <PostDetails
          post={opened} accounts={accounts} media={media.data ?? []} onClose={() => setOpen(null)} onChanged={reload}
          onEdit={(next) => { setOpen(null); setDone(''); setDraft(next); }}
        />
      )}
    </>
  );
}

function Library({ media, reload, used }: { media: SocialMedia[] | null; reload: () => Promise<void>; used: number }) {
  const uploader = useUploader(() => void reload());
  const { run, busy, error } = useAction();
  const [viewing, setViewing] = useState<SocialMedia | null>(null);
  return (
    <div className="card">
      <div className="row between">
        <h2>{t('Pictures and video')}</h2>
        <UploadButton uploader={uploader}><Upload aria-hidden="true" />{t('Add pictures or video')}</UploadButton>
      </div>
      <ErrorNote>{error || uploader.error}</ErrorNote>
      <p className="muted">{t('Videos up to 500 MB and 5 minutes (MP4, MOV or WebM). Pictures up to 40 MB. They stay on this computer until a post that uses them is sent to SmartPost, and backups do not include them.')}</p>
      {used > 0 && <p className="muted">{t('Using {size} on this computer.', { size: fileSize(used) })}</p>}
      {media?.length === 0 && <div className="empty"><CalendarDays aria-hidden="true" /><p>{t('Nothing here yet.')}</p></div>}
      <ul className="media-grid">
        {media?.map((m) => (
          <li key={m.id}>
            <button type="button" className="media-open" onClick={() => setViewing(m)} aria-label={t('View {name}', { name: m.name })}>
              <MediaThumb media={m} />
            </button>
            <span className="media-name">{m.name}</span>
            <span className="row between">
              <span className="muted">{m.duration ? duration(m.duration) : `${m.width}×${m.height}`} · {fileSize(m.size)}</span>
              <button
                type="button" className="icon-button danger" disabled={busy} aria-label={t('Delete {name}?', { name: m.name })}
                onClick={() => run(async () => {
                  if (!confirm(t('Delete {name}?', { name: m.name }))) return;
                  await api(`/api/social/media/${m.id}`, 'DELETE');
                  await reload();
                })}
              ><Trash2 aria-hidden="true" /></button>
            </span>
          </li>
        ))}
      </ul>
      {viewing && (
        <Dialog title={viewing.name} onClose={() => setViewing(null)}>
          {viewing.kind === 'video'
            ? <video className="player" src={`/api/social/media/${viewing.id}/file`} controls playsInline />
            : <img className="player" src={`/api/social/media/${viewing.id}/file`} alt={viewing.name} />}
        </Dialog>
      )}
    </div>
  );
}
