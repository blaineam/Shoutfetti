import { useState } from 'react';
import type { Settings as Values } from '../../../src/shared/types.ts';
import { api, useLoad } from '../api.ts';
import { Dialog, ErrorNote, useAction, when } from '../ui.tsx';
import { MoveInstance } from './MoveInstance.tsx';
import { Protection, type VaultStatus } from './Protection.tsx';
import { addPasskey, RecoveryCodes } from './SignIn.tsx';
import { mayLeave } from '../unsaved.ts';
import { shell, useDesktop } from '../desktop.ts';
import { chooseTheme, savedTheme, type Theme } from '../theme.ts';
import { LANGUAGES, chooseLanguage, msg, savedLanguage, t, type Language } from '../i18n.ts';

interface Security {
  passkeys: Array<{ id: string; label: string; createdAt: string }>;
  tokens: Array<{ id: number; name: string; scopes: string; expiresAt: number }>;
  sessions: number;
  recoveryCodesLeft: number;
  backups: Array<{ name: string; at: string }>;
  dataDir: string;
  backupDir: string;
  vault: VaultStatus | null;
}

export function Settings() {
  const settings = useLoad<Values>('/api/settings');
  const security = useLoad<Security>('/api/security');
  return (
    <>
      <h1 style={{ marginBottom: '1rem' }}>{t('Settings')}</h1>
      <ErrorNote>{settings.error || security.error}</ErrorNote>
      <div className="card row between">
        <span>{t('Connect your accounts step by step.')}</span>
        <a className="button" href="#/setup">{t('Open the setup guide')}</a>
      </div>
      <DesktopApp />
      <Appearance />
      {settings.data && <Business initial={settings.data} />}
      {security.data && (
        <>
          <Protection status={security.data.vault} reload={() => location.reload()} />
          <SignInSettings data={security.data} reload={security.reload} />
          <Tokens data={security.data} reload={security.reload} />
          <Backups data={security.data} reload={security.reload} />
          <MoveInstance />
        </>
      )}
    </>
  );
}

/** Only inside the desktop app: what it does in the background, where the data is, updates, and the https relay for sign-in returns. */
function DesktopApp() {
  const desktop = useDesktop();
  const [login, setLogin] = useState<boolean | null>(null);
  const [relay, setRelay] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { run, error } = useAction();
  if (!desktop) return null;
  const launch = login ?? desktop.launchAtLogin;
  const address = relay ?? desktop.redirectBase ?? '';
  return (
    <section className="card">
      <h2>{t('Desktop app')}</h2>
      <p className="muted">{t('Version {version}. Shoutfetti keeps running in the menu bar or tray when you close this window, so scheduled posts go out. Posts due while this computer is off or asleep show as Missed, and one press moves them to the next open time.', { version: desktop.version })}</p>
      <ErrorNote>{error}</ErrorNote>
      <label className="check">
        <input type="checkbox" checked={launch} onChange={(e) => void run(async () => setLogin(await shell<boolean>('set_launch_at_login', { enabled: e.target.checked }) ?? false))} /> {t('Start Shoutfetti when I sign in to this computer')}
      </label>
      <p className="row">
        <button type="button" onClick={() => void shell('reveal_data_folder')}>{t('Show my data folder')}</button>
        <button type="button" onClick={() => void shell('reveal_logs')}>{t('Show the log folder')}</button>
        <button type="button" onClick={() => void run(async () => setNote(await shell<string>('check_for_updates') ?? ''))}>{t('Check for updates')}</button>
      </p>
      {note && <p className="muted">{note === 'current' ? t('You have the newest version.') : note === 'off' ? t('Updates are not set up in this build.') : t('An update was downloaded. It is used the next time you open the app.')}</p>}
      <h3>{t('Sign-in return page')}</h3>
      <p className="muted">{t('Some networks only take an https address for signing in. Put your Cloudflare Worker’s address here, followed by /oauth-relay/{port}, to use the relay page it provides. Leave it empty to use this computer’s own address.', { port: String(desktop.port) })}</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void run(async () => { await shell('set_redirect_base', { url: address || null }); setNote(''); }); }}>
        <input value={address} onChange={(e) => setRelay(e.target.value)} placeholder={`https://desk.example.com/oauth-relay/${desktop.port}`} aria-label={t('Sign-in return page')} />
        <button>{t('Save')}</button>
      </form>
    </section>
  );
}

function Appearance() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  return (
    <fieldset className="card appearance">
      <legend className="visually-hidden">{t('Appearance')}</legend>
      <h2 aria-hidden="true">{t('Appearance')}</h2>
      <div className="row">
        {([['auto', msg('Match this device')], ['light', msg('Light')], ['dark', msg('Dark')]] as const).map(([value, label]) => (
          <label key={value} className="check">
            <input type="radio" name="theme" checked={theme === value} onChange={() => { chooseTheme(value); setTheme(value); }} /> {t(label)}
          </label>
        ))}
      </div>
      <label style={{ marginTop: '.8rem', maxWidth: '20rem' }}>{t('Language on this device')}
        <select value={savedLanguage()} onChange={(e) => { if (mayLeave()) chooseLanguage(e.target.value as Language | 'auto'); }}>
          <option value="auto">{t('Match this device')}</option>
          {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
        </select>
      </label>
    </fieldset>
  );
}

function Business({ initial }: { initial: Values }) {
  const [form, setForm] = useState(initial);
  const [fieldsText, setFieldsText] = useState(initial.customFields.join('\n'));
  const [done, setDone] = useState(false);
  const { run, busy, error } = useAction();
  const edit = (patch: Partial<Values>) => { setForm({ ...form, ...patch }); setDone(false); };
  return (
    <form className="card" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        const next = await api<Values>('/api/settings', 'PUT', { ...form, customFields: fieldsText.split('\n') });
        setForm(next);
        setFieldsText(next.customFields.join('\n'));
        setDone(true);
      });
    }}>
      <h2>{t('Your business')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <div className="grid">
        <label>{t('Language for customers (automatic messages, dates and new flyer designs)')}
          <select value={form.customerLanguage} onChange={(e) => edit({ customerLanguage: e.target.value })}>
            {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
          </select>
        </label>
        <label>{t('Business name, as customers know it')}<input value={form.businessName} onChange={(e) => edit({ businessName: e.target.value })} /></label>
        <label>{t('Your price per text segment (optional, for estimates)')}<input inputMode="decimal" value={form.segmentPrice} onChange={(e) => edit({ segmentPrice: e.target.value })} /></label>
        <label>{t('Your price per picture message (optional)')}<input inputMode="decimal" value={form.picturePrice} onChange={(e) => edit({ picturePrice: e.target.value })} /></label>
      </div>
      <label style={{ marginTop: '.7rem' }}>{t('Footer on every text (needs your business name and “Reply STOP to unsubscribe”)')}<input value={form.smsFooter} onChange={(e) => edit({ smsFooter: e.target.value })} />
      </label>
      <button
        type="button" className="link" disabled={busy || !form.businessName.trim()}
        onClick={() => run(async () => {
          // The server writes the suggestion in the customers' language.
          const next = await api<Values>('/api/settings', 'PUT', { businessName: form.businessName, customerLanguage: form.customerLanguage });
          edit({ smsFooter: next.suggestedFooter });
        })}
      >{t('Use the suggested footer')}</button>
      <label>{t('Extra contact fields you want to track, one per line (for example, Hobby)')}<textarea rows={3} value={fieldsText} onChange={(e) => { setFieldsText(e.target.value); setDone(false); }} /></label>
      <p className="row"><button className="primary" disabled={busy}>{t('Save')}</button>{done && <span className="badge good" role="status">{t('Saved')}</span>}</p>
    </form>
  );
}

function SignInSettings({ data, reload }: { data: Security; reload: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [label, setLabel] = useState('');
  const { run, busy, error } = useAction();
  return (
    <div className="card">
      <h2>{t('Sign-in')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <ul className="list">
        {data.passkeys.map((p) => (
          <li key={p.id} className="row between">
            <span>{p.label} <span className="muted">{t('added {when}', { when: when(p.createdAt) })}</span></span>
            <button className="danger" disabled={busy || data.passkeys.length < 2} onClick={() => run(async () => {
              if (!confirm(t('Remove this passkey?'))) return;
              await api(`/api/passkeys/${p.id}`, 'DELETE');
              reload();
            })}>{t('Remove')}</button>
          </li>
        ))}
      </ul>
      <label>{t('Name for another passkey')}<input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('For example: Kitchen iPad')} /></label>
      <p className="row">
        <button disabled={busy} onClick={() => run(async () => { await addPasskey('', label); setLabel(''); reload(); })}>{t('Add a passkey')}</button>
        <button disabled={busy} onClick={() => run(async () => {
          if (!confirm(t('Make new recovery codes? The old ones stop working.'))) return;
          setCodes((await api<{ recoveryCodes: string[] }>('/api/recovery-codes', 'POST', {})).recoveryCodes);
        })}>{t('New recovery codes ({recoveryCodesLeft} left)', { recoveryCodesLeft: data.recoveryCodesLeft })}</button>
        <button disabled={busy || data.sessions < 2} onClick={() => run(async () => { await api('/api/sessions/revoke-others', 'POST', {}); reload(); })}>{t('Sign out other devices')}</button>
        <button disabled={busy} onClick={() => run(async () => { await api('/api/auth/logout', 'POST', {}); dispatchEvent(new Event('signed-out')); })}>{t('Sign out')}</button>
      </p>
      {codes && <Dialog title={t('Recovery codes')} onClose={() => setCodes(null)}><RecoveryCodes codes={codes} onDone={() => { setCodes(null); reload(); }} /></Dialog>}
    </div>
  );
}

const SCOPE_NAMES: Record<string, string> = { read: msg('Read'), edit: msg('Edit'), send: msg('Send'), signup: msg('Newsletter sign-ups only') };

function Tokens({ data, reload }: { data: Security; reload: () => void }) {
  const [name, setName] = useState('');
  const [days, setDays] = useState('30');
  const [scopes, setScopes] = useState(['read']);
  const [token, setToken] = useState('');
  const { run, busy, error } = useAction();
  return (
    <div className="card">
      <h2>{t('Command-line tokens')}</h2>
      <p className="muted">{t('For scripts and the command line. A token can never opt anyone in or change these settings.')}</p>
      <ErrorNote>{error}</ErrorNote>
      <ul className="list">
        {data.tokens.map((token) => (
          <li key={token.id} className="row between">
            <span>{token.name} <span className="muted">{t('{scopes} · expires {when}', { scopes: token.scopes.split(' ').map((s) => t(SCOPE_NAMES[s] ?? s)).join(', '), when: when(token.expiresAt) })}</span></span>
            <button className="danger" disabled={busy} onClick={() => run(async () => { await api(`/api/tokens/${token.id}`, 'DELETE'); reload(); })}>{t('Revoke')}</button>
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setToken((await api<{ token: string }>('/api/tokens', 'POST', { name, scopes, days: Number(days) })).token);
          setName('');
          reload();
        });
      }}>
        <div className="grid">
          <label>{t('Name')}<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>{t('Lasts (days)')}<input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} /></label>
        </div>
        <p className="row">
          {[['read', msg('Read')], ['edit', msg('Edit contacts and messages')], ['send', msg('Send')], ['signup', msg('Newsletter sign-ups only')]].map(([key, label]) => (
            <label key={key} className="check">
              <input type="checkbox" checked={scopes.includes(key!)} onChange={(e) => setScopes(e.target.checked ? [...scopes, key!] : scopes.filter((s) => s !== key))} /> {t(label)}
            </label>
          ))}
        </p>
        <button disabled={busy}>{t('Create token')}</button>
      </form>
      {token && (
        <Dialog title={t('Your new token')} onClose={() => setToken('')}>
          <p>{t('Copy it now. It is not shown again.')}</p>
          <code className="secret">{token}</code>
        </Dialog>
      )}
    </div>
  );
}

function Backups({ data, reload }: { data: Security; reload: () => void }) {
  const { run, busy, error } = useAction();
  return (
    <div className="card">
      <h2>{t('Backups')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <p>{data.backups[0] ? t('Latest: {when}. {count} kept.', { when: when(data.backups[0].at), count: data.backups.length }) : t('No backups yet.')}</p>
      {data.vault?.state === 'unlocked'
        ? <p className="muted">{t('An encrypted backup is made daily while the server runs, in {backupDir}.', { backupDir: data.backupDir })}{' '}{t('Backups are opened with your passphrase or recovery key. Keep your recovery key safe.')}</p>
        : <p className="muted">{t('An encrypted backup is made daily while the server runs, in {backupDir}.', { backupDir: data.backupDir })}<strong>{' '}{t('Copy the file backup.key from {dataDir} somewhere safe and separate.', { dataDir: data.dataDir })}</strong>{' '}{t('Without it, no backup can be opened.')}</p>}
      <button disabled={busy} onClick={() => run(async () => { await api('/api/backups', 'POST', {}); reload(); })}>{t('Back up now')}</button>
    </div>
  );
}
