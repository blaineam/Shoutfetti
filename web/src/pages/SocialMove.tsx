// Moves what SmartPost is holding into the accounts connected directly. Three buttons, one at a time: look, schedule, cancel the originals.
import { useCallback, useEffect, useState } from 'react';
import type { MovePlan, MoveRow } from '../../../src/shared/social.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { PlatformBadge } from './socialParts.tsx';
import { formatDate, t, tm } from '../i18n.ts';

const STATES: Record<MoveRow['state'], () => string> = {
  ready: () => t('Can move'), problem: () => t('Cannot move'), copied: () => t('Scheduled here'),
  confirmed: () => t('Safe to cancel in SmartPost'), done: () => t('Cancelled in SmartPost'),
};

export function SocialMove({ reload }: { reload: () => void }) {
  const [plan, setPlan] = useState<MovePlan | null>(null);
  const [error, setError] = useState('');
  const { run, busy, error: actionError } = useAction();
  const load = useCallback(async () => {
    try {
      setPlan(await api<MovePlan>('/api/social/move'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  const working = plan?.phase === 'reading' || plan?.phase === 'moving' || plan?.phase === 'cancelling';
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [working, load]);
  // When a step ends, the calendar has changed too.
  useEffect(() => { if (plan && !working) reload(); }, [working]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = (state: MoveRow['state']) => plan?.rows.filter((r) => r.state === state).length ?? 0;
  const [ready, problems, copied, confirmed, done] = (['ready', 'problem', 'copied', 'confirmed', 'done'] as const).map(count);
  const cents = plan?.rows.filter((r) => r.state === 'ready').reduce((sum, r) => sum + r.cents, 0) ?? 0;
  const post = (path: string, body: unknown) => run(async () => { setPlan(await api<MovePlan>(`/api/social/move/${path}`, 'POST', body)); });

  return (
    <section className="card">
      <h2>{t('Move your SmartPost posts into Shoutfetti')}</h2>
      <p className="muted">{t('Copies every post still waiting in SmartPost into the accounts you connected directly. Nothing in SmartPost is cancelled until you say so, and only for posts whose copy is scheduled here.')}</p>
      <ErrorNote>{error || actionError || (plan?.problem ? tm(plan.problem) : '')}</ErrorNote>
      {working && <p role="status">{plan?.phase === 'reading' ? t('Looking at post {done} of {total}…', { done: plan!.done, total: plan!.total }) : t('Working… {done} of {total}', { done: plan!.done, total: plan!.total })}</p>}
      {plan && plan.rows.length > 0 && !working && (
        <>
          <p>{t('Can move: {ready}. Cannot move: {problems}. Scheduled here: {copied}. Safe to cancel in SmartPost: {confirmed}. Cancelled in SmartPost: {done}.', { ready, problems, copied, confirmed, done })}</p>
          {plan.skipped > 0 && <p className="muted">{t('{count} posts that are already published, failed or past are left alone.', { count: plan.skipped })}</p>}
          {cents > 0 && <p className="muted">{t('X will bill about {amount} for the posts that can move.', { amount: (cents / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD' }) })}</p>}
          {plan.notes.map((n) => <p key={n} className="muted">{tm(n)}</p>)}
        </>
      )}
      <p className="row">
        <button type="button" disabled={busy || working} onClick={() => void post('preview', {})}>{t('Check what can move')}</button>
        {ready > 0 && !working && (
          <button type="button" className="primary" disabled={busy} onClick={() => {
            if (confirm(t('Schedule {count} posts in Shoutfetti? Nothing is cancelled in SmartPost yet.', { count: ready }))) void post('apply', { digest: plan!.digest });
          }}>{t('Schedule {count} posts in Shoutfetti', { count: ready })}</button>
        )}
        {confirmed > 0 && !working && (
          <button type="button" className="danger" disabled={busy} onClick={() => {
            if (confirm(t('Cancel {count} posts in SmartPost? This cannot be undone.', { count: confirmed }))) void post('finish', { cancel: true });
          }}>{t('Cancel {count} posts in SmartPost', { count: confirmed })}</button>
        )}
      </p>
      {plan && plan.rows.length > 0 && (
        <ul className="list">
          {plan.rows.map((r) => (
            <li key={r.key}>
              <div className="row between">
                <span className="row">
                  {r.routes.map((x, i) => <PlatformBadge key={i} platform={x.platform} />)}
                  <strong>{formatDate(r.scheduledAt)}</strong>
                  <span className="badge">{STATES[r.state]()}</span>
                </span>
              </div>
              <p className="muted">{r.content}</p>
              {r.routes.map((x, i) => <p key={i} className="muted">{t('{from} to {to}', { from: x.from, to: x.to })}</p>)}
              {r.titles.map((title) => <p key={title} className="muted">{t('YouTube title: {title}', { title })}</p>)}
              {r.problems.map((p) => <p key={p} className="badge bad">{tm(p)}</p>)}
              {r.warnings.map((w) => <p key={w} className="muted">{tm(w)}</p>)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
