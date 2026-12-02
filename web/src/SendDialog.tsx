import { useState } from 'react';
import type { SendPlan } from '../../src/shared/types.ts';
import { Dialog } from './ui.tsx';
import { t } from './i18n.ts';

export interface SendChoice { sendAt: number; waveSize: number; waveGapMinutes: number }

/** A date-time-local value for a moment, in this device's time zone. */
const localValue = (at: number) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function SendDialog({ plan, email, flyerName, live, busy, plannedFor, cloud, onSend, onPractice, onClose }: {
  plan: SendPlan; email: boolean; flyerName: string | undefined; live: boolean; busy: boolean; plannedFor?: number; cloud?: boolean;
  onSend: (choice: SendChoice) => void; onPractice: () => void; onClose: () => void;
}) {
  const [later, setLater] = useState(plannedFor && plannedFor > Date.now() ? localValue(plannedFor) : '');
  const [timing, setTiming] = useState<'now' | 'later'>(plannedFor && plannedFor > Date.now() ? 'later' : 'now');
  const [waves, setWaves] = useState(false);
  const [waveSize, setWaveSize] = useState(25);
  const [gap, setGap] = useState(30);
  const sendAt = timing === 'later' ? new Date(later).getTime() : 0;
  return (
    <Dialog title={live ? t('Check and send') : t('Practice send')} onClose={onClose}>
      <p><strong>{email ? t('Would be emailed: {count}', { count: plan.eligibleCount }) : t('Would be texted: {count}', { count: plan.eligibleCount })}</strong> · {t('Would be skipped: {count}', { count: plan.skippedCount })}</p>
      {email ? <p>{flyerName ? t('Each includes the flyer “{flyerName}”. ', { flyerName: flyerName }) : ''}{t('Your email provider may charge per message.')}</p> : <p>{plan.pictureMessages ? t('{pictureMessages} picture messages, each with “{flyerName}”.', { pictureMessages: plan.pictureMessages, flyerName: flyerName ?? '' }) : t('{totalSegments} text segments.', { totalSegments: plan.totalSegments })} {plan.estimatedCost === null ? t('Add a price in Settings to see a cost estimate.') : t('Estimated cost ${toFixed}.', { toFixed: plan.estimatedCost.toFixed(2) })}</p>}
      {live ? (
        <>
          <fieldset className="colors">
            <legend>{t('When')}</legend>
            <label className="check"><input type="radio" name="when" checked={timing === 'now'} onChange={() => setTiming('now')} /> {email ? t('Now') : t('As soon as sending hours allow')}</label>
            <label className="check"><input type="radio" name="when" checked={timing === 'later'} onChange={() => setTiming('later')} />{' '}{t('Schedule it')}</label>
          </fieldset>
          {timing === 'later' && <label>{t('Date and time on this device')}<input type="datetime-local" value={later} onChange={(e) => setLater(e.target.value)} /></label>}
          <p><label className="check"><input type="checkbox" checked={waves} onChange={(e) => setWaves(e.target.checked)} />{' '}{t('Send in waves')}</label></p>
          {waves && (
            <div className="grid">
              <label>{t('People per wave')}<input type="number" min={1} value={waveSize} onChange={(e) => setWaveSize(Number(e.target.value))} /></label>
              <label>{t('Minutes between waves')}<input type="number" min={1} value={gap} onChange={(e) => setGap(Number(e.target.value))} /></label>
            </div>
          )}
          {cloud && <p className="notice">{t('It will be sent from Cloudflare, so this computer may go to sleep.')}</p>}
          <p className="notice bad">{email ? t('This sends real email.') : t('This sends real text messages.')}</p>
          <button className="primary" disabled={busy || (timing === 'later' && !sendAt)} onClick={() => onSend({ sendAt: sendAt || 0, waveSize: waves ? waveSize : 0, waveGapMinutes: waves ? gap : 0 })}>
            {timing === 'later' ? t('Schedule for {count}', { count: plan.eligibleCount }) : t('Send to {count}', { count: plan.eligibleCount })}
          </button>
        </>
      ) : (
        <>
          <p className="notice">{t('This is practice. No message leaves this computer.')}</p>
          <button className="primary" disabled={busy} onClick={onPractice}>{t('Record practice send')}</button>
        </>
      )}
    </Dialog>
  );
}
