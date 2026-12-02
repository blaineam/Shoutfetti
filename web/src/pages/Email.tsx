import { useEffect, useState } from 'react';
import type { EmailNotice, EmailSettings, EmailStatus, MailSecurity } from '../../../src/shared/email.ts';
import { api, useLoad } from '../api.ts';
import { ErrorNote, useAction, when } from '../ui.tsx';
import { msg, t, tm } from '../i18n.ts';

const KIND: Record<EmailNotice['kind'], [string, string]> = {
  unsubscribed: [msg('unsubscribed'), ''], bounced: [msg('address bounces'), 'bad'], complaint: [msg('reported spam'), 'bad'],
  review: [msg('may want to stop'), 'warn'], problem: [msg('delivery problem'), 'warn'],
};

export function EmailNotices() {
  const notices = useLoad<EmailNotice[]>('/api/email/notices');
  const { run, busy, error } = useAction();
  useEffect(() => {
    const timer = setInterval(() => void notices.reload(), 15_000);
    return () => clearInterval(timer);
  }, [notices.reload]);
  const act = (work: () => Promise<unknown>) => run(async () => {
    await work();
    await notices.reload();
    dispatchEvent(new Event('texting-changed'));
  });
  return (
    <div className="card">
      <h2>{t('Email')}</h2>
      <p className="muted">{t('Unsubscribes, bounces and spam reports. Ordinary replies stay in your own email.')}</p>
      <ErrorNote>{notices.error || error}</ErrorNote>
      {notices.data?.some((n) => !n.read) && <button onClick={() => act(() => api('/api/email/notices/read', 'POST', {}))}>{t('Mark email notices as read')}</button>}
      {notices.data?.length === 0 && <p>{t('Nothing to report.')}</p>}
      <ul className="list">
        {notices.data?.map((n) => (
          <li key={n.id}>
            <p className="row" style={{ margin: 0 }}>
              <strong>{n.name || t('Not a contact')}</strong> <span>{n.address}</span> <span className="muted">{when(n.at)}</span>
              <span className={`badge ${KIND[n.kind][1]}`}>{t(KIND[n.kind][0])}</span>
              {!n.read && <span className="badge warn">{t('new')}</span>}
            </p>
            <div className="muted">{n.kind === 'review' ? n.detail : tm(n.detail)}</div>
            {n.held && (
              <div className="notice bad">{t('Their reply may be asking you to stop. Email campaigns to them are on hold until you decide.')}<p className="row">
                  <button disabled={busy} onClick={() => act(() => api(`/api/contacts/${n.contactId}/email-hold`, 'POST', { decision: 'opt_out' }))}>{t('Yes, unsubscribe them')}</button>
                  <button disabled={busy} onClick={() => { if (confirm(t('Only continue if they clearly did not ask you to stop.'))) void act(() => api(`/api/contacts/${n.contactId}/email-hold`, 'POST', { decision: 'keep' })); }}>{t('No, they still want email')}</button>
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EmailSetup() {
  const status = useLoad<EmailStatus>('/api/email');
  return (
    <>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data && <Setup status={status.data} reload={status.reload} />}
    </>
  );
}

interface ServerForm { host: string; port: string; security: MailSecurity; username: string; password: string; folder: string }

const PRESETS: Record<string, Partial<ServerForm>> = {
  ses: { host: 'email-smtp.us-east-1.amazonaws.com', port: '587', security: 'starttls' },
  sendgrid: { host: 'smtp.sendgrid.net', port: '587', security: 'starttls', username: 'apikey' },
};

function Setup({ status, reload }: { status: EmailStatus; reload: () => Promise<void> }) {
  const [form, setForm] = useState<EmailSettings>(status.settings);
  const serverForm = (saved: EmailStatus['smtp'] | EmailStatus['imap'], port: string, security: MailSecurity): ServerForm => ({
    host: saved?.host ?? '', port: saved ? String(saved.port) : port, security: saved?.security ?? security,
    username: saved?.username ?? '', password: '', folder: (saved && 'folder' in saved ? saved.folder : '') || 'INBOX',
  });
  const [smtp, setSmtp] = useState(() => serverForm(status.smtp, '587', 'starttls'));
  const [imap, setImap] = useState(() => serverForm(status.imap, '993', 'tls'));
  const [approved, setApproved] = useState(false);
  const [note, setNote] = useState('');
  const { run, busy, error } = useAction();
  const act = (done: string, work: () => Promise<unknown>) => run(async () => {
    setNote('');
    await work();
    await reload();
    dispatchEvent(new Event('texting-changed'));
    setNote(done);
  });
  const text = (key: 'fromName' | 'fromAddress' | 'replyTo' | 'postalAddress' | 'unsubscribeAddress' | 'sesTopicArn' | 'sendgridKey', label: string, type = 'text') => (
    <label>{t(label)}<input type={type} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>
  );

  const server = (which: 'smtp' | 'imap', value: ServerForm, set: (v: ServerForm) => void, saved: { hasPassword: boolean } | null) => (
    <form onSubmit={(e) => {
      e.preventDefault();
      void act(which === 'smtp' ? t('Sending server saved. Now test the connection.') : t('Mailbox saved. Now test the connection.'), async () => {
        await api(`/api/email/server/${which}`, 'PUT', { ...value, port: Number(value.port) });
        set({ ...value, password: '' });
      });
    }}>
      <div className="grid">
        <label>{which === 'smtp' ? t('SMTP server') : t('IMAP server')}<input required value={value.host} autoComplete="off" onChange={(e) => set({ ...value, host: e.target.value })} /></label>
        <label>{which === 'smtp' ? t('SMTP port') : t('IMAP port')}<input required inputMode="numeric" value={value.port} onChange={(e) => set({ ...value, port: e.target.value })} /></label>
        <label>{which === 'smtp' ? t('Sending security') : t('Mailbox security')}
          <select value={value.security} onChange={(e) => set({ ...value, security: e.target.value as MailSecurity })}>
            <option value="tls">{t('TLS from the start')}</option><option value="starttls">{t('STARTTLS')}</option><option value="none">{t('None (this computer only)')}</option>
          </select>
        </label>
        <label>{which === 'smtp' ? t('SMTP user name') : t('Mailbox user name')}<input value={value.username} autoComplete="off" onChange={(e) => set({ ...value, username: e.target.value })} /></label>
        <label>{which === 'smtp' ? t('SMTP password') : t('Mailbox password')}<input type="password" autoComplete="off" value={value.password} placeholder={saved?.hasPassword ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => set({ ...value, password: e.target.value })} /></label>
        {which === 'imap' && <label>{t('Folder')}<input value={value.folder} onChange={(e) => set({ ...value, folder: e.target.value })} /></label>}
      </div>
      <p className="row">
        <button disabled={busy}>{which === 'smtp' ? t('Save sending server') : t('Save mailbox')}</button>
        {which === 'imap' && saved && <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm(t('Stop reading this mailbox?'))) void act(t('Mailbox removed.'), () => api('/api/email/server/imap', 'PUT', { remove: true })); }}>{t('Remove mailbox')}</button>}
      </p>
    </form>
  );

  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      {note && <div className="notice good" role="status">{note}</div>}
      {status.warnings.map((w) => <div key={w} className="notice bad">{tm(w)}</div>)}
      <div className="card">
        <h2>{status.live ? t('Real email is ON') : t('Real email is off')}</h2>
        {status.problem && <div className="notice bad">{tm(status.problem)}</div>}
        {status.live ? (
          <button className="danger" disabled={busy} onClick={() => { if (confirm(t('Switch off? Sends in progress are paused.'))) void act(t('Real email is off.'), () => api('/api/email/live', 'POST', { on: false })); }}>{t('Switch real email off')}</button>
        ) : (
          <>
            {status.blockers.length > 0 && <><p>{t('Still to do:')}</p><ul>{status.blockers.map((b) => <li key={b}>{tm(b)}</li>)}</ul></>}
            <label className="check"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} />{' '}{t('My sending domain is set up (SPF, DKIM and DMARC) and my email provider allows this mail.')}</label>
            <p><button className="primary" disabled={busy || !approved || status.blockers.length > 0} onClick={() => act(t('Real email is on.'), () => api('/api/email/live', 'POST', { on: true, ready: approved }))}>{t('Switch real email on')}</button></p>
          </>
        )}
      </div>

      <form className="card" onSubmit={(e) => { e.preventDefault(); void act(t('Email settings saved.'), async () => setForm((await api<EmailStatus>('/api/email/settings', 'PUT', form)).settings)); }}>
        <h2>{t('Who your email is from')}</h2>
        <div className="grid">
          {text('fromName', msg('From name'))}
          {text('fromAddress', msg('From address (on your own domain)'), 'email')}
          {text('replyTo', msg('Replies go to (optional)'), 'email')}
          {text('unsubscribeAddress', msg('Unsubscribe address (optional, needs a mailbox below)'), 'email')}
        </div>
        <label style={{ marginTop: '.7rem' }}>{t('Postal address, shown in every marketing email (a PO box is fine)')}<input value={form.postalAddress} onChange={(e) => setForm({ ...form, postalAddress: e.target.value })} /></label>
        <div className="grid" style={{ marginTop: '.7rem' }}>
          <label>{t('Most emails in 24 hours')}<input type="number" value={form.dailyCap} onChange={(e) => setForm({ ...form, dailyCap: Number(e.target.value) })} /></label>
          <label>{t('Seconds between emails')}<input type="number" value={form.secondsBetween} onChange={(e) => setForm({ ...form, secondsBetween: Number(e.target.value) })} /></label>
        </div>
        <p><label className="check"><input type="checkbox" checked={form.signupOpen} onChange={(e) => setForm({ ...form, signupOpen: e.target.checked })} />{' '}{t('Accept email sign-ups on the web form (needs real email on)')}</label></p>
        <h2>{t('Bounce and spam reports (if your provider sends them)')}</h2>
        {text('sesTopicArn', msg('Amazon SES: SNS topic ARN'))}
        <p className="muted">{t('Subscribe the topic to this HTTPS address:')} <code>{status.sesWebhookUrl}</code></p>
        {text('sendgridKey', msg('SendGrid: signed event webhook verification key'))}
        <p className="muted">{t('Point the event webhook at this address:')} <code>{status.sendgridWebhookUrl}</code></p>
        <h2>{t('Send while this computer is off')}</h2>
        <p className="muted">{t('When you approve a send, the Cloudflare Worker keeps that batch and sends it on schedule, even if this computer is asleep. It holds your mail server sign-in, and only the people in each approved batch, sealed, and clears them when done. Writing and approving still happen here.')}</p>
        {status.cloud.available ? (
          <>
            <p><label className="check"><input type="checkbox" checked={form.cloudSending} onChange={(e) => setForm({ ...form, cloudSending: e.target.checked })} />{' '}{t('Let the Cloudflare Worker send my approved email')}</label></p>
            {status.settings.cloudSending && status.cloud.ready && !status.cloud.problem && <p className="notice good">{t('Ready: new sends will go from the Cloudflare Worker.')}</p>}
            {status.settings.cloudSending && !status.cloud.ready && !status.cloud.problem && <p className="muted">{t('Setting up the Worker…')}</p>}
            <p className="muted">{t('Bounce and spam reports, and unsubscribes sent by replying, are applied the next time this computer is on.')}</p>
          </>
        ) : (
          <p className="muted">{t('This needs your public pages on a Cloudflare Worker, up to date. Run npm run setup to update it.')}</p>
        )}
        {status.cloud.problem && <p className="notice bad">{tm(status.cloud.problem)}</p>}
        <p><button className="primary" disabled={busy}>{t('Save email settings')}</button></p>
      </form>

      <div className="card">
        <h2>{t('Sending server (SMTP)')}</h2>
        <p className="row">
          <button type="button" onClick={() => setSmtp({ ...smtp, ...PRESETS.ses })}>{t('Fill in for Amazon SES')}</button>
          <button type="button" onClick={() => setSmtp({ ...smtp, ...PRESETS.sendgrid })}>{t('Fill in for SendGrid')}</button>
        </p>
        <p className="muted">{t('For Amazon SES, change us-east-1 to your region and use SMTP credentials, not your AWS password.')}</p>
        {server('smtp', smtp, setSmtp, status.smtp)}
        <h2>{t('Mailbox to read (IMAP, optional)')}</h2>
        <p className="muted">{t('Where unsubscribe messages, returned mail and replies arrive. It is opened read-only.')}{status.mailboxCheckedAt && t(' Last checked {when}.', { when: when(status.mailboxCheckedAt) })}
        </p>
        {server('imap', imap, setImap, status.imap)}
        <p><button disabled={busy || !status.smtp} onClick={() => act(t('The mail connection works.'), () => api('/api/email/test-connection', 'POST', {}))}>{t('Test the mail connection')}</button></p>
      </div>
    </>
  );
}
