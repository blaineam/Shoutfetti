import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { isDirectAccount, type SocialAccount, type SocialMedia, type SocialPost } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { Dialog, ErrorNote, useAction } from '../ui.tsx';
import { type ComposerDraft, fromPost, toLocalInput } from './SocialComposer.tsx';
import { mediaUrl, PlatformBadge, StateBadge } from './socialParts.tsx';
import { formatDate, t, tm } from '../i18n.ts';

export function PostDetails({ post, accounts, media, onClose, onChanged, onEdit }: {
  post: SocialPost; accounts: SocialAccount[]; media: SocialMedia[]; onClose: () => void; onChanged: () => void; onEdit: (draft: ComposerDraft) => void;
}) {
  const [when, setWhen] = useState(toLocalInput(post.scheduledAt));
  const { run, busy, error } = useAction();
  const [sent, setSent] = useState('');
  // Failed or held because it was routed through SmartPost, while accounts of the person's own are connected.
  const ownable = ['failed', 'held', 'partial'].includes(post.state) && post.destinations.length > 0
    && post.destinations.every((d) => !isDirectAccount(d.accountId)) && accounts.some((a) => isDirectAccount(a.id));
  const files = post.media.flatMap((id) => media.find((m) => m.id === id) ?? []);
  const movable = post.state === 'scheduled' || post.state === 'queued' || post.state === 'held';
  const retryable = ['failed', 'partial'].includes(post.state) && post.results.some((r) => r.status === 'failed' && isDirectAccount(r.accountId));
  const finished = ['published', 'partial', 'failed', 'cancelled'].includes(post.state);
  const act = (work: () => Promise<unknown>, close = false) => run(async () => {
    await work();
    onChanged();
    if (close) onClose();
  });
  return (
    <Dialog title={t('Post')} onClose={onClose}>
      <p className="row"><StateBadge state={post.state} /><span className="muted">{formatDate(post.scheduledAt)}</span></p>
      <ErrorNote>{error}</ErrorNote>
      {sent && <div className="notice warn" role="status">{sent}</div>}
      {post.note && <div className="notice">{tm(post.note)}</div>}
      {post.replaces && post.state !== 'cancelled' && <div className="notice warn">{t('This is a change to a post in SmartPost. Until it arrives there, the old version stays scheduled.')}</div>}
      <p className="post-body">{post.content || t('(no words)')}</p>
      {files.map((m) => (m.kind === 'video'
        ? <video key={m.id} className="player" src={mediaUrl(m.id)} controls playsInline preload="metadata" />
        : <img key={m.id} className="player" src={mediaUrl(m.id)} alt={m.name} />))}
      <ul className="list">
        {post.destinations.map((d) => {
          const account = accounts.find((a) => a.id === d.accountId);
          const result = post.results.find((r) => r.accountId === d.accountId);
          return (
            <li key={d.accountId} className="row between">
              <span className="row"><PlatformBadge platform={account?.platform ?? 'other'} />{account?.name ?? t('Account no longer connected')}</span>
              <span className="row">
                {result?.status === 'published' && <span className="badge good">{t('Published')}</span>}
                {result?.status === 'failed' && <span className="badge bad">{t('Failed')}{result.error && `: ${result.error}`}</span>}
                {result?.url && <a href={result.url} target="_blank" rel="noreferrer noopener">{t('Open')} <ExternalLink aria-hidden="true" className="inline-icon" /></a>}
              </span>
            </li>
          );
        })}
      </ul>
      {!post.replaces && post.state === 'scheduled' && post.remoteId !== null && (
        <p><button className="primary" disabled={busy} onClick={() => onEdit({ ...fromPost(post, null), when: toLocalInput(post.scheduledAt), replaces: post.remoteId! })}>{t('Edit post')}</button></p>
      )}
      {!post.replaces && (post.state === 'queued' || post.state === 'held') && (
        <p><button className="primary" disabled={busy} onClick={() => run(async () => {
          const draft = await api<SocialPost>(`/api/social/posts/${post.id}/unschedule`, 'POST', {});
          onChanged();
          onEdit(fromPost(draft, draft.id));
        })}>{t('Edit post')}</button></p>
      )}
      {ownable && (
        <p><button className="primary" disabled={busy} onClick={() => run(async () => {
          const result = await api<{ action: 'scheduled' | 'draft'; note: string }>(`/api/social/posts/${post.id}/own-accounts`, 'POST', {});
          onChanged();
          if (result.action === 'draft') setSent(tm(result.note));
          else onClose();
        })}>{t('Send through my own accounts')}</button></p>
      )}
      {movable && (
        <form className="row end" onSubmit={(e) => {
          e.preventDefault();
          void act(() => api(`/api/social/posts/${post.id}/time`, 'PUT', { scheduledAt: new Date(when).getTime() }));
        }}>
          <label>{t('Date and time on this device')}<input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} /></label>
          <button disabled={busy}>{post.state === 'held' ? t('Schedule for this time') : t('Change time')}</button>
        </form>
      )}
      {post.state === 'unknown' && (
        <>
          <p className="muted">{t('Look in SmartPost first. If it is there and you send it again, it will be posted twice.')}</p>
          <p className="row">
            {([['found', t('It is in SmartPost')], ['retry', t('Send again')], ['drop', t('Leave it')]] as const).map(([choice, label]) => (
              <button key={choice} disabled={busy} onClick={() => {
                if (choice === 'retry' && !confirm(t('Have you checked that it is not in SmartPost? Send again?'))) return;
                void act(() => api(`/api/social/posts/${post.id}/resolve`, 'POST', { action: choice }), true);
              }}>{label}</button>
            ))}
          </p>
        </>
      )}
      <p className="row">
        {post.state === 'draft' && <button className="primary" onClick={() => onEdit(fromPost(post, post.id))}>{t('Edit draft')}</button>}
        {retryable && (
          <button className="primary" disabled={busy} onClick={() => void act(() => api(`/api/social/posts/${post.id}/retry`, 'POST', {}), true)}>{t('Try the failed accounts again')}</button>
        )}
        {finished && <button onClick={() => onEdit(fromPost(post, null))}>{t('Use again as a new draft')}</button>}
        {post.state === 'draft' && (
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Delete this draft?'))) void act(() => api(`/api/social/posts/${post.id}`, 'DELETE'), true);
          }}>{t('Delete draft')}</button>
        )}
        {(movable || post.state === 'failed') && (
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(post.state === 'scheduled' ? t('Cancel this post? It will be removed from SmartPost.') : t('Cancel this post?'))) {
              void act(() => api(`/api/social/posts/${post.id}`, 'DELETE'), true);
            }
          }}>{t('Cancel post')}</button>
        )}
      </p>
    </Dialog>
  );
}
