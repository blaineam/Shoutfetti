import { Check, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import type { EmailStatus } from '../../../src/shared/email.ts';
import type { SocialStatus } from '../../../src/shared/social.ts';
import type { Settings as Values } from '../../../src/shared/types.ts';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import { api, useLoad } from '../api.ts';
import { isHosted } from '../edition.ts';
import { Dialog, ErrorNote, Loading, PageHead, SaveBar, Section, useAction, when } from '../ui.tsx';
import { EmailSetup } from './Email.tsx';
import { MoveInstance } from './MoveInstance.tsx';
import { Protection, type VaultStatus } from './Protection.tsx';
import { addPasskey, RecoveryCodes } from './SignIn.tsx';
import { TextingSetup } from './Texting.tsx';
import { mayLeave, useUnsaved } from '../unsaved.ts';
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

/** The sections, in the order people need them. `hosted` ones exist only in the hosted edition. */
const SECTIONS = [
  { key: 'account', label: msg('Account'), hint: msg('How Shoutfetti looks on this device, and signing out.') },
  { key: 'security', label: msg('Security and keys'), hint: msg('Who can open your data, and how.') },
  { key: 'business', label: msg('Business and messages'), hint: msg('How your business appears to customers.') },
  { key: 'accounts', label: msg('Connected accounts'), hint: msg('Texting, email and social: what is on and what is not.') },
  { key: 'texting', label: msg('Texting'), hint: msg('Your texting account, who may be texted, and when.') },
  { key: 'email', label: msg('Email'), hint: msg('Your sending address and mail server.') },
  { key: 'data', label: msg('Data'), hint: msg('Backups, moving to another Shoutfetti, restoring.') },
  { key: 'plan', label: msg('Plan and billing'), hint: msg('What your hosted plan includes.'), hosted: true },
] as const;
type SectionKey = (typeof SECTIONS)[number]['key'];

export function Settings({ action }: { action: string }) {
  const sections = SECTIONS.filter((s) => !('hosted' in s) || isHosted());
  const active: SectionKey = sections.find((s) => s.key === action)?.key ?? 'account';
  const section = sections.find((s) => s.key === active)!;
  const settings = useLoad<Values>('/api/settings');
  const security = useLoad<Security>('/api/security');
  return (
    <>
      <PageHead title={t('Settings')} subtitle={t('Everything that changes how Shoutfetti works, grouped by what it is for.')} />
      <div className="settings">
        <nav className="settings-nav" aria-label={t('Settings sections')}>
          {sections.map((s) => (
            <a key={s.key} href={`#/settings/${s.key}`} aria-current={s.key === active ? 'page' : undefined} onClick={(e) => { if (s.key !== active && !mayLeave()) e.preventDefault(); }}>{t(s.label)}</a>
          ))}
        </nav>
        <div className="settings-body">
          <h2 className="settings-title">{t(section.label)}</h2>
          <p className="muted">{t(section.hint)}</p>
          <ErrorNote>{settings.error || security.error}</ErrorNote>
          {active === 'account' && (
            <>
              <Appearance />
              <DesktopApp />
              {security.data && <AccountActions data={security.data} />}
            </>
          )}
          {active === 'security' && (security.data ? (
            <>
              <Protection status={security.data.vault} reload={() => location.reload()} />
              <SignInSettings data={security.data} reload={security.reload} />
              <Tokens data={security.data} reload={security.reload} />
            </>
          ) : <Loading />)}
          {active === 'business' && (settings.data ? <Business initial={settings.data} /> : <Loading />)}
          {active === 'accounts' && <ConnectedAccounts />}
          {active === 'texting' && <TextingSection />}
          {active === 'email' && <EmailSetup />}
          {active === 'data' && (security.data ? (
            <>
              <Backups data={security.data} reload={security.reload} />
              <MoveInstance />
            </>
          ) : <Loading />)}
          {active === 'plan' && <PlanAndBilling />}
        </div>
      </div>
    </>
  );
}

function TextingSection() {
  const status = useLoad<TextingStatus>('/api/texting');
  return (
    <>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data ? <TextingSetup status={status.data} onChange={status.reload} /> : !status.error && <Loading />}
    </>
  );
}

/** One line each for texting, email and social: on or off, and where to change it. No switch lives here, so nothing is set in two places. */
function ConnectedAccounts() {
  const texting = useLoad<TextingStatus>('/api/texting');
  const mail = useLoad<EmailStatus>('/api/email');
  const social = useLoad<SocialStatus>('/api/social');
  const rows: Array<[string, boolean | undefined, string, string]> = [
    [t('Texting'), texting.data?.live, '#/settings/texting', t('Open texting settings')],
    [t('Email'), mail.data?.live, '#/settings/email', t('Open email settings')],
    [t('Social'), social.data?.live, '#/social/connection', t('Open social accounts')],
  ];
  return (
    <Section title={t('What is on')} hint={t('Real sending is off until you switch it on, so you can try everything first.')}>
      <ul className="list">
        {rows.map(([name, live, href, label]) => (
          <li key={name} className="row between">
            <span className="row">
              {live === undefined ? null : live ? <Check className="inline-icon" aria-hidden="true" /> : <CircleAlert className="inline-icon" aria-hidden="true" />}
              <strong>{name}</strong>
              <span className={`badge ${live ? 'good' : ''}`}>{live === undefined ? t('Loading…') : live ? t('On') : t('Off')}</span>
            </span>
            <a className="button" href={href}>{label}</a>
          </li>
        ))}
      </ul>
      <p><a className="button" href="#/setup">{t('Open the setup guide')}</a></p>
    </Section>
  );
}

/** Hosted only: what the plan is. The control plane owns the plan and the money, so this reads from it and links to it. */
function PlanAndBilling() {
  const me = useLoad<{ email: string; plan: string | null; storageBytes: number }>('/cp/api/me');
  const PLAN: Record<string, string> = { trial: msg('Free trial'), starter: msg('Starter'), 'pooled-social': msg('Pooled social') };
  return (
    <>
      <ErrorNote>{me.error}</ErrorNote>
      <Section title={t('Your plan')} hint={t('Billing is not set up yet, so nothing is charged. You can leave at any time and take your data with you.')}>
        {me.data ? (
          <ul className="list">
            <li className="row between"><span>{t('Plan')}</span><strong>{t(PLAN[me.data.plan ?? ''] ?? msg('Free trial'))}</strong></li>
            <li className="row between"><span>{t('Storage used')}</span><strong>{(me.data.storageBytes / 1024 ** 2).toFixed(1)} MB</strong></li>
            <li className="row between"><span>{t('Signed in as')}</span><strong>{me.data.email}</strong></li>
          </ul>
        ) : !me.error && <Loading />}
        <p className="row">
          <a className="button" href="/cp/account">{t('Open your account page')}</a>
        </p>
      </Section>
      <Section title={t('Texting, email and social are yours')} hint={t('Texting, email and social run on your own accounts. For some networks the service provides the developer app, so you only log in.')}>
        <p className="muted">{t('Leave and take your data with you: Data has an export and a move file.')}</p>
        <a className="button" href="#/settings/data">{t('Go to Data')}</a>
      </Section>
      <p className="muted support-note">{t('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')}</p>
    </>
  );
}

/** Sign out is an account action, so it sits with the account, not among the passkeys. */
function AccountActions({ data }: { data: Security }) {
  const { run, busy, error } = useAction();
  return (
    <Section title={t('This sign-in')} hint={t('Devices signed in: {count}', { count: data.sessions })}>
      <ErrorNote>{error}</ErrorNote>
      <div className="row">
        <button disabled={busy} onClick={() => run(async () => { await api('/api/auth/logout', 'POST', {}); dispatchEvent(new Event('signed-out')); })}>{t('Sign out')}</button>
      </div>
    </Section>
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
    <Section title={t('Desktop app')} hint={t('What the app does in the background, where your data is, and updates.')}>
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
    </Section>
  );
}

function Appearance() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  return (
    <Section title={t('Appearance')} hint={t('How Shoutfetti looks and reads on this device only.')}>
      <div className="row" role="radiogroup" aria-label={t('Appearance')}>
        {([['auto', msg('Match this device')], ['light', msg('Light')], ['dark', msg('Dark')]] as const).map(([value, label]) => (
          <label key={value} className="check choice">
            <input type="radio" name="theme" checked={theme === value} onChange={() => { chooseTheme(value); setTheme(value); }} /> {t(label)}
          </label>
        ))}
      </div>
      <label className="field">{t('Language on this device')}
        <select value={savedLanguage()} onChange={(e) => { if (mayLeave()) chooseLanguage(e.target.value as Language | 'auto'); }}>
          <option value="auto">{t('Match this device')}</option>
          {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
        </select>
      </label>
    </Section>
  );
}

function Business({ initial }: { initial: Values }) {
  const [saved, setSaved] = useState({ form: initial, fields: initial.customFields.join('\n') });
  const [form, setForm] = useState(initial);
  const [fieldsText, setFieldsText] = useState(saved.fields);
  const [done, setDone] = useState(false);
  const { run, busy, error } = useAction();
  const dirty = fieldsText !== saved.fields || (Object.keys(form) as Array<keyof Values>).some((k) => JSON.stringify(form[k]) !== JSON.stringify(saved.form[k]));
  useUnsaved(dirty);
  const edit = (patch: Partial<Values>) => { setForm({ ...form, ...patch }); setDone(false); };
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        const next = await api<Values>('/api/settings', 'PUT', { ...form, customFields: fieldsText.split('\n') });
        setForm(next);
        setFieldsText(next.customFields.join('\n'));
        setSaved({ form: next, fields: next.customFields.join('\n') });
        setDone(true);
      });
    }}>
      <ErrorNote>{error}</ErrorNote>
      <Section title={t('Your business')} hint={t('The name and language customers see.')}>
        <div className="grid">
          <label>{t('Business name, as customers know it')}<input value={form.businessName} onChange={(e) => edit({ businessName: e.target.value })} /></label>
          <label>{t('Language for customers')}
            <select value={form.customerLanguage} onChange={(e) => edit({ customerLanguage: e.target.value })}>
              {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
            </select>
            <small className="field-help">{t('Used for automatic messages, dates and new flyer designs.')}</small>
          </label>
        </div>
      </Section>
      <Section title={t('Texts')} hint={t('The footer every text carries, and optional prices for cost estimates.')}>
        <label>{t('Footer on every text (needs your business name and “Reply STOP to unsubscribe”)')}<input value={form.smsFooter} onChange={(e) => edit({ smsFooter: e.target.value })} /></label>
        <button
          type="button" className="link" disabled={busy || !form.businessName.trim()}
          onClick={() => run(async () => {
            // The server writes the suggestion in the customers' language.
            const next = await api<Values>('/api/settings', 'PUT', { businessName: form.businessName, customerLanguage: form.customerLanguage });
            edit({ smsFooter: next.suggestedFooter });
          })}
        >{t('Use the suggested footer')}</button>
        <div className="grid">
          <label>{t('Your price per text segment (optional, for estimates)')}<input inputMode="decimal" value={form.segmentPrice} onChange={(e) => edit({ segmentPrice: e.target.value })} /></label>
          <label>{t('Your price per picture message (optional)')}<input inputMode="decimal" value={form.picturePrice} onChange={(e) => edit({ picturePrice: e.target.value })} /></label>
        </div>
      </Section>
      <Section title={t('Contact fields')} hint={t('Extra things you want to know about each contact.')}>
        <label>{t('Extra contact fields you want to track, one per line (for example, Hobby)')}<textarea rows={3} value={fieldsText} onChange={(e) => { setFieldsText(e.target.value); setDone(false); }} /></label>
      </Section>
      <SaveBar dirty={dirty} busy={busy} saved={done} onDiscard={() => { setForm(saved.form); setFieldsText(saved.fields); setDone(false); }} />
    </form>
  );
}

function SignInSettings({ data, reload }: { data: Security; reload: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [label, setLabel] = useState('');
  const { run, busy, error } = useAction();
  return (
    <Section title={t('Sign-in')} hint={t('Passkeys open Shoutfetti. Keep two, and keep your recovery codes somewhere safe.')}>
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
      <form className="row end" onSubmit={(e) => { e.preventDefault(); void run(async () => { await addPasskey('', label); setLabel(''); reload(); }); }}>
        <label className="grow">{t('Name for another passkey')}<input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('For example: Kitchen iPad')} /></label>
        <button disabled={busy}>{t('Add a passkey')}</button>
      </form>
      <h3>{t('Recovery codes and other devices')}</h3>
      <div className="row">
        <button disabled={busy} onClick={() => run(async () => {
          if (!confirm(t('Make new recovery codes? The old ones stop working.'))) return;
          setCodes((await api<{ recoveryCodes: string[] }>('/api/recovery-codes', 'POST', {})).recoveryCodes);
        })}>{t('New recovery codes ({recoveryCodesLeft} left)', { recoveryCodesLeft: data.recoveryCodesLeft })}</button>
        <button disabled={busy || data.sessions < 2} onClick={() => run(async () => { await api('/api/sessions/revoke-others', 'POST', {}); reload(); })}>{t('Sign out other devices')}</button>
      </div>
      {codes && <Dialog title={t('Recovery codes')} onClose={() => setCodes(null)}><RecoveryCodes codes={codes} onDone={() => { setCodes(null); reload(); }} /></Dialog>}
    </Section>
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
    <Section title={t('Command-line tokens')} hint={t('For scripts and the command line. A token can never opt anyone in or change these settings.')}>
      <ErrorNote>{error}</ErrorNote>
      {data.tokens.length === 0 && <p className="muted">{t('No tokens yet. Most people never need one.')}</p>}
      <ul className="list">
        {data.tokens.map((token) => (
          <li key={token.id} className="row between">
            <span>{token.name} <span className="muted">{t('{scopes} · expires {when}', { scopes: token.scopes.split(' ').map((s) => t(SCOPE_NAMES[s] ?? s)).join(', '), when: when(token.expiresAt) })}</span></span>
            <button className="danger" disabled={busy} onClick={() => run(async () => {
              if (!confirm(t('Revoke this token? Anything using it stops working.'))) return;
              await api(`/api/tokens/${token.id}`, 'DELETE');
              reload();
            })}>{t('Revoke')}</button>
          </li>
        ))}
      </ul>
      <details className="advanced-inline">
        <summary>{t('Make a new token')}</summary>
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
          <div className="row">
            {[['read', msg('Read')], ['edit', msg('Edit contacts and messages')], ['send', msg('Send')], ['signup', msg('Newsletter sign-ups only')]].map(([key, label]) => (
              <label key={key} className="check choice">
                <input type="checkbox" checked={scopes.includes(key!)} onChange={(e) => setScopes(e.target.checked ? [...scopes, key!] : scopes.filter((s) => s !== key))} /> {t(label)}
              </label>
            ))}
          </div>
          <p><button disabled={busy}>{t('Create token')}</button></p>
        </form>
      </details>
      {token && (
        <Dialog title={t('Your new token')} onClose={() => setToken('')}>
          <p>{t('Copy it now. It is not shown again.')}</p>
          <code className="secret">{token}</code>
        </Dialog>
      )}
    </Section>
  );
}

function Backups({ data, reload }: { data: Security; reload: () => void }) {
  const { run, busy, error } = useAction();
  return (
    <Section title={t('Backups')} hint={t('A copy of your data, kept in case this computer fails.')}>
      <ErrorNote>{error}</ErrorNote>
      <p>{data.backups[0] ? t('Latest: {when}. {count} kept.', { when: when(data.backups[0].at), count: data.backups.length }) : t('No backups yet.')}</p>
      {data.vault?.state === 'unlocked'
        ? <p className="muted">{t('An encrypted backup is made daily while the server runs, in {backupDir}.', { backupDir: data.backupDir })}{' '}{t('Backups are opened with your passphrase or recovery key. Keep your recovery key safe.')}</p>
        : <p className="muted">{t('An encrypted backup is made daily while the server runs, in {backupDir}.', { backupDir: data.backupDir })}<strong>{' '}{t('Copy the file backup.key from {dataDir} somewhere safe and separate.', { dataDir: data.dataDir })}</strong>{' '}{t('Without it, no backup can be opened.')}</p>}
      <button disabled={busy} onClick={() => run(async () => { await api('/api/backups', 'POST', {}); reload(); })}>{t('Back up now')}</button>
    </Section>
  );
}
