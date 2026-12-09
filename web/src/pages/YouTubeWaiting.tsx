// The YouTube videos waiting for their time: check each title and the made-for-kids answer before they go out.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { formatDate, t } from '../i18n.ts';

interface Waiting { postId: number; accountId: number; account: string; scheduledAt: number; content: string; title: string; madeForKids: boolean | null }

export function YouTubeWaiting() {
  const [list, setList] = useState<Waiting[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const { run, busy, error } = useAction();
  const load = useCallback(async () => {
    try { setList(await api<Waiting[]>('/api/social/youtube/waiting')); } catch { /* the rest of the page says what is wrong */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!list.length) return null;
  const key = (w: Waiting) => `${w.postId}-${w.accountId}`;
  const save = (w: Waiting, change: { title?: string; madeForKids?: boolean }) =>
    run(async () => { setList(await api<Waiting[]>(`/api/social/posts/${w.postId}/youtube/${w.accountId}`, 'PUT', change)); });
  const all = (madeForKids: boolean) => run(async () => { setList(await api<Waiting[]>('/api/social/youtube/kids', 'POST', { madeForKids })); });
  return (
    <section className="card">
      <h2>{t('YouTube videos waiting')}</h2>
      <p className="muted">{t('Check each title, and say whether the video is made for kids. They can be changed until the video is sent.')}</p>
      <ErrorNote>{error}</ErrorNote>
      <p className="row">
        <button type="button" disabled={busy} onClick={() => void all(false)}>{t('None are made for kids')}</button>
        <button type="button" disabled={busy} onClick={() => void all(true)}>{t('All are made for kids')}</button>
      </p>
      <ul className="list">
        {list.map((w) => (
          <li key={key(w)}>
            <form className="row" onSubmit={(e) => { e.preventDefault(); void save(w, { title: titles[key(w)] ?? w.title }); }}>
              <span className="muted">{formatDate(w.scheduledAt)}</span>
              <input
                aria-label={t('YouTube title')} maxLength={100} required value={titles[key(w)] ?? w.title}
                onChange={(e) => setTitles({ ...titles, [key(w)]: e.target.value })}
              />
              <button disabled={busy || (titles[key(w)] ?? w.title) === w.title}>{t('Save title')}</button>
              <label className="row">
                <input type="checkbox" checked={w.madeForKids === true} disabled={busy} onChange={(e) => void save(w, { madeForKids: e.target.checked })} />
                {t('Made for kids')}
              </label>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
