// The guided setup: one decision at a time, and every step can be left for later.
import { ArrowLeft, ArrowRight, CalendarDays, Check, Circle, ExternalLink, Mail, MessageSquareText } from 'lucide-react';
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from 'react';
import type { EmailStatus, MailSecurity } from '../../../src/shared/email.ts';
import type { SocialStatus } from '../../../src/shared/social.ts';
import type { TextingStatus } from '../../../src/shared/texting.ts';
import type { Contact, Settings } from '../../../src/shared/types.ts';
import { type AddressStatus, type Feature, stepsFor, type TwilioNumber, type WizardState, type WizardStep } from '../../../src/shared/wizard.ts';
import { api, useLoad } from '../api.ts';
import { ErrorNote, useAction } from '../ui.tsx';
import { Bulk } from './Bulk.tsx';
import { SocialAccounts } from './SocialAccounts.tsx';
import { TwilioConnect } from './TwilioConnect.tsx';
import { LANGUAGES, msg, t, tm } from '../i18n.ts';

const TITLES: Record<WizardStep, string> = {
  welcome: msg('Welcome'), business: msg('Your business'), contacts: msg('Your contacts'), social: msg('Social accounts'),
  email: msg('Email'), texting: msg('Texting'), done: msg('Ready'),
};

const FEATURE_CHOICES: Array<[Feature, ComponentType, string, string]> = [
  ['social', CalendarDays, msg('Social posts'), msg('Pictures and video to your social accounts, through SmartPost.')],
  ['email', Mail, msg('Email'), msg('Newsletters and offers to people who signed up.')],
  ['texting', MessageSquareText, msg('Texting'), msg('Texts and picture messages, through Twilio. Needs carrier approval.')],
];

const refreshBanner = () => dispatchEvent(new Event('texting-changed'));

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer noopener">{children} <ExternalLink aria-hidden="true" className="inline-icon" /></a>
);

interface StepProps {
  state: WizardState;
  save: (more: Partial<WizardState>) => Promise<void>;
  next: () => void;
}

export function Setup() {
  const saved = useLoad<WizardState>('/api/wizard');
  const [state, setState] = useState<WizardState | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { run, error } = useAction();
  useEffect(() => { if (saved.data) setState(saved.data); }, [saved.data]);
  // Each step starts at its title, for sighted people and screen readers alike.
  useEffect(() => {
    scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [state?.step]);
  if (!state) return <ErrorNote>{saved.error}</ErrorNote>;

  const steps = stepsFor(state.uses);
  const step = steps.includes(state.step) ? state.step : 'welcome';
  const index = steps.indexOf(step);
  const save = async (more: Partial<WizardState>) => setState(await api<WizardState>('/api/wizard', 'PUT', { step, ...more }));
  const go = (to: WizardStep) => void run(() => save({ step: to }));
  const next = () => go(steps[index + 1] ?? 'done');
  const props: StepProps = { state, save, next };

  return (
    <div className="wizard">
      <p className="wizard-top">
        <span className="muted">{t('Step {number} of {total}', { number: index + 1, total: steps.length })}</span>
        <a href="#/home">{t('Finish later')}</a>
      </p>
      <progress value={index + 1} max={steps.length} aria-label={t('Setup progress')} />
      <h1 ref={heading} tabIndex={-1}>{t(TITLES[step])}</h1>
      <ErrorNote>{error}</ErrorNote>
      {step === 'welcome' && <Welcome {...props} />}
      {step === 'business' && <Business {...props} />}
      {step === 'contacts' && <Contacts {...props} />}
      {step === 'social' && <Social {...props} />}
      {step === 'email' && <EmailStep {...props} />}
      {step === 'texting' && <TextingStep {...props} />}
      {step === 'done' && <Done {...props} />}
      {index > 0 && <p><button type="button" className="link" onClick={() => go(steps[index - 1]!)}><ArrowLeft aria-hidden="true" />{t('Back')}</button></p>}
    </div>
  );
}

/** The button that moves on. It says "Skip" while the step is not done. */
function Onward({ done, next }: { done: boolean; next: () => void }) {
  return (
    <p className="wizard-next">
      <button type="button" className={done ? 'primary' : ''} onClick={next}>
        {done ? t('Continue') : t('Skip for now')}<ArrowRight aria-hidden="true" />
      </button>
    </p>
  );
}

function Welcome({ state, save }: StepProps) {
  const [uses, setUses] = useState(state.uses);
  const { run, busy, error } = useAction();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void run(() => save({ uses, step: stepsFor(uses)[1]! }));
    }}>
      <p>{t('A few short steps connect your accounts. Nothing is texted, emailed or posted until you switch it on yourself, and you can skip any step and come back.')}</p>
      <ErrorNote>{error}</ErrorNote>
      <fieldset className="choices">
        <legend>{t('What would you like to use?')}</legend>
        {FEATURE_CHOICES.map(([key, Icon, label, about]) => (
          <label key={key} className={`account${uses.includes(key) ? ' on' : ''}`}>
            <input type="checkbox" checked={uses.includes(key)} onChange={(e) => setUses(e.target.checked ? [...uses, key] : uses.filter((u) => u !== key))} />
            <span className="stat-icon" aria-hidden="true"><Icon /></span>
            <span><strong>{t(label)}</strong><span className="muted">{t(about)}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="wizard-next"><button className="primary" disabled={busy}>{t('Start')}<ArrowRight aria-hidden="true" /></button></p>
    </form>
  );
}

function Business(props: StepProps) {
  const settings = useLoad<Settings>('/api/settings');
  return settings.data ? <BusinessForm {...props} initial={settings.data} /> : <ErrorNote>{settings.error}</ErrorNote>;
}

function BusinessForm({ initial, next }: StepProps & { initial: Settings }) {
  const [name, setName] = useState(initial.businessName);
  const [language, setLanguage] = useState(initial.customerLanguage);
  const { run, busy, error } = useAction();
  return (
    <form className="card" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        const first = await api<Settings>('/api/settings', 'PUT', { businessName: name, customerLanguage: language });
        // A footer the person wrote is kept. One that was only suggested follows the new name and language.
        if (!initial.smsFooter || initial.smsFooter === initial.suggestedFooter) {
          await api('/api/settings', 'PUT', { smsFooter: first.suggestedFooter });
        }
        next();
      });
    }}>
      <ErrorNote>{error}</ErrorNote>
      <label>{t('Business name, as customers know it')}<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label>{t('Language you write to customers in')}
        <select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {Object.entries(LANGUAGES).map(([code, label]) => <option key={code} value={code} lang={code}>{label}</option>)}
        </select>
      </label>
      <p className="muted">{t('Texts end with your business name and how to stop. You can change that under Settings.')}</p>
      <p className="wizard-next"><button className="primary" disabled={busy || !name.trim()}>{t('Save and continue')}<ArrowRight aria-hidden="true" /></button></p>
    </form>
  );
}

function Contacts({ next }: StepProps) {
  const contacts = useLoad<Contact[]>('/api/contacts');
  const count = contacts.data?.length ?? 0;
  useEffect(() => {
    const timer = setInterval(() => void contacts.reload(), 3000);
    return () => clearInterval(timer);
  }, [contacts.reload]);
  return (
    <>
      <p>{t('Bring in the people you already know from a spreadsheet (CSV) or a phone’s contact file (vCard). Importing never opts anyone in: they still have to sign up.')}</p>
      <Bulk embedded />
      {count > 0 && <p className="issue good" role="status"><Check aria-hidden="true" />{t('Contacts so far: {count}', { count })}</p>}
      <Onward done={count > 0} next={next} />
    </>
  );
}

function Social({ next }: StepProps) {
  const status = useLoad<SocialStatus>('/api/social');
  const done = Boolean(status.data && status.data.accounts.length > 0 && status.data.live);
  return (
    <>
      <p>{t('Connect the networks you post to. SmartPost is the easiest start: connect your accounts there once instead of applying to each network.')}{' '}<Out href="https://smartpostapp.com">{t('Open SmartPost')}</Out></p>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data && <SocialAccounts status={status.data} reload={() => { void status.reload(); refreshBanner(); }} />}
      <Onward done={done} next={next} />
    </>
  );
}

/** Whether customers and the services can reach this installation. */
function Address() {
  const address = useLoad<AddressStatus>('/api/address?check=1');
  const data = address.data;
  if (!data) return <p className="muted">{t('Checking your web address…')}</p>;
  if (data.public) {
    return data.reachable
      ? <p className="issue good"><Check aria-hidden="true" />{t('Your web address works: {origin}', { origin: data.origin })}</p>
      : <div className="notice bad">{t('{origin} did not answer from this computer. Check that the tunnel is running.', { origin: data.origin })}{' '}<button type="button" onClick={() => void address.reload()}>{t('Check again')}</button></div>;
  }
  return (
    <div className="notice">
      <p><strong>{t('Customers cannot reach this installation yet.')}</strong></p>
      <p>{t('Real texting and email need your own web address. On the computer running Shoutfetti, run this and choose “your own web address”:')}</p>
      <code className="secret">npm run setup</code>
      <p>{t('You can fill in the details below now. Sign-ins belong to the address, so after changing it you will need a recovery code once.')}</p>
    </div>
  );
}

interface Provider {
  label: string;
  host: string;
  port: string;
  security: MailSecurity;
  username?: string;
  help: string;
  link?: string;
}

const PROVIDERS: Record<string, Provider> = {
  ses: { label: 'Amazon SES', host: 'email-smtp.us-east-1.amazonaws.com', port: '587', security: 'starttls', help: msg('In Amazon SES, create SMTP credentials (not your AWS password). Change us-east-1 in the server name to your region.'), link: 'https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html' },
  sendgrid: { label: 'SendGrid', host: 'smtp.sendgrid.net', port: '587', security: 'starttls', username: 'apikey', help: msg('In SendGrid, create an API key that can send mail. The user name is the word apikey, and the password is the key.'), link: 'https://www.twilio.com/docs/sendgrid/for-developers/sending-email/integrating-with-the-smtp-api' },
  gmail: { label: 'Gmail', host: 'smtp.gmail.com', port: '587', security: 'starttls', help: msg('Use your Gmail address and an “app password”, which needs 2-Step Verification. Gmail limits how much you can send, so it suits only a small list.'), link: 'https://support.google.com/accounts/answer/185833' },
  icloud: { label: 'iCloud Mail', host: 'smtp.mail.me.com', port: '587', security: 'starttls', help: msg('Use your iCloud address and an app-specific password. Apple limits how much you can send, so it suits only a small list.'), link: 'https://support.apple.com/102654' },
  fastmail: { label: 'Fastmail', host: 'smtp.fastmail.com', port: '465', security: 'tls', help: msg('Use your Fastmail address and an app password.'), link: 'https://www.fastmail.help/hc/en-us/articles/360058752854' },
  other: { label: msg('Another provider'), host: '', port: '587', security: 'starttls', help: msg('Your provider’s help pages list the SMTP server, port and security.') },
};

function EmailStep(props: StepProps) {
  const status = useLoad<EmailStatus>('/api/email');
  return (
    <>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data && <EmailForm {...props} status={status.data} reload={status.reload} />}
    </>
  );
}

function EmailForm({ status, reload, next }: StepProps & { status: EmailStatus; reload: () => Promise<void> }) {
  const guess = Object.entries(PROVIDERS).find(([, p]) => p.host && p.host === status.smtp?.host)?.[0];
  const [provider, setProvider] = useState(guess ?? (status.smtp ? 'other' : ''));
  const [from, setFrom] = useState({ fromName: status.settings.fromName, fromAddress: status.settings.fromAddress, postalAddress: status.settings.postalAddress });
  const [server, setServer] = useState({
    host: status.smtp?.host ?? '', port: status.smtp ? String(status.smtp.port) : '587',
    security: status.smtp?.security ?? ('starttls' as MailSecurity), username: status.smtp?.username ?? '', password: '',
  });
  const [approved, setApproved] = useState(false);
  const [tested, setTested] = useState(false);
  const { run, busy, error } = useAction();
  const chosen = PROVIDERS[provider];
  const pick = (key: string) => {
    const p = PROVIDERS[key]!;
    setProvider(key);
    setServer({ host: p.host, port: p.port, security: p.security, username: p.username ?? '', password: '' });
  };
  const connect = () => run(async () => {
    setTested(false);
    try {
      await api('/api/email/settings', 'PUT', from);
      await api('/api/email/server/smtp', 'PUT', { ...server, port: Number(server.port) });
      setServer((s) => ({ ...s, password: '' }));
      await api('/api/email/test-connection', 'POST', {});
      setTested(true);
    } finally {
      await reload();
      refreshBanner();
    }
  });

  return (
    <>
      <Address />
      <div className="card">
        <label>{t('Who sends your email?')}
          <select value={provider} onChange={(e) => pick(e.target.value)}>
            <option value="" disabled>{t('Choose one')}</option>
            {Object.entries(PROVIDERS).map(([key, p]) => <option key={key} value={key}>{key === 'other' ? t(p.label) : p.label}</option>)}
          </select>
        </label>
        {chosen && (
          <form onSubmit={(e) => { e.preventDefault(); void connect(); }}>
            <p className="notice">{t(chosen.help)} {chosen.link && <Out href={chosen.link}>{t('Instructions')}</Out>}</p>
            <div className="grid">
              <label>{t('From name')}<input required value={from.fromName} onChange={(e) => setFrom({ ...from, fromName: e.target.value })} /></label>
              <label>{t('From address (on your own domain)')}<input required type="email" value={from.fromAddress} onChange={(e) => setFrom({ ...from, fromAddress: e.target.value })} /></label>
            </div>
            <label>{t('Postal address, shown in every marketing email (a PO box is fine)')}<input required value={from.postalAddress} onChange={(e) => setFrom({ ...from, postalAddress: e.target.value })} /></label>
            <div className="grid">
              {(provider === 'other' || provider === 'ses') && <label>{t('SMTP server')}<input required value={server.host} autoComplete="off" onChange={(e) => setServer({ ...server, host: e.target.value })} /></label>}
              {provider === 'other' && (
                <>
                  <label>{t('SMTP port')}<input required inputMode="numeric" value={server.port} onChange={(e) => setServer({ ...server, port: e.target.value })} /></label>
                  <label>{t('Sending security')}
                    <select value={server.security} onChange={(e) => setServer({ ...server, security: e.target.value as MailSecurity })}>
                      <option value="tls">{t('TLS from the start')}</option><option value="starttls">{t('STARTTLS')}</option><option value="none">{t('None (this computer only)')}</option>
                    </select>
                  </label>
                </>
              )}
              {provider !== 'sendgrid' && <label>{t('SMTP user name')}<input required={provider !== 'other'} value={server.username} autoComplete="off" onChange={(e) => setServer({ ...server, username: e.target.value })} /></label>}
              <label>{t('SMTP password')}<input type="password" autoComplete="off" value={server.password} placeholder={status.smtp?.hasPassword ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setServer({ ...server, password: e.target.value })} /></label>
            </div>
            <ErrorNote>{error}</ErrorNote>
            <p><button className="primary" disabled={busy}>{busy ? t('Connecting…') : t('Save and test')}</button></p>
            {tested && <p className="issue good" role="status"><Check aria-hidden="true" />{t('The mail connection works.')}</p>}
          </form>
        )}
      </div>
      <SwitchOn
        title={t('Switch real email on')} live={status.live} liveText={t('Real email is on.')} blockers={status.blockers}
        confirmText={t('My sending domain is set up (SPF, DKIM and DMARC) and my email provider allows this mail.')}
        confirmed={approved} onConfirm={setApproved} started={Boolean(status.smtp)}
        onSwitch={async () => { await api('/api/email/live', 'POST', { on: true, ready: approved }); await reload(); refreshBanner(); }}
      />
      <p className="muted">{t('Bounce reports, a mailbox for unsubscribe replies and daily limits are under Inbox, in Email setup.')}</p>
      <Onward done={status.live || Boolean(status.smtp)} next={next} />
    </>
  );
}

/** Real sending is only ever switched on by this deliberate step, with the same promise as elsewhere. */
function SwitchOn({ title, live, liveText, blockers, confirmText, confirmed, onConfirm, started, onSwitch }: {
  title: string; live: boolean; liveText: string; blockers: string[]; confirmText: string; confirmed: boolean;
  onConfirm: (value: boolean) => void; started: boolean; onSwitch: () => Promise<void>;
}) {
  const { run, busy, error } = useAction();
  if (live) return <p className="issue good" role="status"><Check aria-hidden="true" />{liveText}</p>;
  if (!started) return null;
  return (
    <div className="card">
      <h2>{t('When you are ready')}</h2>
      <p className="muted">{t('You can leave this off and practice first.')}</p>
      <ErrorNote>{error}</ErrorNote>
      {blockers.length > 0 && <><p>{t('Still to do:')}</p><ul>{blockers.map((b) => <li key={b}>{tm(b)}</li>)}</ul></>}
      <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} />{' '}{confirmText}</label>
      <p><button type="button" disabled={busy || !confirmed || blockers.length > 0} onClick={() => run(onSwitch)}>{title}</button></p>
    </div>
  );
}

function TextingStep(props: StepProps) {
  const status = useLoad<TextingStatus>('/api/texting');
  return (
    <>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data && <TextingForm {...props} status={status.data} reload={status.reload} />}
    </>
  );
}

function TextingForm({ status, reload, next }: StepProps & { status: TextingStatus; reload: () => Promise<void> }) {
  const [people, setPeople] = useState({ contactEmail: status.settings.contactEmail, forwardTo: status.settings.forwardTo });
  const [account, setAccount] = useState({ accountSid: status.accountSid, authToken: '' });
  const [numbers, setNumbers] = useState<TwilioNumber[] | null>(null);
  const [picked, setPicked] = useState(status.number);
  const [connected, setConnected] = useState(false);
  const [approved, setApproved] = useState(false);
  const { run, busy, error } = useAction();
  const refresh = async () => {
    await reload();
    refreshBanner();
  };
  const find = () => run(async () => {
    setNumbers(null);
    const found = await api<TwilioNumber[]>('/api/texting/numbers', 'POST', account);
    setNumbers(found);
    if (!found.some((n) => n.number === picked)) setPicked(found.length === 1 ? found[0]!.number : '');
  });
  const use = () => run(async () => {
    try {
      await api('/api/texting/settings', 'PUT', people);
      await api('/api/texting/credentials', 'PUT', { ...account, number: picked, sender: status.number === picked ? status.sender : '' });
      setAccount((a) => ({ ...a, authToken: '' }));
      setNumbers(null);
      await api('/api/texting/test-connection', 'POST', {});
    } finally {
      await refresh();
    }
  });

  return (
    <>
      <div className="notice bad">{t('Carriers may refuse some kinds of business, including multi-level marketing. Check before paying Twilio to register.')}{' '}<Out href="https://github.com/blaineam/Shoutfetti/blob/main/docs/COMPLIANCE.md">{t('Compliance guide')}</Out></div>
      <Address />
      <div className="card">
        <p>{t('In Twilio, you need an account, a local phone number that can send picture messages, and an approved A2P 10DLC marketing campaign.')}{' '}<Out href="https://console.twilio.com">{t('Open Twilio')}</Out></p>
        <form onSubmit={(e) => { e.preventDefault(); void find(); }}>
          <div className="grid">
            <label>{t('Contact email (shown on your terms pages)')}<input type="email" required value={people.contactEmail} onChange={(e) => setPeople({ ...people, contactEmail: e.target.value })} /></label>
            <label>{t('Your cell: replies are forwarded here')}<input type="tel" required value={people.forwardTo} onChange={(e) => setPeople({ ...people, forwardTo: e.target.value })} /></label>
            <label>{t('Account SID')}<input required value={account.accountSid} autoComplete="off" onChange={(e) => { setAccount({ ...account, accountSid: e.target.value }); setNumbers(null); }} /></label>
            <label>{t('Auth Token')}<input type="password" autoComplete="off" value={account.authToken} placeholder={status.hasToken ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => { setAccount({ ...account, authToken: e.target.value }); setNumbers(null); }} /></label>
          </div>
          <p><button className={status.hasToken ? '' : 'primary'} disabled={busy}>{t('Find my numbers')}</button></p>
        </form>
        <ErrorNote>{error}</ErrorNote>
        {numbers && (
          <fieldset className="choices">
            <legend>{t('Which number do customers text?')}</legend>
            {numbers.length === 0 && <p>{t('This account has no phone numbers yet. Buy one in Twilio, then try again.')}</p>}
            {numbers.map((n) => (
              <label key={n.sid} className={`account${picked === n.number ? ' on' : ''}`}>
                <input type="radio" name="number" disabled={!n.sms} checked={picked === n.number} onChange={() => setPicked(n.number)} />
                <span><strong>{n.number}</strong><span className="muted">{n.name}</span></span>
                <span className={`badge ${n.mms ? 'good' : 'warn'}`}>{!n.sms ? t('Cannot text') : n.mms ? t('Texts and pictures') : t('Texts only')}</span>
              </label>
            ))}
            <p><button type="button" className="primary" disabled={busy || !picked} onClick={use}>{t('Use this number')}</button></p>
          </fieldset>
        )}
        {status.hasToken && !numbers && (
          <>
            <p className="issue good"><Check aria-hidden="true" />{t('Your number: {number}', { number: status.number })}</p>
            <TwilioConnect version={status.number} onChanged={(s) => setConnected(s.connected)} />
          </>
        )}
      </div>
      <SwitchOn
        title={t('Switch real texting on')} live={status.live} liveText={t('Real texting is on.')}
        blockers={connected ? status.blockers : [...status.blockers, msg('Connect incoming texts first, so that STOP replies reach you.')]}
        confirmText={t('Twilio has approved my texting campaign for this business and this kind of message.')}
        confirmed={approved} onConfirm={setApproved} started={status.hasToken}
        onSwitch={async () => { await api('/api/texting/live', 'POST', { on: true, carrierApproved: approved }); await refresh(); }}
      />
      <p className="muted">{t('Sending hours, limits and the sign-up page are under Inbox, in Texting setup.')}</p>
      <Onward done={status.live || (status.hasToken && connected)} next={next} />
    </>
  );
}

function Done({ state, save }: StepProps) {
  const settings = useLoad<Settings>('/api/settings');
  const contacts = useLoad<Contact[]>('/api/contacts');
  const social = useLoad<SocialStatus>('/api/social');
  const mail = useLoad<EmailStatus>('/api/email');
  const texting = useLoad<TextingStatus>('/api/texting');
  const { run, busy, error } = useAction();
  const rows: Array<[boolean, string, string]> = [
    [Boolean(settings.data?.businessName), t('Business'), settings.data?.businessName || t('Not set up yet')],
    [Boolean(contacts.data?.length), t('Contacts'), String(contacts.data?.length ?? 0)],
  ];
  if (state.uses.includes('social')) rows.push([Boolean(social.data?.live), t('Social posts'), social.data?.live ? t('On') : social.data?.connected ? t('Connected, switched off') : t('Not set up yet')]);
  if (state.uses.includes('email')) rows.push([Boolean(mail.data?.live), t('Email'), mail.data?.live ? t('On') : mail.data?.smtp ? t('Connected, switched off') : t('Not set up yet')]);
  if (state.uses.includes('texting')) rows.push([Boolean(texting.data?.live), t('Texting'), texting.data?.live ? t('On') : texting.data?.hasToken ? t('Connected, switched off') : t('Not set up yet')]);
  const finish = (to: string) => void run(async () => {
    await save({ finished: true });
    location.hash = to;
  });
  return (
    <>
      <p>{t('Here is where things stand. Anything not set up can wait: Home keeps the list.')}</p>
      <ErrorNote>{error}</ErrorNote>
      <ul className="card list summary-list">
        {rows.map(([ok, label, detail]) => (
          <li key={label}>
            {ok ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
            <strong>{label}</strong><span className="muted">{detail}</span>
          </li>
        ))}
      </ul>
      <div className="notice">
        <p><strong>{t('One more thing: keep your backup key safe.')}</strong></p>
        <p>{t('Backups cannot be opened without it. On the computer running Shoutfetti, this shows where it is. Copy that file somewhere else, such as a password manager.')}</p>
        <code className="secret">npm run cli -- admin key-path</code>
      </div>
      <p className="row wizard-next">
        <button className="primary" disabled={busy} onClick={() => finish('#/home')}>{t('Go to Home')}<ArrowRight aria-hidden="true" /></button>
        {state.uses.includes('social') && <button disabled={busy} onClick={() => finish('#/social/new')}>{t('Write my first post')}</button>}
      </p>
    </>
  );
}
