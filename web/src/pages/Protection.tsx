import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { t } from '../i18n.ts';
import { ErrorNote, useAction } from '../ui.tsx';

export interface VaultStatus {
  state: 'fresh' | 'unprotected' | 'locked' | 'interrupted' | 'migrating' | 'unlocked';
  encrypted: boolean;
  progress: { phase: string; done: number; total: number } | null;
  error: string | null;
  autolockMinutes: number;
  unlockAtStart: boolean;
  hasKeyfile: boolean;
  passkeys: string[];
  nextDue: number | null;
}

/** A recovery key is shown once, with the warning that matters most: nothing can bring the data back without it and the passphrase. */
function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <div className="notice">
      <h3>{t('Your recovery key')}</h3>
      <p>{t('This is the only other way to open your data. Shoutfetti cannot show it again. Print it or write it down and keep it somewhere safe that is not this computer. If you lose both the passphrase and this key, your data is gone for good and nobody can get it back.')}</p>
      <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }}>{value}</pre>
      <label className="row"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{t('I have stored the recovery key somewhere safe, away from this computer')}</label>
      <p className="row">
        <button onClick={() => window.print()}>{t('Print')}</button>
        <button disabled={!saved} onClick={onDone}>{t('Continue')}</button>
      </p>
    </div>
  );
}

function Protect({ reload }: { reload: () => void }) {
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [key, setKey] = useState('');
  const [wait, setWait] = useState(false);
  const { run, busy, error } = useAction();
  const mismatch = again !== '' && again !== pass;
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => {
      fetch('/api/vault/status').then((r) => r.json()).then((s: VaultStatus) => { if (s.state !== 'migrating') reload(); }, () => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [wait, reload]);
  return (
    <>
      <div className="notice bad" role="alert">
        <strong>{t('Your data is not encrypted.')}</strong>{' '}
        {t('Anyone who copies this computer’s disk, a backup, or the data folder can read your contacts, messages, inbox, chats and files.')}
      </div>
      <p>{t('Protecting it encrypts everything Shoutfetti stores, with a key that is never kept on this computer. The cost: after any restart Shoutfetti waits for your passphrase, and scheduled posts and messages cannot go out until you enter it. You can opt in to supplying the secret from outside the data folder if that is not acceptable.')}</p>
      <ErrorNote>{error}</ErrorNote>
      {key ? <RecoveryKey value={key} onDone={() => setWait(true)} /> : wait ? <p>{t('Protecting your data. This can take a few minutes. Leave this page open.')}</p> : (
        <>
          <label>{t('Passphrase')}<input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <label>{t('Type the passphrase again')}<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
          {mismatch && <p className="muted">{t('The two do not match.')}</p>}
          <button disabled={busy || !pass || mismatch || again !== pass} onClick={() => run(async () => {
            setKey((await api<{ recoveryKey: string }>('/api/vault/protect', 'POST', { passphrase: pass })).recoveryKey);
          })}>{t('Protect my data')}</button>
        </>
      )}
    </>
  );
}

export function Protection({ status, reload }: { status: VaultStatus | null; reload: () => void }) {
  const { run, busy, error } = useAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');
  if (!status) return null;
  const unlocked = status.state === 'unlocked';
  return (
    <div className="card">
      <h2>{t('Data protection')}</h2>
      {!unlocked ? <Protect reload={reload} /> : (
        <>
          <p><strong>{t('Your data is encrypted.')}</strong> {t('It is open while Shoutfetti runs. After a restart it waits for your passphrase, and scheduled posts and messages cannot go out until you unlock it.')}</p>
          <ErrorNote>{error}</ErrorNote>
          {message && <div className="notice" role="status">{message}</div>}
          {key && <RecoveryKey value={key} onDone={() => setKey('')} />}
          <p className="row">
            <button disabled={busy} onClick={() => run(async () => { await api('/api/vault/lock', 'POST', {}); setTimeout(() => location.reload(), 600); })}>{t('Lock now')}</button>
          </p>
          <label>{t('Lock again after being unused for')}
            <select value={status.autolockMinutes} onChange={(e) => run(async () => { await api('/api/vault/autolock', 'POST', { minutes: Number(e.target.value) }); reload(); })}>
              <option value={0}>{t('Never')}</option>
              <option value={15}>{t('15 minutes')}</option>
              <option value={60}>{t('1 hour')}</option>
              <option value={240}>{t('4 hours')}</option>
              <option value={1440}>{t('1 day')}</option>
            </select>
          </label>
          <p className="muted">{t('Locking stops scheduled posts, texts and email until you unlock again.')}</p>
          <h3>{t('Unlock with a passkey')}</h3>
          <p className="muted">{status.passkeys.length
            ? t('{count} passkey(s) can unlock your data with one tap. Add each passkey you use, on each device.', { count: status.passkeys.length })
            : t('Unlock with one tap (Touch ID or your phone) instead of typing the passphrase. The passphrase and recovery key keep working.')}</p>
          <p className="row">
            <button disabled={busy || !window.PublicKeyCredential} onClick={() => run(async () => {
              const bytes = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
              const base64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
              const salt = await api<{ salt: string }>('/api/vault/passkey-salt');
              const got = await navigator.credentials.get({ publicKey: {
                challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: 'required',
                extensions: { prf: { eval: { first: bytes(salt.salt) } } },
              } as PublicKeyCredentialRequestOptions }) as PublicKeyCredential | null;
              const prf = (got?.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } } | undefined)?.prf?.results?.first;
              if (!got || !prf) throw new Error(t('This browser or passkey cannot unlock your data. Use your passphrase instead.'));
              await api('/api/vault/passkey', 'POST', { credentialId: got.id, prf: base64url(prf) });
              setMessage(t('That passkey can now unlock your data.'));
              reload();
            })}>{t('Add a passkey for unlocking')}</button>
            {status.passkeys.length > 0 && (
              <button disabled={busy} onClick={() => run(async () => {
                for (const id of status.passkeys) await api(`/api/vault/passkey/${encodeURIComponent(id)}`, 'DELETE');
                reload();
              })}>{t('Turn off passkey unlock')}</button>
            )}
          </p>
          <h3>{t('Change the passphrase')}</h3>
          <label>{t('Current passphrase')}<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
          <label>{t('New passphrase')}<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
          <label>{t('Type the passphrase again')}<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
          <p className="row">
            <button disabled={busy || !current || !next || next !== again} onClick={() => run(async () => {
              await api('/api/vault/change-passphrase', 'POST', { current, next });
              setCurrent(''); setNext(''); setAgain(''); setMessage(t('The passphrase was changed.'));
            })}>{t('Change passphrase')}</button>
            <button disabled={busy || !current} onClick={() => run(async () => {
              if (!confirm(t('Make a new recovery key? The old one stops working.'))) return;
              setKey((await api<{ recoveryKey: string }>('/api/vault/recovery', 'POST', { passphrase: current })).recoveryKey);
              setCurrent('');
            })}>{t('New recovery key')}</button>
          </p>
          <p className="muted">{t('The new recovery key and the key file both need the current passphrase typed above.')}</p>
          <p className="row">
            {status.hasKeyfile
              ? <button disabled={busy || !current} onClick={() => run(async () => { await api('/api/vault/keyfile', 'DELETE', { passphrase: current }); reload(); })}>{t('Remove the key file')}</button>
              : <button disabled={busy || !current} onClick={() => run(async () => {
                const { keyfile } = await api<{ keyfile: string }>('/api/vault/keyfile', 'POST', { passphrase: current });
                const bytes = Uint8Array.from(atob(keyfile), (c) => c.charCodeAt(0));
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
                link.download = 'shoutfetti.keyfile';
                link.click();
                reload();
              })}>{t('Make a key file')}</button>}
          </p>
          <p className="muted">{t('A key file is another way to unlock. Keep it somewhere other than this computer.')}</p>
          {status.unlockAtStart && <div className="notice bad">{t('Unlock at start is on: the secret is supplied from outside the data folder. This is only as safe as wherever that secret is kept. If it is on this same computer, someone who copies the whole computer can use it.')}</div>}
          <p className="muted">{t('Backups of encrypted data are encrypted too, and are opened with your passphrase or recovery key. There is no separate backup key.')}</p>
        </>
      )}
    </div>
  );
}
