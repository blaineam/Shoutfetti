// The Plan and billing screen's body, drawn from a PlanView so every state can be built and tested before billing exists.
import type { PlanState, PlanView } from '../plan.ts';
import { Section } from '../ui.tsx';
import { formatDate, msg, t } from '../i18n.ts';

const NAMES: Record<string, string> = { trial: msg('Free trial'), starter: msg('Starter'), 'pooled-social': msg('Pooled social') };
const LABELS: Record<string, string> = { Storage: msg('Storage'), 'Posts through the service': msg('Posts through the service') };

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

export function PlanPanel({ plan }: { plan: PlanView }) {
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
                    <span>{t(LABELS[u.label] ?? u.label)}</span>
                    <span className="muted">{u.limit ? t('{used} of {limit}', { used: amount(u.unit, u.used), limit: amount(u.unit, u.limit) }) : t('Used: {used}', { used: amount(u.unit, u.used) })}</span>
                  </span>
                  {u.limit && <progress max={u.limit} value={Math.min(u.used, u.limit)} aria-label={t(LABELS[u.label] ?? u.label)} />}
                </li>
              ))}
            </ul>
          </>
        )}
        {changes.filter(([, relevant]) => relevant).length > 0 && (
          <>
            <h3>{t('Changes')}</h3>
            <ul className="list">
              {changes.filter(([, relevant]) => relevant).map(([label]) => (
                <li key={label} className="row between"><span>{label}</span><span className="muted">{plan.billingOpen ? '' : t('Available when billing opens.')}</span></li>
              ))}
            </ul>
          </>
        )}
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
      <p className="muted support-note">{t('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')}</p>
    </>
  );
}
