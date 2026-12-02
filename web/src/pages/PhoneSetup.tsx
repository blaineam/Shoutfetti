// Sending texts from the owner's own iPhone: connect it, install the shortcut, and see that it is listening.
import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction, when } from '../ui.tsx';
import { t } from '../i18n.ts';

interface Paired {
  setup: string;
}

export function PhoneSetup({ status, onChange }: { status: TextingStatus; onChange: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  // The key is shown once, here, and only while this page stays open.
  const [fresh, setFresh] = useState<Paired | null>(null);
  const [copied, setCopied] = useState(false);
  const { phone } = status;
  const pair = () => run(async () => {
    setFresh(await api<Paired>('/api/texting/phone/pair', 'POST', {}));
    setCopied(false);
    await onChange();
    dispatchEvent(new Event('texting-changed'));
  });
  const unpair = () => run(async () => {
    setFresh(null);
    await api('/api/texting/phone', 'DELETE');
    await onChange();
    dispatchEvent(new Event('texting-changed'));
  });
  const copy = async () => {
    if (!fresh) return;
    await navigator.clipboard.writeText(fresh.setup).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="card">
      <h2><Smartphone size={18} aria-hidden /> {t('Your iPhone')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <p className="muted">{t('Texts go out from your own phone number, by your iPhone’s Shortcuts app. Apple only lets a shortcut send once you have run it, so you tap it, or set it to run at times you choose. Texts and sign-up confirmations wait until it runs.')}</p>
      {!phone.paired && <p><button className="primary" disabled={busy} onClick={pair}>{t('Connect my iPhone')}</button></p>}
      {phone.paired && (
        <>
          <ul className="list">
            <li>{phone.lastSeen ? t('Your iPhone last checked in {when}.', { when: when(phone.lastSeen) }) : t('Your iPhone has not checked in yet.')}</li>
            <li>{phone.heardAt ? t('It last passed on a reply {when}.', { when: when(phone.heardAt) }) : t('It has not passed on a reply yet.')}</li>
            <li>{t('{waiting} text(s) waiting for it, {withPhone} taken and not yet reported.', { waiting: phone.waiting, withPhone: phone.withPhone })}</li>
          </ul>
          {fresh ? (
            <div className="notice good">
              <p><strong>{t('Set up your iPhone')}</strong></p>
              <ol>
                <li>{t('On your iPhone, open this page and tap Get Shortcut:')} <a href="/shortcut" target="_blank" rel="noreferrer">{`${status.joinUrl.replace(/\/join$/, '')}/shortcut`}</a></li>
                <li>{t('When it asks for the setup code, paste this one. It is shown only now.')}<br />
                  <code className="secret">{fresh.setup}</code>{' '}
                  <button type="button" onClick={() => void copy()}>{copied ? t('Copied') : t('Copy')}</button>
                </li>
                <li>{t('Run the shortcut once, and allow it to send messages.')}</li>
                <li>{t('Make it listen for replies: in Shortcuts, open Automation, tap New Automation, choose Message, leave the sender empty, choose Run Immediately, and pick the Shoutfetti shortcut. Then have someone text your number.')}</li>
              </ol>
            </div>
          ) : (
            <p className="muted">{t('Lost the setup code? Make a new one. The old one stops working.')}</p>
          )}
          <p className="row">
            <button disabled={busy} onClick={() => { if (confirm(t('Make a new setup code? The shortcut on your iPhone stops working until you paste it in.'))) void pair(); }}>{t('Make a new setup code')}</button>
            <button className="danger" disabled={busy} onClick={() => { if (confirm(t('Disconnect your iPhone? Texting is switched off.'))) void unpair(); }}>{t('Disconnect')}</button>
          </p>
        </>
      )}
      <details>
        <summary>{t('What to know before using your own number')}</summary>
        <ul>
          <li>{t('Replies and STOPs only reach Shoutfetti while the shortcut’s Message automation works. Test it, and do not send until it does.')}</li>
          <li>{t('Phone companies may slow down or block a personal line that sends many marketing texts. This suits a few hundred people, not thousands.')}</li>
          <li>{t('Pictures go as a link, which Messages shows as the picture.')}</li>
          <li>{t('Shoutfetti cannot see whether a text was delivered, only whether the shortcut sent it.')}</li>
          <li>{t('Your iPhone needs the internet, and Shoutfetti needs its public https address.')}</li>
        </ul>
      </details>
    </div>
  );
}
