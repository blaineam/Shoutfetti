// Posts made in SmartPost itself.
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { OutsidePost, OutsidePosts, SocialDraft } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { Dialog, ErrorNote, useAction } from '../ui.tsx';
import { type ComposerDraft, toLocalInput } from './SocialComposer.tsx';
import { PlatformBadge, platformName, StateBadge } from './socialParts.tsx';
import { formatDate, t } from '../i18n.ts';

/** The server decides whether it is time to ask SmartPost again, so asking it often costs nothing. */
export function useOutsidePosts() {
  const [data, setData] = useState<OutsidePosts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (force = false) => {
    setBusy(true);
    try {
      setData(await api<OutsidePosts>(`/api/social/outside${force ? '?refresh=1' : ''}`));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
    // Only while someone is looking.
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load]);
  return { data, busy, error, load };
}

export function OutsideNote({ outside }: { outside: ReturnType<typeof useOutsidePosts> }) {
  const { data, busy, error, load } = outside;
  return (
    <>
      <ErrorNote>{error || data?.problem || ''}</ErrorNote>
      <div className="row between outside-note">
        <span className="muted">
          {data?.checkedAt
            ? t('Posts made in SmartPost have a dotted edge. Last checked {time}.', { time: formatDate(data.checkedAt) })
            : busy ? t('Reading your posts from SmartPost…') : t('Your posts from SmartPost are not loaded yet.')}
          {data?.olderLeftOut && ` ${t('Some older published posts are left out.')}`}
        </span>
        <button type="button" disabled={busy} onClick={() => void load(true)}><RefreshCw aria-hidden="true" />{t('Check SmartPost now')}</button>
      </div>
    </>
  );
}

export function OutsideDetails({ post, onClose, onEdit, onChanged }: {
  post: OutsidePost; onClose: () => void; onEdit: (draft: ComposerDraft) => void; onChanged: () => void;
}) {
  const { run, busy, error } = useAction();
  const [copying, setCopying] = useState<number | null>(null);
  // SmartPost may keep one post per account; each is changed on its own.
  const parts = post.ids.map((id) => ({ id, to: post.destinations.filter((d) => d.postId === id) }));
  const open = parts.filter((p) => p.to.every((d) => d.status === 'scheduled') && post.scheduledAt > Date.now());
  const edit = (id: number) => run(async () => {
    setCopying(id);
    try {
      const draft = await api<SocialDraft>(`/api/social/outside/${id}/edit`, 'POST', {});
      onEdit({
        id: null, content: draft.content, media: draft.media, destinations: draft.destinations,
        when: toLocalInput(draft.scheduledAt), replaces: id, fromSmartPost: true,
      });
    } finally {
      setCopying(null);
    }
  });
  return (
    <Dialog title={t('Made in SmartPost')} onClose={onClose}>
      <p className="row"><StateBadge state={post.state} /><span className="muted">{formatDate(post.scheduledAt)}</span></p>
      <ErrorNote>{error}</ErrorNote>
      <p className="post-body">{post.content || t('(no words)')}</p>
      {post.media.map((m) => <RemoteMedia key={m.path} media={m} />)}
      <ul className="list">
        {post.destinations.map((d, i) => (
          <li key={i} className="row between">
            <span className="row"><PlatformBadge platform={d.platform} />{d.name || platformName(d.platform)}</span>
            <span className="row">
              {d.status === 'published' && <span className="badge good">{t('Published')}</span>}
              {d.status === 'failed' && <span className="badge bad">{t('Failed')}{d.error && `: ${d.error}`}</span>}
              {d.url && <a href={d.url} target="_blank" rel="noreferrer noopener">{t('Open')} <ExternalLink aria-hidden="true" className="inline-icon" /></a>}
            </span>
          </li>
        ))}
      </ul>
      {open.map((part) => (
        <p key={part.id} className="row">
          {parts.length > 1 && <span className="platforms">{part.to.map((d) => <PlatformBadge key={d.accountId} platform={d.platform} />)}</span>}
          <button className="primary" disabled={busy} onClick={() => edit(part.id)}>{t('Edit post')}</button>
          <button className="danger" disabled={busy} onClick={() => {
            if (!confirm(t('Cancel this post? It will be removed from SmartPost.'))) return;
            void run(async () => {
              await api(`/api/social/outside/${part.id}`, 'DELETE');
              onChanged();
              onClose();
            });
          }}>{t('Cancel post')}</button>
        </p>
      ))}
      {copying !== null && <p className="muted" role="status">{t('Copying the files from SmartPost. A video can take a minute.')}</p>}
    </Dialog>
  );
}

/**
 * A file SmartPost holds. If its address does not say what it is, one byte is asked for first and the answer says what it is, so a
 * video is never downloaded whole just to find out it is not a picture.
 */
function RemoteMedia({ media }: { media: OutsidePost['media'][number] }) {
  const [kind, setKind] = useState<'image' | 'video' | 'unknown'>(media.kind);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (media.kind !== 'unknown') return;
    let current = true;
    fetch(media.path, { headers: { range: 'bytes=0-0' } }).then(
      (response) => {
        if (!current) return;
        const type = response.headers.get('content-type') ?? '';
        if (type.startsWith('video/')) setKind('video');
        else if (type.startsWith('image/')) setKind('image');
        else setGone(true);
        void response.body?.cancel();
      },
      () => { if (current) setGone(true); },
    );
    return () => { current = false; };
  }, [media.kind, media.path]);
  if (gone) return <p className="muted">{t('This picture or video could not be loaded.')}</p>;
  if (kind === 'unknown') return <p className="muted" role="status">{t('Loading…')}</p>;
  return kind === 'video'
    ? <video className="player" src={media.path} controls playsInline preload="metadata" onError={() => setGone(true)} />
    : <img className="player" src={media.path} alt="" onError={() => setGone(true)} />;
}
