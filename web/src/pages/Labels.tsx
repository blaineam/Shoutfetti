import { useEffect, useMemo, useState } from 'react';
import { CATEGORIES, type TemplateCategory } from '../../../src/shared/flyer.ts';
import {
  type AddressFields, defaultJob, type LabelJob, type LabelPreview, MESSAGES, type MessageKey, PAPER, type PaperName, type Sheet,
} from '../../../src/shared/labels.ts';
import type { Contact } from '../../../src/shared/types.ts';
import { api, message, useLoad } from '../api.ts';
import { ErrorNote, PageHead, Tabs, useAction } from '../ui.tsx';
import { contactName } from './Contacts.tsx';
import { t, tm } from '../i18n.ts';

interface Info {
  sheets: Sheet[];
  themes: Array<{ key: string; name: string; category: TemplateCategory }>;
  defaults: {
    sheet: string; paper: PaperName; theme: string; message: MessageKey | ''; showFrom: boolean; from: AddressFields; custom?: LabelJob['custom'];
  };
}

const hasAddress = (c: Contact) => Boolean(c.street && (c.city || c.postalCode) && (c.firstName || c.lastName));

const CUSTOM_START = { across: 3, down: 10, width: 2.625, height: 1, top: 0.5, left: 0.1875, hPitch: 2.75, vPitch: 1 };

function AddressForm({ value, onChange, legend, nameLabel }: { value: AddressFields; onChange: (a: AddressFields) => void; legend: string; nameLabel: string }) {
  const set = (key: keyof AddressFields) => (e: { target: { value: string } }) => onChange({ ...value, [key]: e.target.value });
  return (
    <fieldset>
      <legend>{legend}</legend>
      <label>{nameLabel}<input value={value.name} maxLength={80} autoComplete="name" onChange={set('name')} /></label>
      <label>{t('Street')}<input value={value.street} maxLength={80} autoComplete="address-line1" onChange={set('street')} /></label>
      <label>{t('Apartment, suite or other (optional)')}<input value={value.street2} maxLength={80} autoComplete="address-line2" onChange={set('street2')} /></label>
      <div className="grid">
        <label>{t('City')}<input value={value.city} maxLength={60} autoComplete="address-level2" onChange={set('city')} /></label>
        <label>{t('State or region')}<input value={value.region} maxLength={40} autoComplete="address-level1" onChange={set('region')} /></label>
        <label>{t('Postal code')}<input value={value.postalCode} maxLength={20} autoComplete="postal-code" onChange={set('postalCode')} /></label>
      </div>
      <label>{t('Country (leave empty for your own country)')}<input value={value.country} maxLength={60} autoComplete="country-name" onChange={set('country')} /></label>
    </fieldset>
  );
}

export function Labels() {
  const info = useLoad<Info>('/api/labels');
  const contacts = useLoad<Contact[]>('/api/contacts');
  const [job, setJob] = useState<LabelJob | null>(null);
  const [category, setCategory] = useState<TemplateCategory | ''>('');
  const [search, setSearch] = useState('');
  const [who, setWho] = useState('');
  const [preview, setPreview] = useState<LabelPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const { run, busy, error } = useAction();

  useEffect(() => {
    if (info.data && !job) {
      const d = info.data.defaults;
      setJob({ ...defaultJob(), sheet: d.sheet, paper: d.paper, theme: d.theme, message: d.message, showFrom: d.showFrom, from: d.from, ...(d.custom ? { custom: d.custom } : {}) });
    }
  }, [info.data, job]);

  const sheet = useMemo(() => {
    if (!job || !info.data) return null;
    return info.data.sheets.find((s) => s.key === job.sheet) ?? (job.custom ? { key: 'custom', names: '', note: '', ...job.custom } : null);
  }, [job, info.data]);

  const key = job ? JSON.stringify(job) : '';
  useEffect(() => {
    if (!job) return;
    let current = true;
    const timer = setTimeout(() => {
      api<LabelPreview>('/api/labels/preview', 'POST', job).then(
        (p) => { if (current) { setPreview(p); setPreviewError(''); } },
        (e) => { if (current) { setPreview(null); setPreviewError(message(e)); } },
      );
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [key]);

  if (!job || !info.data || !sheet) return <><PageHead title={t('Labels')} /><ErrorNote>{info.error || contacts.error}</ErrorNote></>;
  const change = (patch: Partial<LabelJob>) => setJob({ ...job, ...patch });
  const themes = info.data.themes.filter((th) => (!category || th.category === category) && th.name.toLowerCase().includes(search.trim().toLowerCase()));
  const people = (contacts.data ?? []).filter((c) => contactName(c).toLowerCase().includes(who.trim().toLowerCase()));
  const chosen = new Set(job.contactIds);
  const perSheet = sheet.across * sheet.down;
  const shipping = job.kind === 'shipping';

  const toggle = (id: number) => change({ contactIds: chosen.has(id) ? job.contactIds.filter((x) => x !== id) : [...job.contactIds, id] });

  const makePdf = () => run(async () => {
    const response = await fetch('/api/labels/pdf', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(job) });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? t('The labels could not be made.'));
    const url = URL.createObjectURL(await response.blob());
    Object.assign(document.createElement('a'), { href: url, download: shipping ? 'shipping-labels.pdf' : 'return-address-labels.pdf' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    // Keep the sheet, design and return address for next time.
    await api('/api/labels/settings', 'PUT', { sheet: job.sheet, paper: job.paper, theme: job.theme, message: job.message, showFrom: job.showFrom, from: job.from, ...(job.custom ? { custom: job.custom } : {}) });
  });

  return (
    <>
      <PageHead title={t('Labels')} subtitle={t('Pretty return address and shipping labels for sheets of sticky labels, ready to print.')} />
      <ErrorNote>{info.error || contacts.error || error}</ErrorNote>
      <Tabs
        label={t('Kind of label')} value={job.kind} onChange={(kind) => change({ kind, copies: kind === 'return' ? 0 : 1, startAt: 1 })}
        options={[['return', t('Return address')], ['shipping', t('Shipping')]]}
      />
      <div className="studio" style={{ marginTop: '1rem' }}>
        <div>
          <div className="card" aria-live="polite">
            <h2>{t('Preview')}</h2>
            <ErrorNote>{previewError}</ErrorNote>
            {preview?.sheets.map((image, i) => (
              <img key={i} src={image} alt={t('Sheet {number} of {count}', { number: i + 1, count: preview.sheetCount })} style={{ width: '100%', border: '1px solid var(--line)', borderRadius: 6, marginBottom: '.5rem' }} />
            ))}
            {preview && (
              <p className="muted">{t('{labels} labels on {sheets} sheets.', { labels: preview.labels, sheets: preview.sheetCount })}{preview.sheetCount > preview.sheets.length ? ` ${t('Only the first {count} sheets are shown.', { count: preview.sheets.length })}` : ''}</p>
            )}
            {preview?.notes.map((n, i) => <p key={i} className="muted">{tm(n)}</p>)}
            {preview && preview.skipped.length > 0 && (
              <div className="notice bad">
                {t('Left out:')}
                <ul>{preview.skipped.map((s, i) => <li key={i}>{s.label}: {tm(s.message)}</li>)}</ul>
              </div>
            )}
            <p><button className="primary" disabled={busy || !preview} onClick={makePdf}>{t('Download the PDF')}</button></p>
            <p className="muted">{t('Print at “Actual size” or 100%, never “Fit to page”. Try one sheet of plain paper first and hold it up to the light against a label sheet.')}</p>
          </div>
        </div>

        <div>
          <div className="card">
            <h2>{t('1. Label sheet')}</h2>
            <label>{t('Which labels do you have?')}<select value={job.sheet} onChange={(e) => {
                const value = e.target.value;
                change({ sheet: value, startAt: 1, ...(value === 'custom' ? { custom: job.custom ?? CUSTOM_START } : {}) });
              }}>
                {info.data.sheets.map((s) => <option key={s.key} value={s.key}>{s.key} ({s.width} × {s.height} in, {s.across * s.down} {t('per sheet')})</option>)}
                <option value="custom">{t('Another kind (I will enter the measurements)')}</option>
              </select>
            </label>
            {job.sheet !== 'custom' && <p className="muted">{t('Also printed on the box as {names}.', { names: sheet.names })} {tm(sheet.note)}</p>}
            {job.sheet === 'custom' && job.custom && (
              <>
                <label>{t('Paper')}<select value={job.paper} onChange={(e) => change({ paper: e.target.value as PaperName })}>
                    {Object.entries(PAPER).map(([k, p]) => <option key={k} value={k}>{t(p.label)}</option>)}
                  </select>
                </label>
                <p className="muted">{t('Measure in inches. “Space across” is from the left edge of one label to the left edge of the next.')}</p>
                <div className="grid">
                  {([
                    ['across', t('Labels across')], ['down', t('Labels down')], ['width', t('Label width')], ['height', t('Label height')],
                    ['left', t('Side margin')], ['top', t('Top margin')], ['hPitch', t('Space across')], ['vPitch', t('Space down')],
                  ] as const).map(([field, label]) => (
                    <label key={field}>{label}<input type="number" step="any" min={0} value={job.custom![field]} onChange={(e) => change({ custom: { ...job.custom!, [field]: Number(e.target.value) } })} /></label>
                  ))}
                </div>
              </>
            )}
            <fieldset>
              <legend>{t('Where to start on the sheet')}</legend>
              <p className="muted">{t('Using a sheet that already has some labels gone? Tap the first one that is still there.')}</p>
              <div className="label-grid" style={{ gridTemplateColumns: `repeat(${sheet.across}, 1fr)`, aspectRatio: `${sheet.across * sheet.width} / ${sheet.down * sheet.height}` }}>
                {Array.from({ length: perSheet }, (_, i) => (
                  <button key={i} type="button" aria-pressed={job.startAt === i + 1} className={i + 1 < job.startAt ? 'used' : ''} aria-label={t('Label {number}', { number: i + 1 })} onClick={() => change({ startAt: i + 1 })} />
                ))}
              </div>
            </fieldset>
          </div>

          <div className="card">
            <h2>{t('2. Design')}</h2>
            <div className="grid">
              <label>{t('Kind of design')}<select value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory | '')}>
                  <option value="">{t('All designs')}</option>
                  {(Object.keys(CATEGORIES) as TemplateCategory[]).map((c) => <option key={c} value={c}>{t(CATEGORIES[c])}</option>)}
                </select>
              </label>
              <label>{t('Search')}<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
            </div>
            <div className="thumbs" style={{ ['--shape' as string]: `${sheet.width} / ${sheet.height}`, maxHeight: '22rem', overflow: 'auto' }}>
              {themes.map((th) => (
                <button key={th.key} type="button" aria-pressed={job.theme === th.key} style={job.theme === th.key ? { outline: '3px solid var(--handle)' } : undefined} onClick={() => change({ theme: th.key })}>
                  <img src={`/api/labels/themes/${th.key}/sample.jpg?sheet=${job.sheet === 'custom' ? '5160' : job.sheet}`} alt="" loading="lazy" style={{ objectFit: 'contain' }} />
                  <span>{t(th.name)}</span>
                </button>
              ))}
            </div>
            {shipping && (
              <label>{t('A little message on each label')}<select value={job.message} onChange={(e) => change({ message: e.target.value as MessageKey | '' })}>
                  <option value="">{t('None')}</option>
                  {(Object.keys(MESSAGES) as MessageKey[]).map((m) => <option key={m} value={m}>{t(MESSAGES[m])}</option>)}
                </select>
              </label>
            )}
          </div>

          <div className="card">
            <h2>{shipping ? t('3. Who it is going to') : t('3. Your return address')}</h2>
            {shipping && (
              <>
                <div className="row">
                  <input type="search" aria-label={t('Search contacts')} placeholder={t('Search contacts')} value={who} onChange={(e) => setWho(e.target.value)} />
                  <button type="button" onClick={() => change({ contactIds: (contacts.data ?? []).filter(hasAddress).map((c) => c.id).slice(0, 600) })}>{t('Choose everyone with an address')}</button>
                  <button type="button" disabled={chosen.size === 0} onClick={() => change({ contactIds: [] })}>{t('Choose nobody')}</button>
                </div>
                <ul className="list" style={{ maxHeight: '16rem', overflow: 'auto' }}>
                  {people.map((c) => (
                    <li key={c.id}>
                      <label className="check"><input type="checkbox" checked={chosen.has(c.id)} disabled={!hasAddress(c)} onChange={() => toggle(c.id)} />{' '}{contactName(c)}
                        {!hasAddress(c) && <span className="muted"> — {t('no full address yet')}</span>}
                      </label>
                    </li>
                  ))}
                </ul>
                <p className="muted">{t('{count} chosen.', { count: chosen.size })}</p>
                {job.contactIds.length === 0 && <AddressForm legend={t('Or type one address')} nameLabel={t('Name')} value={job.to} onChange={(to) => change({ to })} />}
                <label>{t('Copies of each')}<input type="number" min={1} max={100} value={job.copies} onChange={(e) => change({ copies: Number(e.target.value) })} /></label>
                <label className="check"><input type="checkbox" checked={job.showFrom} onChange={(e) => change({ showFrom: e.target.checked })} />{' '}{t('Print my return address small on each label, if there is room')}</label>
              </>
            )}
            <AddressForm legend={shipping ? t('Your return address') : t('Return address')} nameLabel={t('Your name or business')} value={job.from} onChange={(from) => change({ from })} />
            {!shipping && (
              <label>{t('How many labels? (0 fills the sheet)')}<input type="number" min={0} max={100} value={job.copies} onChange={(e) => change({ copies: Number(e.target.value) })} /></label>
            )}
            <label className="check"><input type="checkbox" checked={job.outlines} onChange={(e) => change({ outlines: e.target.checked })} />{' '}{t('Draw an outline around each label (for a test print on plain paper)')}</label>
            <p className="muted">{t('Addresses are drawn for printing and then forgotten. Only your return address and your choices are kept.')}</p>
          </div>
        </div>
      </div>
    </>
  );
}

