import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import type { SocialAccount, SocialMedia, SocialPost } from '../../../src/shared/social.ts';
import { clockTime, PlatformBadge, PostRow } from './socialParts.tsx';
import { language, t } from '../i18n.ts';

/** Where the week starts on Sunday. */
const SUNDAY_FIRST = ['en', 'ja', 'ko', 'pt-BR'];
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export function Calendar({ posts, accounts, media, onOpen, onDay }: {
  posts: SocialPost[]; accounts: SocialAccount[]; media: SocialMedia[]; onOpen: (id: number) => void; onDay: (at: number) => void;
}) {
  const today = new Date();
  const [month, setMonth] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const offset = (month.getDay() - (SUNDAY_FIRST.includes(language) ? 0 : 1) + 7) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i - offset + 1));
  const inMonth = posts.filter((p) => {
    const at = new Date(p.scheduledAt);
    return at.getMonth() === month.getMonth() && at.getFullYear() === month.getFullYear();
  });
  const move = (by: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  const title = month.toLocaleDateString(language, { month: 'long', year: 'numeric' });
  const dayName = (d: Date) => d.toLocaleDateString(language, { month: 'long', day: 'numeric' });
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  return (
    <div className="card calendar">
      <div className="row between">
        <h2 aria-live="polite">{title}</h2>
        <span className="row">
          <button className="icon-button" aria-label={t('Previous month')} onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></button>
          <button onClick={() => setMonth(new Date(today.getFullYear(), today.getMonth(), 1))}>{t('Today')}</button>
          <button className="icon-button" aria-label={t('Next month')} onClick={() => move(1)}><ChevronRight aria-hidden="true" /></button>
        </span>
      </div>
      <div className="cal-grid">
        {cells.slice(0, 7).map((d) => <div key={d.getDay()} className="cal-head">{d.toLocaleDateString(language, { weekday: 'short' })}</div>)}
        {cells.map((d) => {
          const day = inMonth.filter((p) => sameDay(new Date(p.scheduledAt), d));
          const outside = d.getMonth() !== month.getMonth();
          return (
            <div key={d.toISOString()} className={`cal-day${outside ? ' outside' : ''}${sameDay(d, today) ? ' today' : ''}`}>
              <div className="cal-top">
                <span>{d.getDate()}</span>
                {!outside && d >= startOfToday && (
                  <button
                    type="button" className="cal-add" aria-label={t('New post on {date}', { date: dayName(d) })}
                    onClick={() => onDay(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10).getTime())}
                  ><Plus aria-hidden="true" /></button>
                )}
              </div>
              {!outside && day.map((p) => (
                <button type="button" key={p.id} className={`cal-post s-${p.state}`} onClick={() => onOpen(p.id)}>
                  <span className="cal-line">
                    {clockTime(p.scheduledAt)}
                    {p.destinations.slice(0, 3).map((x) => <PlatformBadge key={x.accountId} platform={accounts.find((a) => a.id === x.accountId)?.platform ?? 'other'} />)}
                  </span>
                  <span className="cal-text">{p.content || t('(no words)')}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {/* On a narrow screen a month grid is unreadable, so the same posts are listed. */}
      <div className="agenda">
        {inMonth.length === 0 && <p className="muted">{t('Nothing planned this month.')}</p>}
        <ul className="list">
          {inMonth.map((p) => <li key={p.id}><PostRow post={p} accounts={accounts} media={media} onOpen={() => onOpen(p.id)} /></li>)}
        </ul>
      </div>
    </div>
  );
}
