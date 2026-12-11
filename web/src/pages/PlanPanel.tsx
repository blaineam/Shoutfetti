// The Plan and billing screen's body, drawn from a PlanView so every state can be built and tested before billing exists.
import type { PlanState, PlanView } from '../plan.ts';
import { ErrorNote, Section } from '../ui.tsx';
import { formatDate, msg, t } from '../i18n.ts';

const NAMES: Record<string, string> = { trial: msg('Free trial'), starter: msg('Starter'), 'pooled-social': msg('Pooled social') };
const LABELS: Record<string, string> = { Storage: msg('Storage'), 'Posts through the service': msg('Posts through the service') };
const NETWORKS: Record<string, string> = { x: 'X', youtube: 'YouTube', meta: 'Facebook', instagram: 'Instagram', threads: 'Threads' };

/** `x:posts` and its kin, in words. X counts an allowance, not posts: a post with a link uses 14 units. */
function usageLabel(label: string): { name: string; hint: string } {
  const [network = '', kind] = label.split(':');
  if (kind !== 'posts') return { name: t(LABELS[label] ?? label), hint: '' };
  if (network === 'x') return { name: t('X allowance'), hint: t('A post with a link counts as 14.') };
  if (network === 'youtube') return { name: t('YouTube uploads'), hint: '' };
  return { name: t('{network} posts', { network: NETWORKS[network] ?? network }), hint: '' };
}
const price = (cents: number) => `$${(cents / 100).toFixed(2)}`;

const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);
const amount = (unit: 'bytes' | 'posts', n: number) => (unit === 'bytes' ? size(n) : String(n));

function line(plan: PlanView): string {
  const when = plan.endsAt ? formatDate(plan.endsAt) : '';
  const states: Record<PlanState, string> = {
    trial: when ? t('Your trial ends {when}.', { when }) : t('You are on the free trial. Nothing is charged.'),
    active: plan.cancelling && when ? t('Your plan ends {when}. You can resume it until then.', { when }) : when ? t('Your plan renews {when}.', { when }) : t('Your plan is active.'),
    grace: t('The last payment did not go through. Your workspace stays open until {when}.', { when }),
    expired: t('Your plan ended. Your data is kept and nothing is deleted. You can export it at any time.'),
    refunded: t('Your last payment was refunded.'),
    store: t('Your plan is managed in the {store}. Change or cancel it there.', { store: plan.store ?? '' }),
  };
  return states[plan.state];
}

export type PlanAction = { kind: 'checkout' | 'change'; plan: string; period: 'monthly' | 'yearly' } | { kind: 'portal' | 'cancel' | 'resume' };

export function PlanPanel({ plan, act = () => undefined, busy = false, error = '' }: { plan: PlanView; act?: (action: PlanAction) => void; busy?: boolean; error?: string }) {
  const changes: Array<[string, boolean]> = plan.state === 'store' ? [] : [
    [t('Change plan'), true], [plan.period === 'yearly' ? t('Switch to monthly billing') : t('Switch to yearly billing'), plan.period !== null],
    [plan.cancelling ? t('Resume plan') : t('Cancel at the end of the period'), plan.state === 'active'], [t('Update payment method'), plan.state !== 'trial'],
  ];
  return (
    <>
      <Section title={t('Your plan')} hint={line(plan)}>
        <p><strong>{t(NAMES[plan.key] ?? msg('Free trial'))}</strong></p>
        {plan.usage.length > 0 && (
          <>
            <h3>{t('Usage')}</h3>
            <ul className="list usage">
              {plan.usage.map((u) => (
                <li key={u.label}>
                  <span className="row between">
                    <span>{usageLabel(u.label).name}</span>
                    <span className="muted">{u.limit ? t('{used} of {limit}', { used: amount(u.unit, u.used), limit: amount(u.unit, u.limit) }) : t('Used: {used}', { used: amount(u.unit, u.used) })}</span>
                  </span>
                  {u.limit && <progress max={u.limit} value={Math.min(u.used, u.limit)} aria-label={usageLabel(u.label).name} />}
                  {usageLabel(u.label).hint && <small className="muted">{usageLabel(u.label).hint}</small>}
                </li>
              ))}
            </ul>
          </>
        )}
        {plan.state === 'store' && plan.manageUrl && <p><a className="button" href={plan.manageUrl} target="_blank" rel="noopener noreferrer">{t('Manage in the {store}', { store: plan.store ?? '' })}</a></p>}
        {plan.complimentary && <p className="muted">{t('This plan has nothing to pay.')}</p>}
        {!plan.complimentary && plan.billingOpen && plan.can && <Buttons plan={plan} act={act} busy={busy} />}
        {!plan.complimentary && !plan.billingOpen && changes.filter(([, relevant]) => relevant).length > 0 && (
          <>
            <h3>{t('Changes')}</h3>
            <ul className="list">
              {changes.filter(([, relevant]) => relevant).map(([label]) => (
                <li key={label} className="row between"><span>{label}</span><span className="muted">{t('Available when billing opens.')}</span></li>
              ))}
            </ul>
          </>
        )}
        <ErrorNote>{error}</ErrorNote>
        {!plan.billingOpen && <p className="muted">{t('Billing is not set up yet, so nothing is charged. You can leave at any time and take your data with you.')}</p>}
      </Section>
      <Section title={t('Your data')} hint={t('Export it or move it to your own copy of Shoutfetti whenever you like.')}>
        <p className="row">
          <a className="button" href="#/settings/data">{t('Go to Data')}</a>
          <a className="button" href="/cp/account">{t('Open your account page')}</a>
        </p>
      </Section>
      <Section title={t('Close your workspace')} hint={t('Deleting it removes your data and its keys for good. This is on your account page, and asks you to confirm.')} danger>
        <a className="button danger" href="/cp/account">{t('Delete this workspace')}</a>
      </Section>
      <p className="muted support-note">{plan.notes?.optional ?? t('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')}</p>
    </>
  );
}

/** Only the actions the control plane says it will accept now. */
function Buttons({ plan, act, busy }: { plan: PlanView; act: (action: PlanAction) => void; busy: boolean }) {
  const can = plan.can!;
  const choose = can.checkout || can.change;
  const kind = can.checkout ? 'checkout' : 'change';
  return (
    <>
      {choose && (plan.offers ?? []).length > 0 && (
        <>
          <h3>{can.checkout ? t('Choose a plan') : t('Change plan')}</h3>
          <div className="row">
            {(plan.offers ?? []).flatMap((o) => (['monthly', 'yearly'] as const).map((period) => {
              const current = o.key === plan.key && period === plan.period;
              const label = period === 'monthly'
                ? t('{plan}, {price} a month', { plan: t(NAMES[o.key] ?? o.key), price: price(o.monthlyCents) })
                : t('{plan}, {price} a year', { plan: t(NAMES[o.key] ?? o.key), price: price(o.yearlyCents) });
              return <button key={`${o.key}-${period}`} disabled={busy || current} onClick={() => act({ kind, plan: o.key, period })}>{label}</button>;
            }))}
          </div>
        </>
      )}
      <div className="row">
        {can.portal && <button disabled={busy} onClick={() => act({ kind: 'portal' })}>{t('Update payment method')}</button>}
        {can.cancel && <button className="danger" disabled={busy} onClick={() => { if (confirm(t('Cancel at the end of the period? You keep your plan until then.'))) act({ kind: 'cancel' }); }}>{t('Cancel at the end of the period')}</button>}
        {can.resume && <button className="primary" disabled={busy} onClick={() => act({ kind: 'resume' })}>{t('Resume plan')}</button>}
      </div>
    </>
  );
}
