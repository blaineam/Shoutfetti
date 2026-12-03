// Sending texts from the owner's own iPhone: connect it, install the shortcut, and see that it is listening.
import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import { api } from '../api.ts';
import { ErrorNote, useAction, when } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

interface Paired {
  setup: string;
}

export function PhoneSetup({ status, onChange }: { status: TextingStatus; onChange: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  // The key is shown once, here, and only while this page stays open.
  const [fresh, setFresh] = useState<Paired | null>(null);
  const [copied, setCopied] = useState(false);
  const { phone } = status;
  const [address, setAddress] = useState(phone.wake.address);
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
          {status.settings.cloudSending && status.cloud.ready && !status.cloud.problem && (
            <p className="notice good">{t('Your Cloudflare Worker is giving texts to your iPhone, so sending keeps working while this computer is off.')}</p>
          )}
          {status.cloud.problem && <p className="notice bad">{tm(status.cloud.problem)}</p>}
          <div className="notice">
            <p><strong>{t('Setup check')}</strong></p>
            <p className="muted">{t('Apple does not let a shortcut make its own automations, so each one is made by hand in Shortcuts. A tick appears only when Shoutfetti has seen it work.')}</p>
            <ul className="list">
              <li>{phone.lastSeen ? '✓ ' : '○ '}{phone.lastSeen ? t('The shortcut has run on your iPhone.') : t('The shortcut has not run yet. Run it once.')}</li>
              {(['stop', 'join', 'yes', 'help', 'start'] as const).map((word) => (
                <li key={word}>{phone.heardWords.includes(word) ? '✓ ' : '○ '}
                  {phone.heardWords.includes(word)
                    ? t('Message automation for {word}: working.', { word: word.toUpperCase() })
                    : t('Message automation for {word}: not seen yet. Have someone text your number {word}.', { word: word.toUpperCase() })}
                </li>
              ))}
              <li>{phone.wake.answeredAt ? '✓ ' : '○ '}
                {phone.wake.answeredAt
                  ? t('Wake-up email: your iPhone ran the shortcut {when}, after a wake-up.', { when: when(phone.wake.answeredAt) })
                  : phone.wake.address ? t('Wake-up email: not seen working yet. Send a wake-up below, then make the Email automation.') : t('Wake-up email: not set up (optional).')}
              </li>
            </ul>
          </div>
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
                <li>{t('Make it listen for replies: in Shortcuts, open Automation, tap New Automation, choose Message, set the message to contain STOP, choose Run Immediately, and pick the Shoutfetti shortcut. Make the same one for JOIN, YES, HELP and START. Then have someone text your number the word HELP.')}</li>
              </ol>
            </div>
          ) : (
            <p className="muted">{t('Lost the setup code? Make a new one. The old one stops working.')}</p>
          )}
          <div className="notice">
            <p><strong>{t('Wake my iPhone by email')}</strong></p>
            <p className="muted">{t('An iPhone cannot run a shortcut every few minutes, so Shoutfetti can email you a short note when texts are waiting. An automation on your iPhone, "When I get an email from {from}", runs the shortcut at once. The email only says how many texts wait, and goes only to the address you give.', { from: phone.wake.from || t('the address Shoutfetti sends from') })}</p>
            {!phone.wake.ready && <p className="muted">{t('Set up your mail server under Email first. Shoutfetti sends the wake-up through it.')}</p>}
            {phone.wake.problem && <div className="notice bad">{phone.wake.problem}</div>}
            <form className="row" onSubmit={(e) => {
              e.preventDefault();
              void run(async () => { await api('/api/texting/phone/wake', 'PUT', { address }); await onChange(); });
            }}>
              <label>{t('Email address my iPhone watches')}<input type="email" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} /></label>
              <button disabled={busy}>{t('Save')}</button>
              <button type="button" disabled={busy || !phone.wake.ready || !phone.wake.address} onClick={() => void run(async () => { await api('/api/texting/phone/wake/test', 'POST', {}); await onChange(); })}>{t('Send a wake-up now')}</button>
            </form>
            {phone.wake.byWorker && <p className="notice good">{t('The Cloudflare Worker sends the wake-up, so it works while this computer is off.')}</p>}
            {!phone.wake.byWorker && status.settings.cloudSending && status.cloud.ready && phone.wake.address && (
              <p className="muted">{t('To send the wake-up while this computer is off, switch on “Let the Cloudflare Worker send my approved email” under Email. The Worker is then given your mail login, sealed.')}</p>
            )}
            {phone.wake.lastAt > 0 && <p className="muted">{t('A wake-up was last sent {when}.', { when: when(phone.wake.lastAt) })}</p>}
          </div>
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
