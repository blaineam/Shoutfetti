import { useEffect, useState } from 'react';
import { api, useLoad } from '../api.ts';
import { History as HistoryIcon } from 'lucide-react';
import { Dialog, EmptyState, ErrorNote, PageHead, useAction, when } from '../ui.tsx';
import { msg, t, tm } from '../i18n.ts';

interface Run {
  id: number; kind: 'practice' | 'live'; state: string; note: string; nextAt: number; name: string; flyerName: string;
  at: string; actor: string; simulated: number; skipped: number; sent: number; delivered: number; waiting: number;
  failed: number; unknown: number; channel: 'sms' | 'email'; cloud: string;
}
interface Sent { id?: number; contactId: number | null; name: string; body: string; status: string; reason: string }

const STATE: Record<string, [string, string]> = {
  scheduled: [msg('Scheduled'), ''], sending: [msg('Sending'), 'good'], paused: [msg('Paused'), 'warn'], held: [msg('Needs your OK'), 'warn'],
  done: [msg('Finished'), ''], cancelled: [msg('Cancelled'), ''],
};
// Message states, as shown in the details list.
export const MESSAGE_STATES = [msg('simulated'), msg('queued'), msg('sending'), msg('sent'), msg('delivered'), msg('undelivered'), msg('bounced'), msg('failed'), msg('skipped'), msg('cancelled'), msg('unknown')];
const GOOD = new Set(['simulated', 'sent', 'delivered']);

export function History() {
  const runs = useLoad<Run[]>('/api/runs');
  const [open, setOpen] = useState<{ run: Run; messages: Sent[] } | null>(null);
  const { run, busy, error } = useAction();
  useEffect(() => {
    const timer = setInterval(() => void runs.reload(), 5000);
    return () => clearInterval(timer);
  }, [runs.reload]);

  const show = (item: Run) => run(async () => setOpen({ run: item, messages: await api(`/api/runs/${item.id}`) }));
  const control = (item: Run, action: 'pause' | 'resume' | 'cancel') => run(async () => {
    const email = item.channel === 'email';
    const values = { count: item.waiting };
    if (action === 'cancel' && !confirm(email ? t('Cancel the {count} emails still waiting?', values) : t('Cancel the {count} texts still waiting?', values))) return;
    if (action === 'resume' && item.state === 'held' && !confirm(email ? t('This missed its time. Send the {count} waiting emails now?', values) : t('This missed its time. Send the {count} waiting texts now?', values))) return;
    await api(`/api/runs/${item.id}/${action}`, 'POST', {});
    await runs.reload();
  });
  const resolve = (message: Sent, action: 'sent' | 'retry' | 'drop') => run(async () => {
    const email = open!.run.channel === 'email';
    if (action === 'retry' && !confirm(email ? t('If the first try did arrive, they will get it twice. Check your mail provider’s logs first. Send again?') : t('If the first try did arrive, they will get it twice. Check your Twilio logs first. Send again?'))) return;
    await api(`/api/${email ? 'email-outbox' : 'outbox'}/${message.id}/resolve`, 'POST', { action });
    await runs.reload();
    await show(open!.run);
  });

  return (
    <>
      <PageHead title={t('History')} subtitle={t('Every send and practice run, newest first.')} />
      <ErrorNote>{runs.error || error}</ErrorNote>
      <div className="card">
        {runs.data?.length === 0 && <EmptyState icon={HistoryIcon} title={t('Nothing sent or practiced yet.')}>{t('When you send or practice a message, it is listed here.')}</EmptyState>}
        <ul className="list">
          {runs.data?.map((r) => (
            <li key={r.id}>
              <button className="item button" onClick={() => show(r)}>
                <span><strong>{r.name}</strong><br /><span className="muted">{r.channel === 'email' ? t('Email') : t('Text')}{' '}{t('· {when} · by {actor}', { when: when(r.at), actor: r.actor })}{r.flyerName && t(' · flyer: {flyerName}', { flyerName: r.flyerName })}</span></span>
                {r.kind === 'practice' ? (
                  <span className="row"><span className="badge">{t('Practice')}</span><span className="badge good">{t('{simulated} simulated', { simulated: r.simulated })}</span><span className="badge">{t('{skipped} skipped', { skipped: r.skipped })}</span></span>
                ) : (
                  <span className="row">
                    <span className={`badge ${STATE[r.state]?.[1] ?? ''}`}>{t(STATE[r.state]?.[0] ?? r.state)}</span>
                    {r.cloud && <span className="badge">{t('From Cloudflare')}</span>}
                    <span className="badge good">{t('{sent} sent', { sent: r.sent })}{r.channel === 'sms' && t(' ({delivered} delivered)', { delivered: r.delivered })}</span>
                    {r.waiting > 0 && <span className="badge">{t('{waiting} waiting', { waiting: r.waiting })}</span>}
                    {r.failed > 0 && <span className="badge bad">{t('{failed} failed', { failed: r.failed })}</span>}
                    {r.unknown > 0 && <span className="badge warn">{t('{unknown} unclear', { unknown: r.unknown })}</span>}
                    {r.skipped > 0 && <span className="badge">{t('{skipped} skipped', { skipped: r.skipped })}</span>}
                  </span>
                )}
              </button>
              {r.kind === 'live' && !['done', 'cancelled'].includes(r.state) && (
                <>
                  <p className="muted">{tm(r.note)}{r.state === 'scheduled' && t(' Starts {when}.', { when: when(r.nextAt) })}</p>
                  <p className="row">
                    {(r.state === 'sending' || r.state === 'scheduled') && <button className="primary" disabled={busy} onClick={() => control(r, 'pause')}>{t('Pause')}</button>}
                    {(r.state === 'paused' || r.state === 'held') && <button disabled={busy} onClick={() => control(r, 'resume')}>{r.state === 'held' ? t('Send now') : t('Continue')}</button>}
                    <button className="danger" disabled={busy} onClick={() => control(r, 'cancel')}>{t('Cancel send')}</button>
                  </p>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      {open && (
        <Dialog title={open.run.kind === 'practice' ? t('Practice send details') : t('Send details')} onClose={() => setOpen(null)}>
          <ul className="list">
            {open.messages.map((m, i) => (
              <li key={m.id ?? i}>
                <strong>{m.name || t('Unnamed')}</strong>{' '}
                <span className={`badge ${GOOD.has(m.status) ? 'good' : 'warn'}`}>{t(m.status)}{m.reason && `: ${tm(m.reason)}`}</span>
                {m.body && <div className="bubble">{m.body}</div>}
                {m.status === 'unknown' && (
                  <p className="row">
                    <button disabled={busy} onClick={() => resolve(m, 'sent')}>{t('It arrived')}</button>
                    <button disabled={busy} onClick={() => resolve(m, 'retry')}>{t('Send again')}</button>
                    <button disabled={busy} onClick={() => resolve(m, 'drop')}>{t('Leave it')}</button>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
