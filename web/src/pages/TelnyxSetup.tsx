// Connecting a Telnyx account: a cheaper way to send than Twilio, with the same US registration rules.
import { useState } from 'react';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function TelnyxSetup({ status, onChange }: { status: TextingStatus; onChange: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  const [form, setForm] = useState({ apiKey: '', publicKey: '', number: status.telnyx.number });
  const [note, setNote] = useState('');
  const act = (done: string, work: () => Promise<unknown>) => run(async () => {
    setNote('');
    await work();
    await onChange();
    dispatchEvent(new Event('texting-changed'));
    setNote(done);
  });
  return (
    <form className="card" onSubmit={(e) => {
      e.preventDefault();
      void act(t('Telnyx details saved. Now test the connection.'), async () => { await api('/api/texting/telnyx', 'PUT', form); setForm({ ...form, apiKey: '' }); });
    }}>
      <h2>{t('Telnyx account')}</h2>
      <ErrorNote>{error}</ErrorNote>
      {note && <div className="notice good" role="status">{note}</div>}
      <p className="muted">{t('Telnyx usually charges less per text than Twilio, and has the same US registration step. Saving changes switches real texting off until you turn it on again.')}</p>
      <div className="grid">
        <label>{t('API key')}<input type="password" autoComplete="off" value={form.apiKey} placeholder={status.telnyx.hasKey ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} /></label>
        <label>{t('Your Telnyx phone number')}<input type="tel" value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} /></label>
        <label>{t('Public key (from Telnyx, for checking messages are really from them)')}<input autoComplete="off" value={form.publicKey} placeholder={status.telnyx.publicKey ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setForm({ ...form, publicKey: e.target.value })} /></label>
      </div>
      <p className="row">
        <button disabled={busy}>{t('Save Telnyx details')}</button>
        <button type="button" disabled={busy || !status.telnyx.hasKey} onClick={() => act(t('The connection works.'), () => api('/api/texting/test-connection', 'POST', {}))}>{t('Test connection')}</button>
      </p>
      <h3>{t('Tell Telnyx where to send replies')}</h3>
      <p className="muted">{t('In the Telnyx portal, open your messaging profile and set its webhook URL to this address, with API version 2:')}</p>
      <code className="secret">{status.telnyx.webhookUrl}</code>
      <p className="muted">{status.warnings.filter((w) => /Telnyx/.test(w)).map((w) => tm(w)).join(' ')}</p>
    </form>
  );
}
