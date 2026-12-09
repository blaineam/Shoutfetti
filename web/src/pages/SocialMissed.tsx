// Posts whose time went by without being sent, with one press to move each to the next open time.
import { useCallback, useEffect, useState } from 'react';
import type { MissedPost, SocialAccount } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { formatDate, t, tm } from '../i18n.ts';

export function SocialMissed({ accounts, reload }: { accounts: SocialAccount[]; reload: () => void }) {
  const [missed, setMissed] = useState<MissedPost[]>([]);
  const [off, setOff] = useState<Array<{ from: number; to: number }>>([]);
  const { run, busy, error } = useAction();
  const load = useCallback(async () => {
    try {
      setMissed(await api<MissedPost[]>('/api/social/missed'));
      setOff(await api<Array<{ from: number; to: number }>>('/api/social/downtime'));
    } catch { /* the rest of the page says what is wrong */ }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(timer);
  }, [load]);
  const lastOff = off.at(-1);
  if (!missed.length) return lastOff ? <p className="muted" role="status">{t('Shoutfetti was not running from {from} to {to}. Nothing was missed.', { from: formatDate(lastOff.from), to: formatDate(lastOff.to) })}</p> : null;
  const move = (path: string) => run(async () => { setMissed(await api<MissedPost[]>(path, 'POST', {})); reload(); });
  return (
    <section className="card attention" aria-labelledby="missed-title">
      <div className="row between">
        <h2 id="missed-title">{t('Missed posts')}</h2>
        {missed.length > 1 && <button type="button" className="primary" disabled={busy} onClick={() => void move('/api/social/missed/reschedule-all')}>{t('Reschedule all missed')}</button>}
      </div>
      <p className="muted">{t('Shoutfetti could not send these at their time. Move each to the next open time.')}</p>
      {lastOff && <p className="muted">{t('Shoutfetti was not running from {from} to {to}.', { from: formatDate(lastOff.from), to: formatDate(lastOff.to) })}</p>}
      <ErrorNote>{error}</ErrorNote>
      <ul className="list">
        {missed.map((m) => (
          <li key={m.id} className="row between">
            <span>
              <strong>{m.accountIds.map((id) => accounts.find((a) => a.id === id)?.name).filter(Boolean).join(', ')}</strong>
              <span className="muted"> {t('Was {was}. Next open time: {next}.', { was: formatDate(m.scheduledAt), next: formatDate(m.suggestedAt) })}</span>
              <span className="muted"> {tm(m.reason)}</span>
            </span>
            <button type="button" disabled={busy} onClick={() => void move(`/api/social/missed/${m.id}/reschedule`)}>{t('Reschedule to the next open slot')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
