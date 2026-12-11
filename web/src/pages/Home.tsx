import {
  Cake, CalendarDays, Check, ChevronRight, Circle, Inbox, Mail, MessageSquareText, Palette, PenLine, TriangleAlert, Users,
} from 'lucide-react';
import { type ComponentType, type ReactNode, useState } from 'react';
import type { EmailStatus } from '../../../src/shared/email.ts';
import type { Flyer } from '../../../src/shared/flyer.ts';
import type { SocialPost, SocialStatus } from '../../../src/shared/social.ts';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import type { Contact, Settings } from '../../../src/shared/types.ts';
import { useLoad } from '../api.ts';
import { Avatar, ErrorNote, PageHead } from '../ui.tsx';
import { contactName } from './Contacts.tsx';
import { SocialMissed } from './SocialMissed.tsx';
import { OutsideRow, PostRow } from './socialParts.tsx';
import { useOutsidePosts } from './SocialOutside.tsx';
import { language, t } from '../i18n.ts';

interface Run { id: number; name: string; channel: 'sms' | 'email'; kind: string; at: string; sent: number; simulated: number; waiting: number }

const DAY = 24 * 3600 * 1000;
const ATTENTION = ['held', 'failed', 'partial', 'unknown'];

/** Days until the next birthday, counting today as 0. */
export function daysUntil(month: number, day: number, today: Date): number {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  let next = new Date(today.getFullYear(), month - 1, day).getTime();
  if (next < start) next = new Date(today.getFullYear() + 1, month - 1, day).getTime();
  return Math.round((next - start) / DAY);
}

function Stat({ href, icon: Icon, value, label }: { href: string; icon: ComponentType; value: number | undefined; label: string }) {
  return (
    <a className="stat" href={href}>
      <span className="stat-icon" aria-hidden="true"><Icon /></span>
      <span><strong>{value ?? '–'}</strong><span>{label}</span></span>
    </a>
  );
}

function Panel({ title, href, link, children }: { title: string; href: string; link: string; children: ReactNode }) {
  return (
    <section className="card">
      <div className="panel-head"><h2>{title}</h2><a className="more-link" href={href}>{link}<ChevronRight aria-hidden="true" /></a></div>
      {children}
    </section>
  );
}

export function Home() {
  // Fixed when the page opens, so the address asked for stays the same.
  const [since] = useState(() => Date.now() - 60 * DAY);
  const contacts = useLoad<Contact[]>('/api/contacts');
  const settings = useLoad<Settings>('/api/settings');
  const flyers = useLoad<Flyer[]>('/api/flyers');
  const posts = useLoad<SocialPost[]>(`/api/social/posts?from=${since}`);
  const runs = useLoad<Run[]>('/api/runs');
  const social = useLoad<SocialStatus>('/api/social');
  const texting = useLoad<TextingStatus>('/api/texting');
  const mail = useLoad<EmailStatus>('/api/email');
  const outside = useOutsidePosts();
  const today = new Date();

  const upcoming = (posts.data ?? []).filter((p) => ['draft', 'queued', 'uploading', 'sending', 'scheduled'].includes(p.state) && p.scheduledAt >= today.getTime() - 3600_000);
  const elsewhere = (outside.data?.posts ?? []).filter((p) => p.state === 'scheduled' && p.scheduledAt >= today.getTime() - 3600_000);
  const coming = [
    ...upcoming.map((mine) => ({ at: mine.scheduledAt, key: `p${mine.id}`, row: <PostRow post={mine} accounts={social.data?.accounts ?? []} href="#/social" /> })),
    ...elsewhere.map((theirs) => ({ at: theirs.scheduledAt, key: `o${theirs.ids[0]}`, row: <OutsideRow post={theirs} href="#/social" /> })),
  ].sort((a, b) => a.at - b.at);
  const attention = (posts.data ?? []).filter((p) => ATTENTION.includes(p.state));
  const birthdays = (contacts.data ?? [])
    .flatMap((c) => (c.birthMonth ? [{ contact: c, days: daysUntil(c.birthMonth, c.birthDay!, today) }] : []))
    .filter((b) => b.days <= 30).sort((a, b) => a.days - b.days);
  const unread = texting.data && mail.data ? texting.data.unread + mail.data.unread : undefined;
  const loaded = settings.data && contacts.data && flyers.data && social.data && texting.data && mail.data;
  const steps: Array<[boolean, string, string]> = loaded ? [
    [Boolean(settings.data!.businessName), t('Name your business'), '#/settings/business'],
    [contacts.data!.length > 0, t('Add or import your contacts'), '#/bulk'],
    [flyers.data!.length > 0, t('Make your first flyer'), '#/flyers/new'],
    [social.data!.connected || social.data!.meta.connected > 0 || social.data!.meta.instagram.connected > 0 || social.data!.x.connected || social.data!.youtube.connected || social.data!.tiktok.connected, t('Connect your social accounts'), '#/social/connection'],
    [mail.data!.live, t('Set up email'), '#/settings/email'],
    [texting.data!.live, t('Set up texting'), '#/settings/texting'],
  ] : [];
  const done = steps.filter(([ok]) => ok).length;
  const next = (days: number, contact: Contact) => {
    if (days === 0) return t('Today');
    if (days === 1) return t('Tomorrow');
    return new Date(Date.UTC(2000, contact.birthMonth! - 1, contact.birthDay!)).toLocaleDateString(language, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };

  return (
    <>
      <PageHead title={t('Home')} subtitle={settings.data?.businessName || today.toLocaleDateString(language, { weekday: 'long', month: 'long', day: 'numeric' })} />
      <ErrorNote>{contacts.error || posts.error || runs.error || social.error}</ErrorNote>
      <div className="quick">
        <a className="quick-tile primary" href="#/social/new"><PenLine aria-hidden="true" />{t('New social post')}</a>
        <a className="quick-tile" href="#/messages/text"><MessageSquareText aria-hidden="true" />{t('New text message')}</a>
        <a className="quick-tile" href="#/messages/email"><Mail aria-hidden="true" />{t('New email')}</a>
        <a className="quick-tile" href="#/flyers/new"><Palette aria-hidden="true" />{t('New flyer')}</a>
      </div>
      <div className="stats">
        <Stat href="#/social" icon={CalendarDays} value={posts.data ? upcoming.filter((p) => p.state !== 'draft').length + elsewhere.length : undefined} label={t('Posts scheduled')} />
        <Stat href="#/contacts" icon={Users} value={contacts.data?.length} label={t('Contacts')} />
        <Stat href="#/contacts" icon={MessageSquareText} value={contacts.data?.filter((c) => c.smsStatus === 'opted_in').length} label={t('Can be texted')} />
        <Stat href="#/contacts" icon={Mail} value={contacts.data?.filter((c) => c.emailStatus === 'opted_in').length} label={t('Can be emailed')} />
        <Stat href="#/texting" icon={Inbox} value={unread} label={t('Unread replies')} />
      </div>
      {loaded && done < steps.length && (
        <details className="card checklist" open={done < 3}>
          <summary>{t('Getting started')} <span className="badge">{t('{done} of {total} done', { done, total: steps.length })}</span></summary>
          <progress value={done} max={steps.length} aria-label={t('Getting started')} />
          <p><a className="button primary" href="#/setup">{t('Open the setup guide')}</a></p>
          <ul className="list">
            {steps.map(([ok, label, href]) => (
              <li key={href} className={ok ? 'done' : ''}>
                {ok ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
                {ok ? <span>{label}<span className="visually-hidden"> {t('(done)')}</span></span> : <a href={href}>{label}</a>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <SocialMissed accounts={social.data?.accounts ?? []} reload={() => void posts.reload()} />
      {attention.length > 0 && (
        <section className="card attention">
          <h2><TriangleAlert aria-hidden="true" />{t('Posts that need you')}</h2>
          <ul className="list">
            {attention.slice(0, 5).map((p) => <li key={p.id}><PostRow post={p} accounts={social.data?.accounts ?? []} href="#/social" /></li>)}
          </ul>
        </section>
      )}
      <div className="columns">
        <Panel title={t('Coming up on social')} href="#/social" link={t('Calendar')}>
          {posts.data && outside.data && coming.length === 0 && (
            <div className="empty">
              <CalendarDays aria-hidden="true" />
              <p>{t('Nothing is planned yet.')}</p>
              <a className="button" href="#/social/new">{t('Plan a post')}</a>
            </div>
          )}
          <ul className="list">
            {coming.slice(0, 5).map(({ key, row }) => <li key={key}>{row}</li>)}
          </ul>
        </Panel>
        <Panel title={t('Birthdays in the next 30 days')} href="#/contacts" link={t('Contacts')}>
          {contacts.data && birthdays.length === 0 && <div className="empty"><Cake aria-hidden="true" /><p>{t('No birthdays coming up.')}</p></div>}
          <ul className="list">
            {birthdays.slice(0, 6).map(({ contact, days }) => (
              <li key={contact.id} className="person">
                <Avatar name={contactName(contact)} />
                <strong>{contactName(contact)}</strong>
                <span className={`badge${days <= 1 ? ' warn' : ''}`}>{next(days, contact)}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={t('Recent texts and emails')} href="#/history" link={t('History')}>
          {runs.data?.length === 0 && <div className="empty"><MessageSquareText aria-hidden="true" /><p>{t('Nothing sent or practiced yet.')}</p></div>}
          <ul className="list">
            {runs.data?.slice(0, 5).map((r) => (
              <li key={r.id} className="row between">
                <span><strong>{r.name}</strong><br /><span className="muted">{r.channel === 'email' ? t('Email') : t('Text')} · {new Date(r.at).toLocaleDateString(language, { month: 'short', day: 'numeric' })}</span></span>
                {r.kind === 'practice'
                  ? <span className="badge">{t('Practice')}</span>
                  : <span className="badge good">{t('{sent} sent', { sent: r.sent })}</span>}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  );
}
