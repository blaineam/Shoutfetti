import {
  CalendarDays, Ellipsis, FileUp, History as HistoryIcon, House, Inbox, Link2, MessageSquareText, MessagesSquare, Palette, PenLine, Repeat, Settings as SettingsIcon, Tag, Users,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EmailStatus } from '../../src/shared/email.ts';
import type { SocialStatus } from '../../src/shared/social.ts';
import type { TextingStatus } from '../../src/shared/texting.ts';
import { api, message } from './api.ts';
import { Bulk } from './pages/Bulk.tsx';
import { Chat } from './pages/Chat.tsx';
import { Contacts } from './pages/Contacts.tsx';
import { Flyers } from './pages/Flyers.tsx';
import { History } from './pages/History.tsx';
import { Home } from './pages/Home.tsx';
import { Labels } from './pages/Labels.tsx';
import { Messages } from './pages/Messages.tsx';
import { Settings } from './pages/Settings.tsx';
import { Setup } from './pages/Setup.tsx';
import { SignIn } from './pages/SignIn.tsx';
import { Schedules } from './pages/Schedules.tsx';
import { Links } from './pages/Links.tsx';
import { Social } from './pages/Social.tsx';
import { Texting } from './pages/Texting.tsx';
import { setHosted } from './edition.ts';
import { mayLeave } from './unsaved.ts';
import { msg, t, tm } from './i18n.ts';

/** `main` pages are always in reach. The rest sit under "More" on a phone. */
const PAGES = [
  { key: 'home', label: msg('Home'), icon: House, Page: Home, main: true },
  { key: 'social', label: msg('Social'), icon: CalendarDays, Page: Social, main: true },
  { key: 'messages', label: msg('Messages'), icon: MessageSquareText, Page: Messages, main: true },
  { key: 'schedules', label: msg('Repeating sends'), icon: Repeat, Page: Schedules, main: false },
  { key: 'links', label: msg('Short links'), icon: Link2, Page: Links, main: false },
  { key: 'flyers', label: msg('Flyers'), icon: Palette, Page: Flyers, main: false },
  { key: 'labels', label: msg('Labels'), icon: Tag, Page: Labels, main: false },
  { key: 'contacts', label: msg('Contacts'), icon: Users, Page: Contacts, main: true },
  { key: 'chat', label: msg('Chat'), icon: MessagesSquare, Page: Chat, main: false },
  { key: 'texting', label: msg('Inbox'), icon: Inbox, Page: Texting, main: false },
  { key: 'bulk', label: msg('Import'), icon: FileUp, Page: Bulk, main: false },
  { key: 'history', label: msg('History'), icon: HistoryIcon, Page: History, main: false },
  { key: 'settings', label: msg('Settings'), icon: SettingsIcon, Page: Settings, main: false },
] as const;

export function App() {
  const [status, setStatus] = useState<{ setupNeeded: boolean; signedIn: boolean; hosted?: boolean } | null>(null);
  const [error, setError] = useState('');
  const [route, setRoute] = useState(location.hash.slice(2));
  const [more, setMore] = useState(false);
  const refresh = () => api<NonNullable<typeof status>>('/api/auth/status').then(setStatus, (e) => setError(message(e)));
  // "social/new" opens the Social page with its "new" action.
  const [page = '', rawAction = ''] = route.split('/');
  // Only a plain word reaches a page, optionally with "@" and a number: the calendar plans a day as "text@<date>".
  const action = /^[a-z-]{0,32}(@\d{1,16})?$/.test(rawAction) ? rawAction : '';

  useEffect(() => {
    void refresh();
    const onHash = () => {
      setRoute(location.hash.slice(2));
      setMore(false);
      scrollTo(0, 0);
    };
    addEventListener('hashchange', onHash);
    addEventListener('signed-out', refresh);
    return () => {
      removeEventListener('hashchange', onHash);
      removeEventListener('signed-out', refresh);
    };
  }, []);

  const [texting, setTexting] = useState<TextingStatus | null>(null);
  const [mail, setMail] = useState<EmailStatus | null>(null);
  const [social, setSocial] = useState<SocialStatus | null>(null);
  const [vault, setVault] = useState<{ state: string } | null>(null);
  const [chatUnread, setChatUnread] = useState(0);
  const chatSeen = useRef(0);
  const signedIn = status?.signedIn;
  useEffect(() => {
    if (!signedIn) return;
    const load = () => {
      api<TextingStatus>('/api/texting').then(setTexting, () => {});
      api<EmailStatus>('/api/email').then(setMail, () => {});
      api<SocialStatus>('/api/social').then(setSocial, () => {});
      api<{ state: string } | null>('/api/vault').then(setVault, () => {});
      // Also tells the server a window is open, which is what makes visitors see "here" instead of "away".
      api<{ unread: number }>('/api/chat/status').then(({ unread }) => {
        // Newer than the last look: tell the owner, if they allowed it and are not looking at the screen already.
        if (unread > chatSeen.current && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
          try { new Notification(t('New chat message'), { body: t('{unread} unread', { unread }), tag: 'shoutfetti-chat' }); } catch { /* not allowed here */ }
        }
        chatSeen.current = unread;
        setChatUnread(unread);
      }, () => {});
    };
    void load();
    const timer = setInterval(load, 10_000);
    addEventListener('texting-changed', load);
    addEventListener('chat-changed', load);
    return () => {
      clearInterval(timer);
      removeEventListener('texting-changed', load);
      removeEventListener('chat-changed', load);
    };
  }, [signedIn, page]);

  if (error) return <div className="center"><div className="notice bad">{error}</div></div>;
  if (!status) return null;
  setHosted(status.hosted === true);
  if (!status.signedIn) return <SignIn setupNeeded={status.setupNeeded} onDone={refresh} />;
  const unread = (texting?.unread ?? 0) + (mail?.unread ?? 0);
  const current = PAGES.find((p) => p.key === page) ?? PAGES[0];
  const live = Boolean(texting?.live || mail?.live || social?.live);
  const guard = (key: string) => (e: { preventDefault: () => void }) => {
    if ((key !== current.key || action) && !mayLeave()) e.preventDefault();
    else setMore(false);
  };
  const link = ({ key, label, icon: Icon, main }: (typeof PAGES)[number]) => (
    <a key={key} href={`#/${key}`} className={main ? 'main-link' : ''} aria-current={key === current.key ? 'page' : undefined} onClick={guard(key)}>
      <Icon aria-hidden="true" />
      <span className="label">{t(label)}</span>
      {key === 'texting' && unread > 0 && <span className="count" aria-label={t('{unread} unread', { unread })}>{unread}</span>}
      {key === 'chat' && chatUnread > 0 && <span className="count" aria-label={t('{unread} unread', { unread: chatUnread })}>{chatUnread}</span>}
    </a>
  );

  // What is real, shown on every screen, the setup guide included.
  const unprotected = vault?.state === 'unprotected' && (
    <div className="practice" role="alert">
      {t('Your data is not encrypted: anyone who copies this computer’s disk can read it.')} <a href="#/settings">{t('Protect it in Settings')}</a>
    </div>
  );
  const banner = texting && mail && social && (
    <>
    {unprotected}
    <div className={`practice${live ? ' live' : ''}`}>
      {texting.simulated && t('SIMULATED CARRIER: nothing reaches a real phone. ')}
      {mail.simulated && t('SIMULATED MAIL SERVER: no email leaves this computer. ')}
      {social.simulated && t('SIMULATED SMARTPOST: nothing is posted anywhere. ')}
      {live
        ? [
          texting.live ? tm(texting.problem) || t('Real texting is on.') : t('Texting is off.'),
          mail.live ? tm(mail.problem) || t('Real email is on.') : t('Email is off.'),
          social.live ? t('Social posting is on.') : t('Social posting is off.'),
        ].join(' ')
        : t('Practice mode: nothing is texted, emailed or posted.')}
      {!mail.live && mail.problem && ` ${tm(mail.problem)}`}
      {social.problem && ` ${tm(social.problem)}`}
    </div>
    </>
  );
  if (page === 'setup') {
    // The guide has the screen to itself, with no menu to wander off into.
    return (
      <div className="setup-page">
        {banner}
        <header className="setup-brand"><img src="/icon.svg" alt="" /><strong>{t('Shoutfetti')}</strong></header>
        <main><Setup /></main>
      </div>
    );
  }
  return (
    <div className="app">
      <div className="sidebar">
        <a className="brand" href="#/home" onClick={guard('home')}><img src="/icon.svg" alt="" /><strong>{t('Shoutfetti')}</strong></a>
        <a className="button primary create" href="#/social/new" onClick={guard('')}><PenLine aria-hidden="true" /><span>{t('New post')}</span></a>
        <nav aria-label={t('Main')} className={more ? 'open' : ''}>
          {PAGES.filter((p) => p.main).map(link)}
          <button type="button" className="more" aria-expanded={more} onClick={() => setMore(!more)}>
            <Ellipsis aria-hidden="true" />
            <span className="label">{t('More')}</span>
            {!more && unread > 0 && <span className="count" aria-hidden="true">{unread}</span>}
          </button>
          <div className="secondary">{PAGES.filter((p) => !p.main).map(link)}</div>
        </nav>
        {more && <div className="scrim" onClick={() => setMore(false)} />}
      </div>
      <div className="content">
        {banner}
        <main><current.Page key={route} action={action} /></main>
      </div>
    </div>
  );
}
