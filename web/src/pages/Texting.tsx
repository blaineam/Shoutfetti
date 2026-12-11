import { Inbox as InboxIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EARLIEST_HOUR, type InboxMessage, LATEST_HOUR, type TextingSettings, type TextingStatus, TIME_ZONES } from '../../../src/shared/texting.ts';
import { api, useLoad } from '../api.ts';
import { EmptyState, ErrorNote, PageHead, useAction, when } from '../ui.tsx';
import { EmailNotices } from './Email.tsx';
import { PhoneSetup } from './PhoneSetup.tsx';
import { TelnyxSetup } from './TelnyxSetup.tsx';
import { TwilioConnect } from './TwilioConnect.tsx';
import { msg, language, t, tm } from '../i18n.ts';

const hour = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(language, { hour: 'numeric' });

export function Texting({ action = '' }: { action?: string }) {
  const status = useLoad<TextingStatus>('/api/texting');
  // Setup moved to Settings; old links and the setup guide still land in the right place.
  useEffect(() => {
    if (action === 'setup' || action === 'email') location.replace(`#/settings/${action === 'setup' ? 'texting' : 'email'}`);
  }, [action]);
  return (
    <>
      <PageHead title={t('Inbox')} subtitle={t('Replies from customers, and unsubscribes and bounces from email.')}>
        <a className="button" href="#/settings/texting">{t('Texting settings')}</a>
      </PageHead>
      <ErrorNote>{status.error}</ErrorNote>
      {status.data?.warnings.map((w) => <div key={w} className="notice bad">{tm(w)}</div>)}
      {status.data && <><Inbox status={status.data} /><EmailNotices /></>}
    </>
  );
}

function Inbox({ status }: { status: TextingStatus }) {
  const inbox = useLoad<InboxMessage[]>('/api/inbox');
  const { run, busy, error } = useAction();
  useEffect(() => {
    const timer = setInterval(() => void inbox.reload(), 15_000);
    return () => clearInterval(timer);
  }, [inbox.reload]);
  const decide = (message: InboxMessage, decision: 'opt_out' | 'keep') => run(async () => {
    await api(`/api/contacts/${message.contactId}/hold`, 'POST', { decision });
    await inbox.reload();
  });
  return (
    <div className="card">
      <h2>{t('Texts')}</h2>
      <ErrorNote>{inbox.error || error}</ErrorNote>
      <p className="muted">
        {status.settings.forwardTo
          ? t('While real texting is on, replies are also forwarded to {forwardTo}. Tap the customer’s number to answer from your own phone.', { forwardTo: status.settings.forwardTo })
          : t('Add your cell number under Settings, Texting to have replies forwarded to you.')}
      </p>
      {inbox.data?.some((m) => !m.read) && <button onClick={() => run(async () => { await api('/api/inbox/read', 'POST', {}); await inbox.reload(); })}>{t('Mark all as read')}</button>}
      {inbox.data?.length === 0 && <EmptyState icon={InboxIcon} title={t('No texts yet')}>{t('Replies from your customers will show up here.')}</EmptyState>}
      <ul className="list">
        {inbox.data?.map((m) => (
          <li key={m.id}>
            <p className="row" style={{ margin: 0 }}>
              <strong>{m.name || t('Not a contact')}</strong>
              <a href={`sms:${m.fromPhone}`}>{m.fromPhone}</a>
              <span className="muted">{when(m.at)}</span>
              {!m.read && <span className="badge warn">{t('new')}</span>}
              {m.keyword && <span className="badge">{m.keyword.toUpperCase()}</span>}
            </p>
            <div className="bubble">{m.body || t('(no words)')}</div>
            {m.mediaIds.map((id) => <a key={id} href={`/api/inbox/pictures/${id}`} target="_blank" rel="noreferrer"><img className="mini" src={`/api/inbox/pictures/${id}`} alt={t('Picture they sent')} /></a>)}
            {m.pictures > m.mediaIds.length && <p className="muted">{t('{value} attachment(s) not kept here. See them in Twilio.', { value: m.pictures - m.mediaIds.length })}</p>}
            {m.flagged && m.held && (
              <div className="notice bad">{t('This may be a request to stop. Campaign texts to them are on hold until you decide.')}<p className="row">
                  <button disabled={busy} onClick={() => decide(m, 'opt_out')}>{t('Yes, opt them out')}</button>
                  <button disabled={busy} onClick={() => { if (confirm(t('Only continue if they clearly did not ask you to stop.'))) void decide(m, 'keep'); }}>{t('No, they still want texts')}</button>
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TextingSetup({ status, onChange }: { status: TextingStatus; onChange: () => Promise<void> }) {
  const [form, setForm] = useState<TextingSettings>(status.settings);
  const [account, setAccount] = useState({ accountSid: status.accountSid, authToken: '', number: status.number, sender: status.sender });
  const [approved, setApproved] = useState(false);
  const [note, setNote] = useState('');
  const { run, busy, error } = useAction();
  const act = (done: string, work: () => Promise<unknown>) => run(async () => {
    setNote('');
    await work();
    await onChange();
    dispatchEvent(new Event('texting-changed'));
    setNote(done);
  });
  const set = (patch: Partial<TextingSettings>) => setForm({ ...form, ...patch });
  const viaPhone = form.sendVia === 'phone';
  const viaTelnyx = form.sendVia === 'telnyx';
  // Shown at once, and put back if it could not be saved.
  const choose = (sendVia: TextingSettings['sendVia']) => {
    const before = form;
    setForm({ ...form, sendVia });
    return act(t('Settings saved.'), async () => {
      try {
        setForm((await api<TextingStatus>('/api/texting/settings', 'PUT', { sendVia })).settings);
      } catch (error) {
        setForm(before);
        throw error;
      }
    });
  };
  const text = (key: 'contactEmail' | 'forwardTo' | 'directNumber', label: string, type = 'text') => (
    <label>{t(label)}<input type={type} value={form[key]} onChange={(e) => set({ [key]: e.target.value })} /></label>
  );
  const number = (key: 'messagesPerMonth' | 'dailyCap' | 'secondsBetween', label: string) => (
    <label>{label}<input type="number" value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} /></label>
  );

  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      {note && <div className="notice good" role="status">{note}</div>}
      <div className="card">
        <h2>{status.live ? t('Real texting is ON') : t('Real texting is off')}</h2>
        {status.problem && <div className="notice bad">{tm(status.problem)}</div>}
        {status.live ? (
          <>
            <p className="muted">{t('Missed messages last checked: {when}', { when: status.lastChecked ? when(status.lastChecked) : t('not yet') })}</p>
            <button className="danger" disabled={busy} onClick={() => { if (confirm(t('Switch off? Sends in progress are paused.'))) void act(t('Real texting is off.'), () => api('/api/texting/live', 'POST', { on: false })); }}>{t('Switch real texting off')}</button>
          </>
        ) : (
          <>
            {status.blockers.length > 0 && <><p>{t('Still to do:')}</p><ul>{status.blockers.map((b) => <li key={b}>{tm(b)}</li>)}</ul></>}
            <label className="check">
              <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} />{viaPhone
                ? t('I understand these texts come from my own phone number, and that a phone company may limit a personal line used for marketing.')
                : viaTelnyx ? t('Telnyx has approved my texting campaign for this business and this kind of message.')
                : t('Twilio has approved my texting campaign for this business and this kind of message.')}</label>
            <p><button className="primary" disabled={busy || !approved || status.blockers.length > 0} onClick={() => act(t('Real texting is on.'), () => api('/api/texting/live', 'POST', { on: true, carrierApproved: approved }))}>{t('Switch real texting on')}</button></p>
          </>
        )}
      </div>

      <div className="card">
        <h2>{t('How do texts get sent?')}</h2>
        <label className="check"><input type="radio" name="via" checked={!viaPhone && !viaTelnyx} disabled={busy || status.live} onChange={() => void choose('twilio')} /> {t('Through Twilio, a texting service. It has a registration process and costs a little for each text.')}</label>
        <label className="check"><input type="radio" name="via" checked={viaTelnyx} disabled={busy || status.live} onChange={() => void choose('telnyx')} /> {t('Through Telnyx, a texting service that usually costs less per text. Same registration process.')}</label>
        <label className="check"><input type="radio" name="via" checked={viaPhone} disabled={busy || status.live} onChange={() => void choose('phone')} /> {t('From my own iPhone, so texts come from my real number. No service to pay, best for a small list.')}</label>
        {status.live && <p className="muted">{t('Switch real texting off to change this.')}</p>}
      </div>
      {viaPhone && <PhoneSetup status={status} onChange={onChange} />}
      {viaTelnyx && <TelnyxSetup status={status} onChange={onChange} />}

      <form className="card" onSubmit={(e) => { e.preventDefault(); void act(t('Settings saved.'), async () => setForm((await api<TextingStatus>('/api/texting/settings', 'PUT', form)).settings)); }}>
        <h2>{t('Replies and sign-ups')}</h2>
        <div className="grid">
          {text('contactEmail', msg('Contact email (shown on your terms pages)'), 'email')}
          {!viaPhone && text('forwardTo', msg('Your cell: replies are forwarded here'), 'tel')}
          {viaPhone ? text('directNumber', msg('Your phone number: customers text JOIN to it'), 'tel') : text('directNumber', msg('Number customers may text you on directly'), 'tel')}
          {number('messagesPerMonth', t('Most marketing texts per month'))}
          {!viaPhone && <label>{t('Who answers STOP and HELP?')}<select value={form.keywordReplies} onChange={(e) => set({ keywordReplies: e.target.value as 'twilio' | 'app' })}>
              <option value="twilio">{viaTelnyx ? t('Telnyx (usual)') : t('Twilio (usual)')}</option>
              <option value="app">{t('Shoutfetti')}</option>
            </select>
          </label>}
        </div>
        {!viaPhone && <p className="muted">{viaTelnyx ? t('Choose Shoutfetti only if Telnyx’s own STOP and HELP replies are turned off, or people get two.') : t('Choose Shoutfetti only if Twilio’s own STOP and HELP replies are turned off, or people get two.')}</p>}
        {!viaPhone && <p><label className="check"><input type="checkbox" checked={form.autoReply} onChange={(e) => set({ autoReply: e.target.checked })} />{' '}{t('Tell people who reply how to reach you directly (at most every 3 days)')}</label></p>}
        <p><label className="check"><input type="checkbox" checked={form.signupOpen} onChange={(e) => set({ signupOpen: e.target.checked })} />{' '}{t('Accept sign-ups on the web form (needs real texting on)')}</label></p>
        <h2>{t('When campaigns may send')}</h2>
        <p className="muted">{t('Only when it is within these hours in every time zone you tick. Check the rules where your customers live: some are stricter.')}</p>
        <div className="row">
          {Object.entries(TIME_ZONES).map(([zone, label]) => (
            <label key={zone} className="check"><input type="checkbox" checked={form.timeZones.includes(zone)} onChange={(e) => set({ timeZones: e.target.checked ? [...form.timeZones, zone] : form.timeZones.filter((z) => z !== zone) })} /> {t(label)}</label>
          ))}
        </div>
        <div className="grid" style={{ marginTop: '.7rem' }}>
          <label>{t('From')}<select value={form.startHour} onChange={(e) => set({ startHour: Number(e.target.value) })}>
              {Array.from({ length: LATEST_HOUR - EARLIEST_HOUR }, (_, i) => EARLIEST_HOUR + i).map((h) => <option key={h} value={h}>{hour(h)}</option>)}
            </select>
          </label>
          <label>{t('Until')}<select value={form.endHour} onChange={(e) => set({ endHour: Number(e.target.value) })}>
              {Array.from({ length: LATEST_HOUR - EARLIEST_HOUR }, (_, i) => EARLIEST_HOUR + 1 + i).map((h) => <option key={h} value={h}>{hour(h)}</option>)}
            </select>
          </label>
          {number('dailyCap', t('Most texts in 24 hours'))}
          {number('secondsBetween', t('Seconds between texts'))}
        </div>
        {!viaPhone && !viaTelnyx && <><h2>{t('Send while this computer is off')}</h2>
        <p className="muted">{t('When you approve a send, the Cloudflare Worker keeps that batch and sends it on schedule, even if this computer is asleep. It holds your Twilio sign-in, and only the people in each approved batch, sealed, and clears them when done. Writing and approving still happen here.')}</p>
        {status.cloud.available ? (
          <>
            <p><label className="check"><input type="checkbox" checked={form.cloudSending} onChange={(e) => set({ cloudSending: e.target.checked })} />{' '}{t('Let the Cloudflare Worker send my approved texts')}</label></p>
            {status.settings.cloudSending && status.cloud.ready && !status.cloud.problem && <p className="notice good">{t('Ready: new sends will go from the Cloudflare Worker.')}</p>}
            {status.settings.cloudSending && !status.cloud.ready && !status.cloud.problem && <p className="muted">{t('Setting up the Worker…')}</p>}
          </>
        ) : (
          <p className="muted">{t('This needs your public pages on a Cloudflare Worker, up to date. Run npm run setup to update it.')}</p>
        )}
        {status.cloud.problem && <p className="notice bad">{tm(status.cloud.problem)}</p>}</>}
        <p><button className="primary" disabled={busy}>{t('Save settings')}</button></p>
      </form>

      {!viaPhone && !viaTelnyx && <form className="card" onSubmit={(e) => {
        e.preventDefault();
        void act(t('Twilio details saved. Now test the connection.'), async () => { await api('/api/texting/credentials', 'PUT', account); setAccount({ ...account, authToken: '' }); });
      }}>
        <h2>{t('Twilio account')}</h2>
        <p className="muted">{t('Saving changes switches real texting off until you turn it on again.')}</p>
        <div className="grid">
          <label>{t('Account SID')}<input value={account.accountSid} autoComplete="off" onChange={(e) => setAccount({ ...account, accountSid: e.target.value })} /></label>
          <label>{t('Auth Token')}<input type="password" autoComplete="off" value={account.authToken} placeholder={status.hasToken ? t('Saved. Leave empty to keep it.') : ''} onChange={(e) => setAccount({ ...account, authToken: e.target.value })} /></label>
          <label>{t('Your Twilio phone number')}<input type="tel" value={account.number} onChange={(e) => setAccount({ ...account, number: e.target.value })} /></label>
          <label>{t('Messaging Service SID (optional)')}<input value={account.sender} onChange={(e) => setAccount({ ...account, sender: e.target.value })} /></label>
        </div>
        <p className="row">
          <button disabled={busy}>{t('Save Twilio details')}</button>
          <button type="button" disabled={busy || !status.hasToken} onClick={() => act(t('The connection works.'), () => api('/api/texting/test-connection', 'POST', {}))}>{t('Test connection')}</button>
        </p>
      </form>}

      {!viaPhone && !viaTelnyx && <div className="card">
        <h2>{t('Incoming texts')}</h2>
        {status.hasToken ? <TwilioConnect version={`${status.accountSid} ${status.number}`} /> : <p className="muted">{t('Save your Twilio details first.')}</p>}
        <details>
          <summary>{t('Or set it by hand in Twilio')}</summary>
          <p className="muted">{t('In Twilio, set the number’s incoming message webhook (HTTP POST) to:')}</p>
          <code className="secret">{status.webhookUrl}</code>
        </details>
      </div>}

      <div className="card">
        <h2>{t('Your sign-up page')}</h2>
        <p><a href="/join" target="_blank" rel="noreferrer">{status.joinUrl}</a></p>
        <p className="muted">{t('Share the link or print the code. Customers can also text JOIN to your Twilio number. Either way, they confirm by replying YES.')} {t('Read your pages before using them: they are a starting point, not legal advice. They appear once your business name and contact email are saved.')} <a href="/terms" target="_blank" rel="noreferrer">{t('Terms')}</a> · <a href="/privacy" target="_blank" rel="noreferrer">{t('Privacy policy')}</a></p>
        <div className="qr-row">
          <figure><img src="/api/texting/join-qr.svg" alt={t('QR code for your sign-up page')} width={180} height={180} /><figcaption className="muted">{t('Opens your sign-up page')}</figcaption></figure>
          {status.businessNumber && <figure><img src="/api/texting/join-qr.svg?kind=text" alt={t('QR code that starts a text to JOIN')} width={180} height={180} /><figcaption className="muted">{t('Starts a text saying JOIN')}</figcaption></figure>}
        </div>
        <p className="muted">{t('Test both codes with an iPhone and an Android phone before printing.')}</p>
        <button type="button" disabled={busy} onClick={() => act(t('Two signs were added to Flyers. Open Flyers to restyle or print them.'), () => api('/api/texting/signup-signs', 'POST'))}>{t('Make printable signs')}</button>
        {status.waitingForYes.length > 0 && (
          <>
            <h2>{t('Waiting for YES')}</h2>
            <ul className="list">{status.waitingForYes.map((w) => <li key={w.phone}>{w.phone} <span className="muted">{tm(w.source)}, {when(w.at)}</span></li>)}</ul>
          </>
        )}
      </div>
    </>
  );
}
