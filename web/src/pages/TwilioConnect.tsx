// Connects the Twilio number's incoming texts to Shoutfetti, showing what is there first.
import { Check, Link2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { WebhookState } from '../../../src/shared/wizard.ts';
import { api, message } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function TwilioConnect({ onChanged, version = '' }: { onChanged?: (state: WebhookState) => void; version?: string }) {
  const [state, setState] = useState<WebhookState | null>(null);
  const [problem, setProblem] = useState('');
  const { run, busy, error } = useAction();
  const show = (next: WebhookState) => {
    setState(next);
    onChanged?.(next);
  };
  useEffect(() => {
    let current = true;
    api<WebhookState>('/api/texting/webhook').then(
      (next) => { if (current) { show(next); setProblem(''); } },
      (e) => { if (current) setProblem(message(e)); },
    );
    return () => { current = false; };
  }, [version]);
  const connect = () => run(async () => {
    if (state!.current && !confirm(t('This number now sends its texts to another address. Replace it? Whatever uses that address will stop getting them.'))) return;
    show(await api<WebhookState>('/api/texting/webhook', 'POST', { replacing: state!.current }));
  });

  return (
    <div className="connect">
      <ErrorNote>{problem || error}</ErrorNote>
      {state?.warning && <div className="notice bad">{tm(state.warning)}</div>}
      {state?.connected && <p className="issue good"><Check aria-hidden="true" />{t('Incoming texts to this number come to Shoutfetti.')}</p>}
      {state && !state.connected && (
        <>
          {state.blocked ? <div className="notice">{tm(state.blocked)}</div> : (
            <>
              {state.current && <p>{t('Right now, incoming texts to this number go to:')}<code className="secret">{state.current}</code></p>}
              <button type="button" className="primary" disabled={busy} onClick={connect}><Link2 aria-hidden="true" />{state.current ? t('Replace it with Shoutfetti') : t('Connect incoming texts')}</button>
            </>
          )}
        </>
      )}
    </div>
  );
}
