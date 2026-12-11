import { Mail, MessageSquareText } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { MONTHS, type Part } from '../../../src/shared/template.ts';
import type { Flyer } from '../../../src/shared/flyer.ts';
import type { Campaign, CampaignPreview, Contact, Recipient, SendPlan, Settings } from '../../../src/shared/types.ts';
import { api, message, useLoad } from '../api.ts';
import { ChipEditor } from '../ChipEditor.tsx';
import { type SendChoice, SendDialog } from '../SendDialog.tsx';
import { EmptyState, ErrorNote, PageHead, useAction } from '../ui.tsx';
import { mayLeave, useUnsaved } from '../unsaved.ts';
import { monthName, t, tm } from '../i18n.ts';

interface Draft {
  id: number | null;
  name: string;
  parts: Part[];
  audience: { tags: string[]; birthdayMonth: number | null };
  flyerId: number | null;
  directNumber: boolean;
  shortenLinks: boolean;
  channel: 'sms' | 'email';
  subject: Part[];
}
const NEW: Draft = { id: null, name: '', parts: [], audience: { tags: [], birthdayMonth: null }, flyerId: null, directNumber: false, shortenLinks: false, channel: 'sms', subject: [] };

export function Messages({ action: route = '' }: { action?: string }) {
  // "text@1767225600000": a new text planned for that moment, from the calendar.
  const [action = '', planned] = route.split('@');
  const plannedFor = Number(planned) || undefined;
  const campaigns = useLoad<Campaign[]>('/api/campaigns');
  const settings = useLoad<Settings>('/api/settings');
  const contacts = useLoad<Contact[]>('/api/contacts');
  const flyers = useLoad<Flyer[]>('/api/flyers');
  // Opened straight into a new message from the Home page.
  const [draft, setDraft] = useState<Draft | null>(() => (action === 'text' ? NEW : action === 'email' ? { ...NEW, channel: 'email' } : null));

  if (draft && settings.data && contacts.data && flyers.data) {
    return (
      <Composer
        initial={draft} plannedFor={plannedFor} customFields={settings.data.customFields} flyers={flyers.data}
        tags={[...new Set(contacts.data.flatMap((c) => c.tags))].sort()}
        onBack={() => { setDraft(null); void campaigns.reload(); }}
      />
    );
  }
  return (
    <>
      <PageHead title={t('Messages')} subtitle={t('Texts and emails to the people who asked for them.')}>
        <button className="primary" onClick={() => setDraft(NEW)}><MessageSquareText aria-hidden="true" />{t('New text message')}</button>
        <button className="primary" onClick={() => setDraft({ ...NEW, channel: 'email' })}><Mail aria-hidden="true" />{t('New email')}</button>
      </PageHead>
      <ErrorNote>{campaigns.error || settings.error || contacts.error}</ErrorNote>
      <div className="card">
        {campaigns.data?.length === 0 && <EmptyState icon={MessageSquareText} title={t('No messages yet.')}>{t('Write a text or an email to the people who asked for them. You can practice first.')}</EmptyState>}
        <ul className="list">
          {campaigns.data?.map((c) => (
            <li key={c.id}><button className="item button" onClick={() => setDraft(c)}><strong>{c.name}</strong><span className="badge">{c.channel === 'email' ? t('Email') : t('Text')}</span></button></li>
          ))}
        </ul>
      </div>
    </>
  );
}

function Composer({ initial, plannedFor, customFields, tags, flyers, onBack }: {
  initial: Draft; plannedFor?: number; customFields: string[]; tags: string[]; flyers: Flyer[]; onBack: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(JSON.stringify(initial));
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [plan, setPlan] = useState<SendPlan | null>(null);
  const [done, setDone] = useState('');
  const { run, busy, error } = useAction();
  const dirty = JSON.stringify(draft) !== saved;
  const email = initial.channel === 'email';
  const previewKey = JSON.stringify([draft.parts, draft.subject, draft.audience, draft.flyerId, draft.directNumber, draft.shortenLinks]);
  const channelStatus = useLoad<{ live: boolean; settings?: { cloudSending?: boolean }; cloud?: { ready: boolean } }>(email ? '/api/email' : '/api/texting');
  const live = channelStatus.data?.live ?? false;
  const cloud = Boolean(channelStatus.data?.settings?.cloudSending && channelStatus.data?.cloud?.ready);
  const flyer = flyers.find((f) => f.id === draft.flyerId);
  useUnsaved(dirty);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api<CampaignPreview>('/api/preview', 'POST', draft).then(
        (p) => { if (current) { setPreview(p); setPreviewError(''); } },
        (e) => { if (current) { setPreview(null); setPreviewError(message(e)); } },
      );
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [previewKey]);

  const save = async () => {
    const result = await api<Campaign>(draft.id ? `/api/campaigns/${draft.id}` : '/api/campaigns', draft.id ? 'PUT' : 'POST', draft);
    const next = { ...draft, id: result.id, name: result.name };
    setDraft(next);
    setSaved(JSON.stringify(next));
    return result.id;
  };
  const review = () => run(async () => {
    setDone('');
    const id = await save();
    setPlan(await api<SendPlan>(`/api/campaigns/${id}/plan`, 'POST', {}));
  });
  const send = (choice: SendChoice) => run(async () => {
    try {
      const result = await api<{ queued: number }>(`/api/campaigns/${draft.id}/send`, 'POST', { planId: plan!.planId, ...choice });
      const values = { count: result.queued };
      setDone(choice.sendAt
        ? email ? t('Scheduled: {count} emails. Pause or cancel under History.', values) : t('Scheduled: {count} texts. Pause or cancel under History.', values)
        : email ? t('Started: {count} emails. Pause or cancel under History.', values) : t('Started: {count} texts. Pause or cancel under History.', values));
    } finally {
      setPlan(null);
    }
  });
  const test = (contactId: number) => run(async () => {
    const id = await save();
    const result = await api<{ to?: string }>(`/api/campaigns/${id}/test`, 'POST', { contactId });
    setDone(email ? t('A test is on its way to {to}.', { to: result.to ?? '' }) : t('A test is on its way to your own phone.'));
  });
  const practice = () => run(async () => {
    try {
      const result = await api<{ simulated: number; skipped: number }>(
        `/api/campaigns/${draft.id}/practice-send`, 'POST', { planId: plan!.planId });
      const values = { count: result.simulated, skipped: result.skipped };
      setDone(email
        ? t('Practice run recorded: {count} would be emailed and {skipped} skipped. Nothing was sent.', values)
        : t('Practice run recorded: {count} would be texted and {skipped} skipped. Nothing was sent.', values));
    } finally {
      setPlan(null);
    }
  });

  return (
    <>
      <div className="row between" style={{ marginBottom: '1rem' }}>
        <button onClick={() => { if (mayLeave()) onBack(); }}>{t('← All messages')}</button>
        <h1>{!draft.id ? (email ? t('New email') : t('New text message')) : email ? t('Edit email') : t('Edit text message')}</h1>
        {draft.id && (
          <button className="danger" disabled={busy} onClick={() => run(async () => {
            if (!confirm(t('Delete this message and its practice history?'))) return;
            await api(`/api/campaigns/${draft.id}`, 'DELETE');
            onBack();
          })}>{t('Delete')}</button>
        )}
      </div>
      <ErrorNote>{error}</ErrorNote>
      {done && <div className="notice good" role="status">{done} <a href="#/history">{t('See history')}</a></div>}
      <div className="compose">
      <div>
      <div className="card">
        <label>{t('Name (only you see this)')}<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        {email && (
          <>
            <p className="field-name">{t('Subject')}</p>
            <ChipEditor label={t('Subject')} singleLine initial={initial.subject} customFields={customFields} onChange={(subject) => setDraft((d) => ({ ...d, subject }))} />
            <p className="field-name">{t('Message')}</p>
          </>
        )}
        <ChipEditor initial={initial.parts} customFields={customFields} onChange={(parts) => setDraft((d) => ({ ...d, parts }))} />
        {email ? (
          <p className="muted">{t('Your postal address and an unsubscribe link are added to the end. Keep the subject honest about what is inside.')}</p>
        ) : (
          <>
            <p className="muted">{t('Your business footer is added to the end. Tap a purple button in the message to change it.')}</p>
            <label className="check">
              <input type="checkbox" checked={draft.directNumber} onChange={(e) => setDraft({ ...draft, directNumber: e.target.checked })} />{t('Add “Text or call me directly” with my number')}</label>
            <label className="check">
              <input type="checkbox" checked={draft.shortenLinks} onChange={(e) => setDraft({ ...draft, shortenLinks: e.target.checked })} />{t('Make long links in this text short, on my own address')}</label>
            {draft.shortenLinks && <p className="muted">{t('The preview shows the short links, and the length counted is the short one. Your public address must be set up.')}</p>}
          </>
        )}
      </div>
      <div className="card">
        <h2>{t('Flyer')}</h2>
        <label>{t('Send a picture with it')}<select value={draft.flyerId ?? ''} onChange={(e) => setDraft({ ...draft, flyerId: Number(e.target.value) || null })}>
            <option value="">{t('No flyer (text only)')}</option>
            {flyers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        {flyers.length === 0 && <p className="muted">{t('Make one under')}{' '}<a href="#/flyers" onClick={(e) => { if (!mayLeave()) e.preventDefault(); }}>{t('Flyers')}</a>.</p>}
      </div>
      <div className="card">
        <h2>{t('Who it is for')}</h2>
        <div className="grid">
          <label>{t('Birthday month')}<select value={draft.audience.birthdayMonth ?? ''} onChange={(e) => setDraft({ ...draft, audience: { ...draft.audience, birthdayMonth: Number(e.target.value) || null } })}>
              <option value="">{t('Any')}</option>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{monthName(i)}</option>)}
            </select>
          </label>
        </div>
        {tags.length > 0 && (
          <fieldset style={{ border: 0, padding: 0 }}>
            <legend className="muted">{t('Only people with any of these tags (none checked means everyone)')}</legend>
            <div className="row">
              {tags.map((tag) => (
                <label key={tag} className="check">
                  <input type="checkbox" checked={draft.audience.tags.includes(tag)} onChange={(e) => setDraft({
                    ...draft, audience: { ...draft.audience, tags: e.target.checked ? [...draft.audience.tags, tag] : draft.audience.tags.filter((x) => x !== tag) },
                  })} /> {tag}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>
      </div>
      <aside>
      <ErrorNote>{previewError}</ErrorNote>
      {preview && <Preview preview={preview} flyer={flyer} draft={draft} onTest={live ? test : undefined} busy={busy} />}
      <p className="row">
        <button disabled={busy} onClick={() => run(save)}>{dirty ? t('Save draft') : t('Saved')}</button>
        <button className="primary" disabled={busy || !preview?.eligibleCount} onClick={review}>{live ? t('Review and send') : t('Review practice send')}</button>
      </p>
      </aside>
      </div>
      {plan && (
        <SendDialog plan={plan} email={email} flyerName={flyer?.name} live={live} busy={busy} plannedFor={plannedFor} cloud={cloud} onSend={send} onPractice={practice} onClose={() => setPlan(null)} />
      )}
    </>
  );
}

function Preview({ preview, flyer, draft, onTest, busy }: {
  preview: CampaignPreview; flyer: Flyer | undefined; draft: Draft; onTest: ((contactId: number) => void) | undefined; busy: boolean;
}) {
  const email = draft.channel === 'email';
  const [contactId, setContactId] = useState<number | null>(null);
  const { recipients } = preview;
  const found = recipients.findIndex((r) => r.contactId === contactId);
  const index = Math.max(found, 0);
  const shown: Recipient | undefined = recipients[index];
  const [leastDetails, longest] = useMemo(() => [
    [...recipients].sort((a, b) => a.detailCount - b.detailCount)[0],
    [...recipients].sort((a, b) => b.body.length - a.body.length)[0],
  ], [recipients]);

  return (
    <div className="card">
      <h2>{t('Preview')}</h2>
      <p className="row">
        <span className="badge good">{email ? t('Would be emailed: {count}', { count: preview.eligibleCount }) : t('Would be texted: {count}', { count: preview.eligibleCount })}</span>
        <span className="badge">{t('Skipped: {skippedCount}', { skippedCount: preview.skippedCount })}</span>
      </p>
      {!shown ? <p className="muted">{t('No contacts match this audience.')}</p> : (
        <>
          <p className="row">
            <button aria-label={t('Previous contact')} disabled={index === 0} onClick={() => setContactId(recipients[index - 1]!.contactId)}>‹</button>
            <button aria-label={t('Next contact')} disabled={index === recipients.length - 1} onClick={() => setContactId(recipients[index + 1]!.contactId)}>›</button>
            <button onClick={() => setContactId(leastDetails!.contactId)}>{t('Fewest details')}</button>
            <button onClick={() => setContactId(longest!.contactId)}>{t('Longest')}</button>
          </p>
          <p><strong>{shown.name}</strong> <span className="muted">{t('({value} of {count})', { value: index + 1, count: recipients.length })}</span>{' '}
            {shown.eligible ? <span className="badge good">{email ? t('Would be emailed') : t('Would be texted')}</span> : <span className="badge warn">{t('Skipped: {reason}', { reason: tm(shown.reason) })}</span>}
          </p>
          {email ? <EmailPreview draft={draft} contactId={shown.contactId} flyerVersion={flyer?.updatedAt} /> : (
            <>
              {flyer && (
                <img
                  className="flyer-in-message" alt={t('Flyer as {name} would see it', { name: shown.name ?? '' })}
                  src={`/api/flyers/${flyer.id}/image.jpg?size=preview&contactId=${shown.contactId}&v=${encodeURIComponent(flyer.updatedAt)}`}
                />
              )}
              <div className="bubble" data-testid="bubble">{shown.body || '(empty)'}</div>
            </>
          )}
          {onTest && <p><button disabled={busy} onClick={() => onTest(shown.contactId)}>{email ? t('Send this one to my email as a test') : t('Send this one to my phone as a test')}</button></p>}
          {!email && <p className="muted">{flyer ? t('Sent as one picture message.') : t('Text segments: {count}', { count: shown.segments })}{!flyer && shown.encoding === 'UCS-2' && ` ${t('Emoji or special characters make each segment shorter.')}`}</p>}
        </>
      )}
    </div>
  );
}

/** The email as it will look, built by the server. It cannot run scripts or follow links. */
function EmailPreview({ draft, contactId, flyerVersion }: { draft: Draft; contactId: number; flyerVersion: string | undefined }) {
  const [scheme, setScheme] = useState<'light' | 'dark'>(() => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  const [shown, setShown] = useState<{ subject: string; html: string } | null>(null);
  const [error, setError] = useState('');
  const key = JSON.stringify([draft.subject, draft.parts, draft.flyerId, contactId, scheme, flyerVersion]);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api<{ subject: string; html: string }>('/api/email-preview', 'POST', { ...draft, contactId, scheme }).then(
        (p) => { if (current) { setShown(p); setError(''); } },
        (e) => { if (current) setError(message(e)); },
      );
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [key]);
  return (
    <>
      <ErrorNote>{error}</ErrorNote>
      <p className="row" role="group" aria-label={t('Preview appearance')}>
        {(['light', 'dark'] as const).map((value) => (
          <button key={value} aria-pressed={scheme === value} className={scheme === value ? 'primary' : ''} onClick={() => setScheme(value)}>
            {value === 'light' ? t('In light mail') : t('In dark mail')}
          </button>
        ))}
      </p>
      <p><span className="muted">{t('Subject:')}{' '}</span><strong data-testid="email-subject">{shown?.subject || '(empty)'}</strong></p>
      <iframe title={t('Email preview')} className="email-frame" sandbox="" srcDoc={shown?.html ?? ''} />
      <p className="muted">{t('Mail apps differ, and some change colors themselves. Send yourself a test to be sure.')}</p>
    </>
  );
}
