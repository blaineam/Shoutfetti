import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { LANGUAGES, chooseLanguage, savedLanguage, t, type Language } from '../i18n.ts';
import { openOutside, useDesktop } from '../desktop.ts';
import { RestoreMove } from './MoveInstance.tsx';

export async function addPasskey(code: string, label: string) {
  const { options, challengeId } = await api<{ options: Parameters<typeof startRegistration>[0]['optionsJSON']; challengeId: string }>(
    '/api/auth/register/options', 'POST', { code });
  const response = await startRegistration({ optionsJSON: options });
  return api<{ recoveryCodes: string[] | null }>('/api/auth/register/verify', 'POST', { challengeId, response, label });
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <>
      <p>{t('Print these or save them somewhere safe. Each one works once, and they are not shown again. They let you back in if you lose your passkey.')}</p>
      <ul className="codes list">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <p><button type="button" onClick={() => print()}>{t('Print')}</button></p>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{' '}{t('I saved these codes')}</label>
      <p><button className="primary" disabled={!saved} onClick={onDone}>{t('Continue')}</button></p>
    </>
  );
}

function BrowserChoice({ busy, waiting, onChoose }: { busy: boolean; waiting: boolean; onChoose: () => void }) {
  // Some app windows (Linux's WebKitGTK) have no passkeys at all: then the browser is the way, so it is the main button.
  const noPasskeys = !('PublicKeyCredential' in window);
  return waiting
    ? <p className="muted">{t('Waiting for your browser. Finish there, then come back to this window.')}</p>
    : <p><button type="button" className={noPasskeys ? 'primary' : 'link'} disabled={busy} onClick={onChoose}>{t('Use your web browser for the passkey')}</button></p>;
}

export function SignIn({ setupNeeded, onDone }: { setupNeeded: boolean; onDone: () => void }) {
  const [useCode, setUseCode] = useState(false);
  // "npm run setup" opens the browser with the code after "#", which is never sent to the server.
  const [code, setCode] = useState(() => {
    const found = setupNeeded ? location.hash.match(/^#setup=([A-Za-z0-9-]{1,40})$/)?.[1] : undefined;
    return found ?? '';
  });
  useEffect(() => {
    // It is taken out of the address bar once read.
    if (location.hash.startsWith('#setup=')) history.replaceState(null, '', location.pathname);
  }, []);
  const [codes, setCodes] = useState<string[] | null>(null);
  const { run, busy, error } = useAction();
  const withCode = setupNeeded || useCode;
  const desktop = useDesktop();
  const [waiting, setWaiting] = useState(false);
  // The app window cannot always use passkeys. The person's own browser can, and the app collects the sign-in from it.
  const viaBrowser = () => run(async () => {
    const { url, code: handoff } = await api<{ url: string; code: string }>('/__desktop/handoff', 'POST', {});
    await openOutside(setupNeeded && code ? `${url}#setup=${code}` : url);
    setWaiting(true);
    for (let tries = 0; tries < 200; tries++) {
      await new Promise((r) => setTimeout(r, 1500));
      const reply = await api<{ state: string }>(`/__desktop/handoff/${handoff}`, 'POST', {}).catch(() => ({ state: 'expired' }));
      if (reply.state === 'signed-in') {
        if (setupNeeded) location.hash = '#/setup';
        onDone();
        return;
      }
      if (reply.state === 'expired') break;
    }
    setWaiting(false);
    throw new Error(t('That took too long. Try again.'));
  });

  const signIn = () => run(async () => {
    const { options, challengeId } = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>(
      '/api/auth/login/options', 'POST', {});
    const response = await startAuthentication({ optionsJSON: options });
    await api('/api/auth/login/verify', 'POST', { challengeId, response });
    onDone();
  });
  const register = () => run(async () => {
    const result = await addPasskey(code, /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone or iPad' : 'Computer');
    if (result.recoveryCodes) setCodes(result.recoveryCodes);
    else onDone();
  });
  // A brand-new installation goes straight to the setup guide.
  const finishFirstTime = () => {
    if (setupNeeded) location.hash = '#/setup';
    onDone();
  };

  return (
    <div className="center">
      <h1>{t('Shoutfetti')}</h1>
      <div className="card" style={{ marginTop: '1rem' }}>
        <ErrorNote>{error}</ErrorNote>
        {codes ? (
          <><h2>{t('Recovery codes')}</h2><RecoveryCodes codes={codes} onDone={finishFirstTime} /></>
        ) : withCode ? (
          <>
          <form onSubmit={(e) => { e.preventDefault(); void register(); }}>
            <h2>{setupNeeded ? t('Set up your sign-in') : t('Use a recovery code')}</h2>
            <p className="muted">
              {setupNeeded
                ? t('Enter the setup code shown where the Shoutfetti server was started.')
                : t('Enter one recovery code to create a new passkey. Other devices will be signed out.')}
            </p>
            <label>{setupNeeded ? t('Setup code') : t('Recovery code')}
              <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" required />
            </label>
            <p><button className="primary" disabled={busy}>{t('Create passkey')}</button></p>
            {desktop && setupNeeded && <BrowserChoice busy={busy} waiting={waiting} onChoose={viaBrowser} />}
            {!setupNeeded && <button type="button" className="link" onClick={() => setUseCode(false)}>{t('Back to sign in')}</button>}
          </form>
          {setupNeeded && (
            <details>
              <summary>{t('Moving from another Shoutfetti?')}</summary>
              <p className="muted">{t('Restore your data first, then create your sign-in. It uses the setup code above.')}</p>
              <RestoreMove code={code} />
            </details>
          )}
          </>
        ) : (
          <>
            <p><button className="primary" disabled={busy} onClick={signIn}>{t('Sign in with a passkey')}</button></p>
            <button className="link" onClick={() => setUseCode(true)}>{t('Lost your passkey?')}</button>
            {desktop && <BrowserChoice busy={busy} waiting={waiting} onChoose={viaBrowser} />}
          </>
        )}
      </div>
      <select aria-label={t('Language')} value={savedLanguage()} onChange={(e) => chooseLanguage(e.target.value as Language | 'auto')}>
        <option value="auto">{t('Match this device')}</option>
        {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
      </select>
    </div>
  );
}
