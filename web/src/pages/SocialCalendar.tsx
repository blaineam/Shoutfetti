import { ChevronLeft, ChevronRight, Mail, MessageSquareText, Plus, Repeat } from 'lucide-react';
import { useState } from 'react';
import type { OutsidePost, SocialAccount, SocialMedia, SocialPost } from '../../../src/shared/social.ts';
import { clockTime, OutsideRow, PlatformBadge, PostRow } from './socialParts.tsx';
import { language, t } from '../i18n.ts';

/** Where the week starts on Sunday. */
const SUNDAY_FIRST = ['en', 'ja', 'ko', 'pt-BR'];
/** A repeating send that is coming up, from /api/schedules. */
export interface PlannedRepeat { at: number; name: string; channel: 'sms' | 'email' }

/** A text or email campaign, as /api/runs lists it. */
export interface CalendarRun { id: number; kind: string; channel: 'sms' | 'email'; name: string; state: string; at: string; nextAt: number }

/** When a run goes out, or went out. */
export const runTime = (r: CalendarRun) => (['scheduled', 'sending', 'paused', 'held'].includes(r.state) && r.nextAt ? r.nextAt : Date.parse(r.at));
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export function Calendar({ posts, outside, runs, planned, accounts, media, onOpen, onOpenOutside, onOpenRun, onDay, onPlan }: {
  posts: SocialPost[]; outside: OutsidePost[]; runs: CalendarRun[]; planned: PlannedRepeat[]; accounts: SocialAccount[]; media: SocialMedia[]; onOpen: (id: number) => void;
  onOpenOutside: (id: number) => void; onOpenRun: (id: number) => void; onDay: (at: number) => void; onPlan: (channel: 'sms' | 'email', at: number) => void;
}) {
  const [planning, setPlanning] = useState<string | null>(null);
  const today = new Date();
  const [month, setMonth] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const offset = (month.getDay() - (SUNDAY_FIRST.includes(language) ? 0 : 1) + 7) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i - offset + 1));
  // Posts made here and posts made in SmartPost, together in time order.
  type Entry = { at: number; key: string; mine?: SocialPost; theirs?: OutsidePost; run?: CalendarRun; plan?: PlannedRepeat };
  const inMonth = [
    ...posts.map((p): Entry => ({ at: p.scheduledAt, key: `p${p.id}`, mine: p })),
    ...outside.map((p): Entry => ({ at: p.scheduledAt, key: `o${p.ids[0]}`, theirs: p })),
    ...runs.filter((r) => r.kind !== 'practice' && r.state !== 'cancelled').map((r): Entry => ({ at: runTime(r), key: `r${r.id}`, run: r })),
    ...planned.map((p, i): Entry => ({ at: p.at, key: `p${i}-${p.at}`, plan: p })),
  ].filter(({ at }) => new Date(at).getMonth() === month.getMonth() && new Date(at).getFullYear() === month.getFullYear())
    .sort((a, b) => a.at - b.at);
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
          const day = inMonth.filter((e) => sameDay(new Date(e.at), d));
          const outsideMonth = d.getMonth() !== month.getMonth();
          return (
            <div key={d.toISOString()} className={`cal-day${outsideMonth ? ' outside' : ''}${sameDay(d, today) ? ' today' : ''}`}>
              <div className="cal-top">
                <span>{d.getDate()}</span>
                {!outsideMonth && d >= startOfToday && (
                  <button
                    type="button" className="cal-add" aria-label={t('Plan something on {date}', { date: dayName(d) })} aria-expanded={planning === d.toDateString()}
                    onClick={() => setPlanning(planning === d.toDateString() ? null : d.toDateString())}
                  ><Plus aria-hidden="true" /></button>
                )}
              </div>
              {planning === d.toDateString() && (
                <div className="cal-menu" role="group" aria-label={t('Plan something on {date}', { date: dayName(d) })}>
                  <button type="button" onClick={() => { setPlanning(null); onDay(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10).getTime()); }}><Plus aria-hidden="true" />{t('Social post')}</button>
                  <button type="button" onClick={() => { setPlanning(null); onPlan('sms', new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10).getTime()); }}><MessageSquareText aria-hidden="true" />{t('Text message')}</button>
                  <button type="button" onClick={() => { setPlanning(null); onPlan('email', new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10).getTime()); }}><Mail aria-hidden="true" />{t('Email')}</button>
                </div>
              )}
              {!outsideMonth && day.map(({ key, at, mine, theirs, run, plan }) => {
                if (plan) {
                  return (
                    <button type="button" key={key} className="cal-post cal-run planned" onClick={() => { location.hash = '#/schedules'; }}>
                      <span className="cal-line">{clockTime(at)}<Repeat aria-label={t('Repeating')} />{plan.channel === 'email' ? <Mail aria-label={t('Email')} /> : <MessageSquareText aria-label={t('Text')} />}</span>
                      <span className="cal-text">{plan.name}</span>
                    </button>
                  );
                }
                if (run) {
                  return (
                    <button type="button" key={key} className={`cal-post cal-run s-${run.state}`} onClick={() => onOpenRun(run.id)}>
                      <span className="cal-line">{clockTime(at)}{run.channel === 'email' ? <Mail aria-label={t('Email')} /> : <MessageSquareText aria-label={t('Text')} />}</span>
                      <span className="cal-text">{run.name}</span>
                    </button>
                  );
                }
                const post = (mine ?? theirs)!;
                const platforms = theirs
                  ? theirs.destinations.map((x) => x.platform)
                  : mine!.destinations.map((x) => accounts.find((a) => a.id === x.accountId)?.platform ?? 'other');
                return (
                  <button
                    type="button" key={key} className={`cal-post s-${post.state}${theirs ? ' from-smartpost' : ''}`}
                    onClick={() => (mine ? onOpen(mine.id) : onOpenOutside(theirs!.ids[0]!))}
                  >
                    <span className="cal-line">
                      {clockTime(at)}
                      {platforms.slice(0, 3).map((platform, i) => <PlatformBadge key={i} platform={platform} />)}
                      {theirs && <span className="visually-hidden">{t('Made in SmartPost')}</span>}
                    </span>
                    <span className="cal-text">{post.content || t('(no words)')}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {/* On a narrow screen a month grid is unreadable, so the same posts are listed. */}
      <div className="agenda">
        {inMonth.length === 0 && <p className="muted">{t('Nothing planned this month.')}</p>}
        <ul className="list">
          {inMonth.map(({ key, at, mine, theirs, run, plan }) => (
            <li key={key}>
              {plan ? (
                <button type="button" className="item button" onClick={() => { location.hash = '#/schedules'; }}>
                  <span><strong>{plan.name}</strong><br /><span className="muted">{new Date(at).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
                  <span className="badge">{t('Repeating')}</span>
                </button>
              ) : run ? (
                <button type="button" className="item button" onClick={() => onOpenRun(run.id)}>
                  <span><strong>{run.name}</strong><br /><span className="muted">{new Date(at).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
                  <span className="badge">{run.channel === 'email' ? t('Email') : t('Text')}</span>
                </button>
              ) : mine
                ? <PostRow post={mine} accounts={accounts} media={media} onOpen={() => onOpen(mine.id)} />
                : <OutsideRow post={theirs!} onOpen={() => onOpenOutside(theirs!.ids[0]!)} />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
