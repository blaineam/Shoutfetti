import { UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ConsentEvent, Contact, ContactFields, Settings } from '../../../src/shared/types.ts';
import { api, useLoad } from '../api.ts';
import { Avatar, ConsentBadge, Dialog, ErrorNote, PageHead, STATUS_LABEL, useAction, when } from '../ui.tsx';
import { LANGUAGES, language, msg, t, tm } from '../i18n.ts';

const FIELDS: Array<[keyof ContactFields, string, string?]> = [
  ['firstName', msg('First name')], ['lastName', msg('Last name')], ['preferredName', msg('Preferred name (used in messages)')],
  ['phone', msg('Mobile number'), 'tel'], ['email', msg('Email'), 'email'], ['birthday', msg('Birthday, month first (3/14, or 1980-03-14)')],
  ['street', msg('Street')], ['city', msg('City')], ['region', msg('State')], ['postalCode', msg('ZIP code')],
  ['skinType', msg('Skin type')], ['shade', msg('Shade')], ['favoriteProducts', msg('Favorite products')],
  ['lastOrder', msg('Last order')], ['reorderDate', msg('Reorder date')],
];

const BLANK = {
  ...Object.fromEntries(FIELDS.map(([key]) => [key, ''])), notes: '', tags: [], custom: {}, language: '',
} as unknown as ContactFields;

export const contactName = (c: Contact) =>
  [c.preferredName || c.firstName, c.lastName].filter(Boolean).join(' ') || c.phone || c.email || 'Unnamed';

const birthdayText = (c: Contact) =>
  c.birthMonth ? new Date(Date.UTC(2000, c.birthMonth - 1, c.birthDay!)).toLocaleDateString(language, { month: 'long', day: 'numeric', timeZone: 'UTC' }) : '';

export function Contacts() {
  const contacts = useLoad<Contact[]>('/api/contacts');
  const settings = useLoad<Settings>('/api/settings');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [tag, setTag] = useState('');
  const [open, setOpen] = useState<Contact | 'new' | null>(null);
  const tags = useMemo(() => [...new Set(contacts.data?.flatMap((c) => c.tags))].sort(), [contacts.data]);
  const shown = (contacts.data ?? []).filter((c) => {
    const haystack = `${c.firstName} ${c.preferredName} ${c.lastName} ${c.phone} ${c.email}`.toLowerCase();
    if (!haystack.includes(search.trim().toLowerCase())) return false;
    if (tag && !c.tags.includes(tag)) return false;
    if (filter === 'opted_in') return c.smsStatus === 'opted_in';
    if (filter === 'opted_out') return c.smsStatus === 'opted_out' || c.emailStatus === 'opted_out';
    if (filter === 'not_yet') return c.smsStatus === 'unknown' || c.smsStatus === 'pending';
    return true;
  });

  return (
    <>
      <PageHead title={t('Contacts')}>
        <button className="primary" onClick={() => setOpen('new')}><UserPlus aria-hidden="true" />{t('Add contact')}</button>
      </PageHead>
      <ErrorNote>{contacts.error}</ErrorNote>
      <div className="card">
        <div className="grid">
          <label>{t('Search')}<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
          <label>{t('Consent')}<select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">{t('Everyone')}</option>
              <option value="opted_in">{t('Opted in to texts')}</option>
              <option value="not_yet">{t('Not opted in to texts yet')}</option>
              <option value="opted_out">{t('Opted out of anything')}</option>
            </select>
          </label>
          <label>{t('Tag')}<select value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">{t('Any tag')}</option>
              {tags.map((name) => <option key={name}>{name}</option>)}
            </select>
          </label>
        </div>
        <p className="muted" aria-live="polite">{t('{shown} of {total} contacts', { shown: shown.length, total: contacts.data?.length ?? 0 })}</p>
        <ul className="list">
          {shown.map((c) => (
            <li key={c.id}>
              <button className="item button" onClick={() => setOpen(c)}>
                <span className="person">
                <Avatar name={contactName(c)} />
                <span>
                  <strong>{contactName(c)}</strong>
                  <br />
                  <span className="muted">{[c.phone, c.email, birthdayText(c), c.tags.join(', ')].filter((v) => v && v !== contactName(c)).join(' · ')}</span>
                </span>
                </span>
                <span className="row">
                  <ConsentBadge channel="Text" status={c.smsStatus} />
                  <ConsentBadge channel="Email" status={c.emailStatus} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open && settings.data && (
        <ContactDialog
          key={open === 'new' ? 'new' : open.id}
          contact={open === 'new' ? null : open}
          customFields={settings.data.customFields}
          onClose={() => setOpen(null)}
          onChanged={(next) => { setOpen(next); void contacts.reload(); }}
        />
      )}
    </>
  );
}

function ContactDialog({ contact, customFields, onClose, onChanged }: {
  contact: Contact | null; customFields: string[]; onClose: () => void; onChanged: (c: Contact | null) => void;
}) {
  const [form, setForm] = useState<ContactFields>(contact ?? BLANK);
  const [tagText, setTagText] = useState(contact?.tags.join(', ') ?? '');
  const { run, busy, error } = useAction();
  const set = (key: keyof ContactFields, value: string) => setForm({ ...form, [key]: value });

  const save = () => run(async () => {
    const payload = { ...form, tags: tagText.split(/[,;]/) };
    await api(contact ? `/api/contacts/${contact.id}` : '/api/contacts', contact ? 'PUT' : 'POST', payload);
    onChanged(null);
  });
  const remove = () => run(async () => {
    if (!confirm(t('Delete this contact for good? If they opted out, only their number or email is kept so they stay opted out.'))) return;
    await api(`/api/contacts/${contact!.id}`, 'DELETE');
    onChanged(null);
  });

  return (
    <Dialog title={contact ? contactName(contact) : t('New contact')} onClose={onClose}>
      <ErrorNote>{error}</ErrorNote>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid">
          {FIELDS.map(([key, label, type]) => (
            <label key={key}>{t(label)}
              <input type={type ?? 'text'} value={form[key] as string} onChange={(e) => set(key, e.target.value)} />
            </label>
          ))}
          {customFields.map((name) => (
            <label key={name}>{name}
              <input value={form.custom[name] ?? ''} onChange={(e) => setForm({ ...form, custom: { ...form.custom, [name]: e.target.value } })} />
            </label>
          ))}
          <label>{t('Language for their messages')}
            <select value={form.language} onChange={(e) => set('language', e.target.value)}>
              <option value="">{t('The business default')}</option>
              {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
            </select>
          </label>
          <label>{t('Tags (separate with commas)')}<input value={tagText} onChange={(e) => setTagText(e.target.value)} /></label>
        </div>
        <label style={{ marginTop: '.7rem' }}>{t('Private notes (never put into messages)')}<textarea rows={3} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
        </label>
        <div className="row between" style={{ marginTop: '1rem' }}>
          <button className="primary" disabled={busy}>{t('Save')}</button>
          {contact && <button type="button" className="danger" disabled={busy} onClick={remove}>{t('Delete contact')}</button>}
        </div>
      </form>
      {contact && <Consent contact={contact} onChanged={onChanged} />}
    </Dialog>
  );
}

function Consent({ contact, onChanged }: { contact: Contact; onChanged: (c: Contact) => void }) {
  const details = useLoad<{ history: ConsentEvent[] }>(`/api/contacts/${contact.id}`);
  const [proof, setProof] = useState<{ source: string; wording: string; evidence: string } | null>(null);
  const { run, busy, error } = useAction();
  const change = (channel: 'sms' | 'email', status: string, extra = {}) => run(async () => {
    const next = await api<Contact>(`/api/contacts/${contact.id}/consent`, 'POST', { channel, status, ...extra });
    setProof(null);
    await details.reload();
    onChanged(next);
  });
  const optOutButton = (channel: 'sms' | 'email') => (
    <button disabled={busy} onClick={() => {
      if (confirm(channel === 'sms' ? t('Opt this person out of texts?') : t('Opt this person out of email?'))) {
        void change(channel, 'opted_out', { source: msg('asked in person or by phone') });
      }
    }}>{channel === 'sms' ? t('Opt out of texts') : t('Opt out of email')}</button>
  );

  return (
    <section style={{ marginTop: '1.2rem', borderTop: '1px solid var(--line)', paddingTop: '1rem' }}>
      <h2>{t('Consent')}</h2>
      <ErrorNote>{error}</ErrorNote>
      <div className="row">
        <ConsentBadge channel="Text" status={contact.smsStatus} />
        <ConsentBadge channel="Email" status={contact.emailStatus} />
      </div>
      <p className="muted">{t('Only the customer can opt in to texts: they use your sign-up page or text JOIN, then reply YES. For email they can confirm from your sign-up page, or you can record how they agreed, with proof. Changing a number or email resets its consent. Save any edits above before changing consent.')}</p>
      <div className="row">
        {contact.smsStatus !== 'opted_out' && optOutButton('sms')}
        {contact.emailStatus !== 'opted_out' && optOutButton('email')}
        {contact.email && contact.emailStatus !== 'opted_in' && !proof && (
          <button onClick={() => setProof({ source: '', wording: '', evidence: '' })}>{t('Record email opt-in')}</button>
        )}
      </div>
      {proof && (
        <form onSubmit={(e) => { e.preventDefault(); void change('email', 'opted_in', proof); }}>
          <label>{t('How did they agree?')}<input required value={proof.source} onChange={(e) => setProof({ ...proof, source: e.target.value })} /></label>
          <label>{t('Exact wording they agreed to')}<textarea required value={proof.wording} onChange={(e) => setProof({ ...proof, wording: e.target.value })} /></label>
          <label>{t('Where is your proof?')}<input required value={proof.evidence} onChange={(e) => setProof({ ...proof, evidence: e.target.value })} /></label>
          <p><button className="primary" disabled={busy}>{t('Save opt-in')}</button></p>
        </form>
      )}
      <ul className="list">
        {details.data?.history.map((e, i) => (
          <li key={i} className="muted">
            {when(e.at)}: {e.channel === 'sms' ? t('Text') : t('Email')} {t(STATUS_LABEL[e.status])} ({tm(e.source)})
            {e.wording && <><br />{t('Wording: {wording}', { wording: e.wording })}</>}
            {e.evidence && <><br />{t('Proof: {evidence}', { evidence: e.evidence })}</>}
          </li>
        ))}
      </ul>
    </section>
  );
}
