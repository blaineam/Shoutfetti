import { ArrowLeft, Bell, Check, Copy, Download, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, message, useLoad } from '../api.ts';
import { Avatar, ErrorNote, PageHead, Tabs, download, useAction, when } from '../ui.tsx';
import { language, t } from '../i18n.ts';
import { type ChatFilter, type Hours, chatTranscript, filterConversations } from '../../../src/shared/chat.ts';

interface Site { id: number; name: string; key: string; origins: string[]; enabled: boolean; retainDays: number; color: string; greeting: string }
interface Summary {
  id: number; siteName: string; kind: 'chat' | 'message'; name: string; email: string; contactId: number | null; page: string;
  status: 'open' | 'closed'; unread: number; createdAt: number; lastAt: number; lastText: string;
}
interface Line { id: number; sender: 'visitor' | 'owner'; body: string; at: number }
interface Overview {
  unread: number; away: boolean; inHours: boolean; online: boolean; hours: Hours; version: number; sites: Site[]; conversations: Summary[]; blocks: Array<{ kind: string; value: string }>;
  address: string; liveReplies: boolean; canned: Array<{ title: string; text: string }>;
}

export function Chat() {
  const overview = useLoad<Overview>('/api/chat');
  const [tab, setTab] = useState<'inbox' | 'sites'>('inbox');
  const [open, setOpen] = useState<number | null>(null);
  const version = useRef(0);
  const reload = overview.reload;
  const { run, busy, error } = useAction();

  // Waits at the server until something changes, so a visitor's message shows at once. Stops when the screen closes.
  useEffect(() => {
    let live = true;
    const loop = async () => {
      while (live) {
        try {
          const now = await api<{ version: number }>(`/api/chat/wait?since=${version.current}&wait=20`);
          if (!live) return;
          if (now.version !== version.current) {
            version.current = now.version;
            await reload();
            dispatchEvent(new Event('chat-changed'));
          }
        } catch {
          await new Promise((done) => setTimeout(done, 5000));
        }
      }
    };
    void loop();
    return () => { live = false; };
  }, [reload]);

  const data = overview.data;
  const [permission, setPermission] = useState(typeof Notification === 'undefined' ? 'denied' : Notification.permission);
  return (
    <>
      <PageHead title={t('Chat')} subtitle={t('Talk with visitors to your website while they are there. When you are away, they can leave a message.')}>
        {permission === 'default' && (
          <button type="button" onClick={() => void Notification.requestPermission().then(setPermission)}><Bell aria-hidden="true" /> {t('Tell me about new messages')}</button>
        )}
      </PageHead>
      <ErrorNote>{error || overview.error}</ErrorNote>
      {data && (
        <div className={`notice${data.away || !data.online ? ' warn' : ' good'}`}>
          <p className="row between">
            <span>{data.away ? t('You are marked away. Visitors are asked to leave a message.') : !data.inHours ? t('It is outside your opening hours, so visitors are asked to leave a message.') : data.online ? t('You are here. Visitors can chat with you now.') : t('No Shoutfetti window is open, so visitors are asked to leave a message.')}</span>
            <button type="button" disabled={busy} onClick={() => void run(async () => { await api('/api/chat/away', 'PUT', { away: !data.away }); await reload(); })}>
              {data.away ? t('I am back') : t('Mark me away')}
            </button>
          </p>
          {!data.liveReplies && <p>{t('Your public address is on a Cloudflare Worker, which cannot pass live chat to this computer. Visitors can leave messages, which arrive here.')}</p>}
        </div>
      )}
      <Tabs label={t('Chat views')} value={tab} onChange={setTab} options={[
        ['inbox', t('Conversations') + (data?.unread ? ` (${data.unread})` : '')],
        ['sites', t('Websites and rules')],
      ]} />
      {data && tab === 'inbox' && <Conversations data={data} open={open} setOpen={setOpen} reload={reload} version={version} />}
      {data && tab === 'sites' && <Sites data={data} reload={reload} />}
    </>
  );
}

function Conversations({ data, open, setOpen, reload, version }: {
  data: Overview; open: number | null; setOpen: (id: number | null) => void; reload: () => Promise<void>; version: { current: number };
}) {
  const current = data.conversations.find((c) => c.id === open) ?? null;
  const [filter, setFilter] = useState<ChatFilter>('all');
  const [search, setSearch] = useState('');
  const shown = filterConversations(data.conversations, filter, search);
  return (
    <div className={`chat-grid${current ? ' has-open' : ''}`}>
      <div className="card chat-list">
        <h2>{t('Conversations')}</h2>
        <Tabs label={t('Show')} value={filter} onChange={setFilter} options={[
          ['all', t('Open')], ['unread', t('Unread')], ['messages', t('Left messages')], ['closed', t('Closed')],
        ]} />
        <label>{t('Search')}<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        {data.sites.length === 0 && <p>{t('Add your website first, under Websites and rules.')}</p>}
        {data.sites.length > 0 && shown.length === 0 && <p>{data.conversations.length === 0 ? t('No conversations yet.') : t('Nothing matches.')}</p>}
        <ul className="list">
          {shown.map((c) => (
            <li key={c.id}>
              <button type="button" className="chat-row" aria-current={c.id === open ? 'true' : undefined} onClick={() => setOpen(c.id)}>
                <Avatar name={c.name || c.email || '?'} />
                <span className="chat-row-text">
                  <strong>{c.name || c.email || t('A visitor')}</strong>
                  <span className="muted chat-last">{c.lastText}</span>
                  <span className="muted">{c.siteName} · {when(c.lastAt)}{c.kind === 'message' ? ` · ${t('Left a message')}` : ''}{c.status === 'closed' ? ` · ${t('Closed')}` : ''}</span>
                </span>
                {c.unread > 0 && <span className="count" aria-label={t('{unread} unread', { unread: c.unread })}>{c.unread}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {current && <Thread key={current.id} summary={current} onBack={() => setOpen(null)} canned={data.canned} reload={reload} version={version} onGone={() => { setOpen(null); void reload(); }} />}
      {!current && <div className="card chat-empty"><p className="muted">{t('Choose a conversation to read it and reply.')}</p></div>}
    </div>
  );
}

function Thread({ summary, onBack, reload, onGone, version, canned }: { canned: Overview['canned']; summary: Summary; onBack: () => void; reload: () => Promise<void>; onGone: () => void; version: { current: number } }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const { run, busy, error } = useAction();
  const [loadError, setLoadError] = useState('');
  const load = useCallback(async () => {
    try {
      setLines((await api<{ messages: Line[] }>(`/api/chat/conversations/${summary.id}`)).messages);
      setLoadError('');
    } catch (e) {
      setLoadError(message(e));
    }
  }, [summary.id]);
  useEffect(() => {
    void load();
    addEventListener('chat-changed', load);
    return () => removeEventListener('chat-changed', load);
  }, [load]);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [lines.length]);
  const who = summary.name || summary.email || t('A visitor');
  return (
    <div className="card chat-thread">
      <p className="row between">
        <button type="button" className="chat-back" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t('Back')}</button>
        <span className="row">
          <button type="button" disabled={busy} onClick={() => void run(async () => { await api(`/api/chat/conversations/${summary.id}/status`, 'POST', { status: summary.status === 'open' ? 'closed' : 'open' }); await reload(); })}>
            {summary.status === 'open' ? t('Close it') : t('Open it again')}
          </button>
          <button type="button" className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Block this visitor? Their messages will be refused from now on.'))) void run(async () => { await api(`/api/chat/conversations/${summary.id}/block`, 'POST', {}); await reload(); });
          }}>{t('Block')}</button>
          <button type="button" aria-label={t('Save as a text file')} title={t('Save as a text file')} onClick={() => download(
            `chat-${summary.id}.txt`,
            chatTranscript({ who, email: summary.email, site: summary.siteName, page: summary.page }, lines, { visitor: who, owner: t('You') }, when),
            'text/plain',
          )}><Download aria-hidden="true" /></button>
          <button type="button" className="danger" aria-label={t('Delete')} disabled={busy} onClick={() => {
            if (confirm(t('Delete this conversation and everything in it? This cannot be undone.'))) void run(async () => { await api(`/api/chat/conversations/${summary.id}`, 'DELETE'); onGone(); });
          }}><Trash2 aria-hidden="true" /></button>
        </span>
      </p>
      <h2>{who}</h2>
      <p className="muted">
        {summary.siteName}{summary.page ? ` · ${summary.page}` : ''}
        {summary.email && <> · <a href={`mailto:${summary.email}`}>{summary.email}</a> <button type="button" className="link" aria-label={t('Copy')} onClick={() => void navigator.clipboard.writeText(summary.email).then(() => setCopied(true), () => setCopied(false))}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button></>}
        {summary.contactId && <> · <a href="#/contacts">{t('In your contacts')}</a></>}
        {summary.email && !summary.contactId && <> · <button type="button" className="link" disabled={busy} onClick={() => void run(async () => { await api(`/api/chat/conversations/${summary.id}/contact`, 'POST', {}); await reload(); })}>{t('Save as a contact')}</button></>}
      </p>
      {summary.email && !summary.contactId && <p className="muted">{t('Saving them as a contact only keeps their details. It does not let you email or text them: that needs their own opt-in.')}</p>}
      {summary.kind === 'message' && <p className="notice">{t('They left this message while you were away. Your reply here is shown if they come back to the chat. To be sure they see it, also write to their email address.')}</p>}
      <ErrorNote>{error || loadError}</ErrorNote>
      <div className="chat-log" role="log" aria-label={t('Conversation')}>
        {lines.map((l) => (
          <div key={l.id} className={`chat-line ${l.sender}`}>
            <div className="bubble">{l.body}</div>
            <span className="muted">{when(l.at)}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form className="row end" onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api(`/api/chat/conversations/${summary.id}/reply`, 'POST', { body: text });
          setText('');
          version.current = -1;
          await load();
          await reload();
        });
      }}>
        {canned.length > 0 && (
          <label>{t('Quick reply')}
            <select value="" onChange={(e) => { const q = canned.find((c) => c.title === e.target.value); if (q) setText((now) => (now ? `${now}\n${q.text}` : q.text).slice(0, 2000)); }}>
              <option value="">{t('Choose one…')}</option>
              {canned.map((c) => <option key={c.title} value={c.title}>{c.title}</option>)}
            </select>
          </label>
        )}
        <label className="grow">{t('Your reply')}
          <textarea required rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
          }} />
        </label>
        <button className="primary" disabled={busy || !text.trim()}>{t('Send')}</button>
      </form>
    </div>
  );
}

function Sites({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  const [form, setForm] = useState({ name: '', origins: '' });
  const [copied, setCopied] = useState('');
  const snippet = (s: Site) => `<script src="${data.address}/chat/widget.js" data-key="${s.key}" async></script>`;
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(text), () => setCopied(''));
  const [block, setBlock] = useState({ kind: 'word', value: '' });
  const [quick, setQuick] = useState({ title: '', text: '' });
  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      <div className="card">
        <h2>{t('Add a website')}</h2>
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/chat/sites', 'POST', form); setForm({ name: '', origins: '' }); await reload(); }); }}>
          <div className="grid">
            <label>{t('Name')}<input required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>{t('Website addresses that may show the chat')}<input required placeholder="https://www.example.com" value={form.origins} onChange={(e) => setForm({ ...form, origins: e.target.value })} /></label>
          </div>
          <p className="muted">{t('Separate several with spaces. Only pages on these addresses can use the chat. Use https://*.example.com for every subdomain.')}</p>
          <button className="primary" disabled={busy}>{t('Add website')}</button>
        </form>
      </div>
      {data.sites.map((s) => <SiteCard key={s.id} site={s} snippet={snippet(s)} copied={copied === snippet(s)} copy={() => void copy(snippet(s))} reload={reload} />)}
      <HoursCard hours={data.hours} reload={reload} />
      <div className="card">
        <h2>{t('Quick replies')}</h2>
        <p className="muted">{t('Answers you send often. Choose one while replying, then change it if you like before sending.')}</p>
        <ul className="list">
          {data.canned.map((c) => (
            <li key={c.title} className="row between">
              <span><strong>{c.title}</strong><br /><span className="muted">{c.text}</span></span>
              <button type="button" disabled={busy} onClick={() => void run(async () => { await api(`/api/chat/canned?title=${encodeURIComponent(c.title)}`, 'DELETE'); await reload(); })}>{t('Remove')}</button>
            </li>
          ))}
        </ul>
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/chat/canned', 'POST', quick); setQuick({ title: '', text: '' }); await reload(); }); }}>
          <label>{t('Name')}<input required maxLength={40} value={quick.title} onChange={(e) => setQuick({ ...quick, title: e.target.value })} /></label>
          <label>{t('Words to send')}<textarea required rows={3} maxLength={2000} value={quick.text} onChange={(e) => setQuick({ ...quick, text: e.target.value })} /></label>
          <button disabled={busy}>{t('Add')}</button>
        </form>
      </div>
      <div className="card">
        <h2>{t('Refuse messages')}</h2>
        <p className="muted">{t('Block an email address, a whole email domain, or a word. Messages that match are refused, and the visitor is told only that it could not be sent. You can also block a visitor from their conversation.')}</p>
        <ul className="list">
          {data.blocks.map((b) => (
            <li key={`${b.kind}:${b.value}`} className="row between">
              <span>{b.kind === 'word' ? t('Word') : t('Email')}: <code>{b.value}</code></span>
              <button type="button" disabled={busy} onClick={() => void run(async () => { await api(`/api/chat/blocks?kind=${b.kind}&value=${encodeURIComponent(b.value)}`, 'DELETE'); await reload(); })}>{t('Remove')}</button>
            </li>
          ))}
        </ul>
        <form className="row end" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/chat/blocks', 'POST', block); setBlock({ ...block, value: '' }); await reload(); }); }}>
          <label>{t('Block')}
            <select value={block.kind} onChange={(e) => setBlock({ ...block, kind: e.target.value })}>
              <option value="word">{t('Word')}</option>
              <option value="email">{t('Email')}</option>
            </select>
          </label>
          <label className="grow">{t('Word, address or domain')}<input required maxLength={200} value={block.value} onChange={(e) => setBlock({ ...block, value: e.target.value })} /></label>
          <button disabled={busy}>{t('Add')}</button>
        </form>
      </div>
    </>
  );
}

function SiteCard({ site, snippet, copied, copy, reload }: { site: Site; snippet: string; copied: boolean; copy: () => void; reload: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  const [form, setForm] = useState({ name: site.name, origins: site.origins.join(' '), retainDays: String(site.retainDays), enabled: site.enabled, color: site.color, greeting: site.greeting });
  return (
    <div className="card">
      <h2>{site.name}</h2>
      <ErrorNote>{error}</ErrorNote>
      <p>{t('Put this on every page where the chat should appear, just before the closing body tag:')}</p>
      <p className="row"><code className="secret">{snippet}</code>
        <button type="button" aria-label={t('Copy')} onClick={copy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button></p>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/api/chat/sites/${site.id}`, 'PUT', { ...form, retainDays: Number(form.retainDays) }); await reload(); }); }}>
        <div className="grid">
          <label>{t('Name')}<input required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>{t('Website addresses that may show the chat')}<input required value={form.origins} onChange={(e) => setForm({ ...form, origins: e.target.value })} /></label>
          <label>{t('Delete conversations after this many days (0 keeps them)')}<input type="number" min={0} max={3650} value={form.retainDays} onChange={(e) => setForm({ ...form, retainDays: e.target.value })} /></label>
        </div>
        <div className="grid">
          <label>{t('Button color (leave empty for purple)')}
            <span className="row"><input type="color" aria-label={t('Pick a color')} value={form.color || '#6d28d9'} onChange={(e) => setForm({ ...form, color: e.target.value })} />
              <input maxLength={7} placeholder="#6d28d9" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></span>
          </label>
          <label>{t('First line shown while you are here (optional)')}<input maxLength={300} value={form.greeting} onChange={(e) => setForm({ ...form, greeting: e.target.value })} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> {t('Show the chat on this website')}</label>
        <p className="row">
          <button className="primary" disabled={busy}>{t('Save')}</button>
          <button type="button" className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Remove this website and all its conversations? The chat disappears from it. This cannot be undone.'))) void run(async () => { await api(`/api/chat/sites/${site.id}`, 'DELETE'); await reload(); });
          }}>{t('Remove website')}</button>
        </p>
      </form>
    </div>
  );
}

function HoursCard({ hours, reload }: { hours: Hours; reload: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  const [form, setForm] = useState<Hours>({ ...hours, zone: hours.enabled ? hours.zone : Intl.DateTimeFormat().resolvedOptions().timeZone });
  const names = [0, 1, 2, 3, 4, 5, 6].map((d) => [d, new Date(Date.UTC(2000, 0, 2 + d)).toLocaleDateString(language, { weekday: 'short', timeZone: 'UTC' })] as const);
  return (
    <div className="card">
      <h2>{t('Opening hours')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <p className="muted">{t('Outside these hours visitors are asked to leave a message, even if you have Shoutfetti open.')}</p>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/chat/hours', 'PUT', form); await reload(); }); }}>
        <label className="check"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> {t('Only chat during set hours')}</label>
        {form.enabled && (
          <>
            <fieldset className="row">
              <legend>{t('Days')}</legend>
              {names.map(([d, label]) => (
                <label key={d} className="check"><input type="checkbox" checked={form.days.includes(d)} onChange={(e) => setForm({ ...form, days: e.target.checked ? [...form.days, d] : form.days.filter((x) => x !== d) })} /> {label}</label>
              ))}
            </fieldset>
            <div className="grid">
              <label>{t('From')}<input type="time" required value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></label>
              <label>{t('To')}<input type="time" required value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></label>
              <label>{t('Time zone')}<input required value={form.zone} onChange={(e) => setForm({ ...form, zone: e.target.value })} /></label>
            </div>
          </>
        )}
        <button className="primary" disabled={busy}>{t('Save')}</button>
      </form>
    </div>
  );
}
