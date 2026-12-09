// The passkey page for the person's own browser. The desktop app's window cannot always use passkeys, so the app opens this
// page in the browser, the person uses their passkey here, and the app window is signed in (see src/server/desktop.ts).
import { startAuthentication } from '@simplewebauthn/browser';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.ts';
import { loadLanguage, t } from './i18n.ts';
import { addPasskey, RecoveryCodes } from './pages/SignIn.tsx';
import { ErrorNote, useAction } from './ui.tsx';
import './styles.css';
import { applyTheme, savedTheme } from './theme.ts';

applyTheme(savedTheme());

function Handoff() {
  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);
  const [done, setDone] = useState<string[] | 'signed-in' | null>(null);
  const { run, busy, error } = useAction();
  // The setup code was typed or passed on by the app after "#", which is never sent to a server.
  const code = location.hash.match(/^#setup=([A-Za-z0-9-]{1,40})$/)?.[1] ?? '';
  useEffect(() => { void api<{ setupNeeded: boolean }>('/api/auth/status').then((s) => setSetupNeeded(s.setupNeeded)); }, []);
  useEffect(() => { if (location.hash) history.replaceState(null, '', location.pathname); }, []);

  const signIn = () => run(async () => {
    const { options, challengeId } = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/api/auth/login/options', 'POST', {});
    const response = await startAuthentication({ optionsJSON: options });
    await api('/api/auth/login/verify', 'POST', { challengeId, response });
    setDone('signed-in');
  });
  const create = () => run(async () => {
    const result = await addPasskey(code, 'Computer');
    setDone(result.recoveryCodes ?? 'signed-in');
  });

  return (
    <div className="center">
      <h1>{t('Shoutfetti')}</h1>
      <div className="card" style={{ marginTop: '1rem' }}>
        <ErrorNote>{error}</ErrorNote>
        {done === null && setupNeeded !== null && (
          <p>
            <button className="primary" disabled={busy} onClick={setupNeeded ? create : signIn}>
              {setupNeeded ? t('Create passkey') : t('Sign in with a passkey')}
            </button>
          </p>
        )}
        {Array.isArray(done) && (
          <><h2>{t('Recovery codes')}</h2><RecoveryCodes codes={done} onDone={() => setDone('signed-in')} /></>
        )}
        {done === 'signed-in' && <p>{t('Done. You can close this tab and go back to the Shoutfetti app.')}</p>}
      </div>
    </div>
  );
}

void loadLanguage().finally(() => createRoot(document.getElementById('root')!).render(<Handoff />));
