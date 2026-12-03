// Pieces shared by the social screens and the Home page.
import { Film, Image as ImageIcon, Type } from 'lucide-react';
import { type OutsidePost, type Platform, PLATFORMS, POST_STATES, type PostState, type SocialAccount, type SocialMedia, type SocialPost } from '../../../src/shared/social.ts';
import { formatDate, language, t } from '../i18n.ts';

/** Initials in the network's own corner of the color wheel. No network logos are used. */
const SHORT: Record<Platform, string> = {
  instagram: 'IG', facebook: 'FB', youtube: 'YT', tiktok: 'TT', x: 'X', threads: 'TH', linkedin: 'IN', pinterest: 'PI', bluesky: 'BS', google: 'GB', haven: 'HV', other: '?',
};

export const platformName = (platform: Platform) => (platform === 'other' ? t('Other') : PLATFORMS[platform]);

export const PlatformBadge = ({ platform }: { platform: Platform }) => (
  <span className={`platform p-${platform}`} title={platformName(platform)} aria-label={platformName(platform)} role="img">{SHORT[platform]}</span>
);

const TONE: Record<PostState, string> = {
  draft: '', queued: '', uploading: '', sending: '', scheduled: 'good', published: 'good', partial: 'warn', failed: 'bad',
  cancelled: '', unknown: 'warn', held: 'warn',
};

export const StateBadge = ({ state }: { state: PostState }) => <span className={`badge ${TONE[state]}`}>{t(POST_STATES[state])}</span>;

export const mediaUrl = (id: number) => `/api/social/media/${id}/file`;

export function MediaThumb({ media }: { media: SocialMedia | undefined }) {
  if (!media) return <span className="thumb" aria-hidden="true"><ImageIcon /></span>;
  if (media.kind === 'video') {
    return (
      <span className="thumb video">
        {/* The time in the address asks the browser to show a frame instead of a blank box. */}
        <video src={`${mediaUrl(media.id)}#t=0.1`} preload="metadata" muted playsInline aria-label={media.name} />
        <Film aria-hidden="true" />
      </span>
    );
  }
  return <span className="thumb"><img src={mediaUrl(media.id)} alt={media.name} loading="lazy" /></span>;
}

export const clockTime = (at: number) => new Date(at).toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' });

export const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

export const fileSize = (bytes: number) =>
  bytes >= 1e6 ? t('{size} MB', { size: (bytes / 1e6).toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : t('{size} KB', { size: Math.ceil(bytes / 1000) });

export function PostRow({ post, accounts, media, href, onOpen }: {
  post: SocialPost; accounts: SocialAccount[]; media?: SocialMedia[]; href?: string; onOpen?: () => void;
}) {
  const platforms = [...new Set(post.destinations.map((d) => accounts.find((a) => a.id === d.accountId)?.platform ?? 'other'))];
  const first = media?.find((m) => m.id === post.media[0]);
  const body = (
    <>
      {media && (post.media.length ? <MediaThumb media={first} /> : <span className="thumb" aria-hidden="true"><Type /></span>)}
      <span className="post-text">
        <strong>{post.content.slice(0, 90) || t('(no words)')}</strong>
        <span className="muted">{formatDate(post.scheduledAt)}</span>
      </span>
      <span className="post-meta">
        <span className="platforms">{platforms.map((p) => <PlatformBadge key={p} platform={p} />)}</span>
        <StateBadge state={post.state} />
      </span>
    </>
  );
  return onOpen ? <button type="button" className="post-row" onClick={onOpen}>{body}</button> : <a className="post-row" href={href}>{body}</a>;
}

/** A post made in SmartPost, in the same shape as the others. */
export function OutsideRow({ post, href, onOpen }: { post: OutsidePost; href?: string; onOpen?: () => void }) {
  const platforms = [...new Set(post.destinations.map((d) => d.platform))];
  const body = (
    <>
      <span className="post-text">
        <strong>{post.content.slice(0, 90) || t('(no words)')}</strong>
        <span className="muted">{formatDate(post.scheduledAt)} · {t('Made in SmartPost')}</span>
      </span>
      <span className="post-meta">
        <span className="platforms">{platforms.map((p) => <PlatformBadge key={p} platform={p} />)}</span>
        <StateBadge state={post.state} />
      </span>
    </>
  );
  return onOpen ? <button type="button" className="post-row" onClick={onOpen}>{body}</button> : <a className="post-row" href={href}>{body}</a>;
}
