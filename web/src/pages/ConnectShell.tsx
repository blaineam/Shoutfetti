// The frame every network's connect screen shares: a title, one plain sentence, what is wrong (if anything), where you are in the
// steps, then that network's own fields. Keeping it in one place is what makes the networks look and read alike.
import type { ReactNode } from 'react';
import { ErrorNote, Steps } from '../ui.tsx';
import { t, tm } from '../i18n.ts';

export function ConnectShell({ title, blurb, problem, error, steps, beta, children }: {
  title: string; blurb: ReactNode; problem?: string; error?: string; steps?: Array<[string, boolean]>; beta?: boolean; children: ReactNode;
}) {
  return (
    <section className="connect">
      <h2>{title}{beta && <> <span className="badge">{t('Beta')}</span></>}</h2>
      <p className="muted">{blurb}</p>
      <ErrorNote>{error ?? ''}</ErrorNote>
      {problem && (
        <div className="notice bad" role="alert">
          <strong>{tm(problem)}</strong>
          <p>{t('Fix the details below and try again, or disconnect and connect again.')}</p>
        </div>
      )}
      {steps && <Steps steps={steps} />}
      {children}
    </section>
  );
}

/** One connected account: who it is, and the one way to remove it. */
export function ConnectedLine({ text, confirmText, onDisconnect, busy, children }: {
  text: string; confirmText: string; onDisconnect: () => void; busy: boolean; children?: ReactNode;
}) {
  return (
    <div className="row between connected-line">
      <span><span className="badge good">{t('Connected')}</span> {text}</span>
      <span className="row">
        {children}
        <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(confirmText)) onDisconnect(); }}>{t('Disconnect')}</button>
      </span>
    </div>
  );
}

/** The three buttons every sign-in-with-your-own-app screen has, in the same order: save the app, then log in. */
export function AppButtons({ busy, saved, connected, login, loginLabel, again }: {
  busy: boolean; saved: boolean; connected: boolean; login: () => void; loginLabel: string; again?: string;
}) {
  return (
    <div className="row">
      <button disabled={busy}>{t('Save app details')}</button>
      <button type="button" className="primary" disabled={busy || !saved} onClick={login}>{connected && again ? again : loginLabel}</button>
      {!saved && <span className="muted">{t('Save the app details first, then log in.')}</span>}
    </div>
  );
}
