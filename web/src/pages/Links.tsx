import { Check, Copy, Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, useLoad } from '../api.ts';
import { EmptyState, ErrorNote, PageHead, useAction, when } from '../ui.tsx';
import { t } from '../i18n.ts';

interface Link { code: string; url: string; label: string; clicks: number; lastClick: string; createdAt: string; short: string }

export function Links() {
  const links = useLoad<Link[]>('/api/links');
  const [form, setForm] = useState({ url: '', label: '' });
  const [copied, setCopied] = useState('');
  const { run, busy, error } = useAction();
  const make = () => run(async () => {
    const made = await api<Link>('/api/links', 'POST', form);
    setForm({ url: '', label: '' });
    await links.reload();
    await copy(made.short);
  });
  const copy = async (text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text).then(() => setCopied(text), () => setCopied(''));
  };
  return (
    <>
      <PageHead title={t('Short links')} subtitle={t('Make a long link short, on your own address, so texts and posts stay short. You see how many people followed each one.')} />
      <ErrorNote>{error || links.error}</ErrorNote>
      <form className="card" onSubmit={(e) => { e.preventDefault(); void make(); }}>
        <h2>{t('Make a short link')}</h2>
        <div className="grid">
          <label>{t('The long link')}<input type="url" required placeholder="https://" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></label>
          <label>{t('A name to remember it by (optional)')}<input maxLength={80} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
        </div>
        <p className="muted">{t('Carriers often block links from the public shorteners that many people share. These are on your own address, which they do not. Anyone with the link can follow it.')}</p>
        <p><button className="primary" disabled={busy}>{t('Make it and copy it')}</button></p>
      </form>
      <div className="card">
        <h2>{t('Your short links')}</h2>
        {links.data?.length === 0 && <EmptyState icon={Link2} title={t('No short links yet.')}>{t('A short link goes in a text or a post, and counts how many people open it.')}</EmptyState>}
        <ul className="list">
          {links.data?.map((l) => (
            <li key={l.code}>
              <p className="row between" style={{ margin: 0 }}>
                <span><strong>{l.label || l.short || l.code}</strong><br /><code>{l.short}</code></span>
                <span className="row">
                  <button type="button" aria-label={t('Copy')} disabled={!l.short} onClick={() => void copy(l.short)}>{copied === l.short ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button>
                  <button type="button" className="danger" aria-label={t('Delete')} disabled={busy} onClick={() => {
                    if (confirm(t('Delete this short link? Anyone who follows it afterwards finds nothing.'))) void run(async () => { await api(`/api/links/${l.code}`, 'DELETE'); await links.reload(); });
                  }}><Trash2 aria-hidden="true" /></button>
                </span>
              </p>
              <p className="muted" style={{ margin: 0, overflowWrap: 'anywhere' }}>{l.url}</p>
              <p className="muted" style={{ margin: 0 }}>{t('{count} clicks', { count: l.clicks })}{l.lastClick ? ` · ${t('last {when}', { when: when(Date.parse(l.lastClick)) })}` : ''}</p>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
