import { useState } from 'react';
import {
  CATEGORIES, type Flyer, type FlyerTemplate, FORMATS, type FontChoice, type FormatGroup, type FormatKey, GROUPS, type MediaItem, resizeDoc,
  type StyleKit, type TemplateCategory,
} from '../../../src/shared/flyer.ts';
import type { Contact, Settings } from '../../../src/shared/types.ts';
import { api, useLoad } from '../api.ts';
import { Palette } from 'lucide-react';
import { Dialog, EmptyState, ErrorNote, PageHead, useAction } from '../ui.tsx';
import { type FlyerDraft, FlyerEditor } from './FlyerEditor.tsx';
import { ColorPicker, FontSelect, Looks } from './flyerParts.tsx';
import { msg, t } from '../i18n.ts';

export function Flyers({ action = '' }: { action?: string }) {
  const flyers = useLoad<Flyer[]>('/api/flyers');
  const settings = useLoad<Settings>('/api/settings');
  const contacts = useLoad<Contact[]>('/api/contacts');
  const fonts = useLoad<FontChoice[]>('/api/fonts');
  const [draft, setDraft] = useState<FlyerDraft | null>(null);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<FormatGroup | ''>('');
  const [setFor, setSetFor] = useState<Flyer | null>(null);
  const [panel, setPanel] = useState<'templates' | 'style' | 'files' | null>(action === 'new' ? 'templates' : null);
  const { run, error } = useAction();
  const shown = (flyers.data ?? []).filter((f) =>
    f.name.toLowerCase().includes(search.trim().toLowerCase()) && (!group || FORMATS[f.doc.format ?? 'portrait'].group === group));

  if (draft && settings.data && contacts.data && fonts.data) {
    return (
      <FlyerEditor
        initial={draft} kit={settings.data.styleKit} customFields={settings.data.customFields} contacts={contacts.data}
        fonts={fonts.data} reloadFonts={fonts.reload} onBack={() => { setDraft(null); void flyers.reload(); }}
      />
    );
  }
  return (
    <>
      <PageHead title={t('Flyers')} subtitle={t('Pictures for your messages and posts.')}>
        <button onClick={() => setPanel('style')}>{t('My style')}</button>
        <button onClick={() => setPanel('files')}>{t('My photos and fonts')}</button>
        <button className="primary" onClick={() => setPanel('templates')}>{t('New flyer')}</button>
      </PageHead>
      <ErrorNote>{flyers.error || settings.error || contacts.error || fonts.error || error}</ErrorNote>
      {flyers.data?.length === 0 && <div className="card"><EmptyState icon={Palette} title={t('No flyers yet')}>{t('Choose “New flyer” to start from a design.')}</EmptyState></div>}
      {(flyers.data?.length ?? 0) > 0 && (
        <div className="row" style={{ marginTop: '.8rem' }}>
          <input type="search" aria-label={t('Search flyers')} placeholder={t('Search flyers')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label={t('Show sizes')} value={group} onChange={(e) => setGroup(e.target.value as FormatGroup | '')}>
            <option value="">{t('All sizes')}</option>
            {(Object.keys(GROUPS) as FormatGroup[]).map((g) => <option key={g} value={g}>{t(GROUPS[g])}</option>)}
          </select>
        </div>
      )}
      <ul className="thumbs list">
        {shown.map((f) => {
          const format = FORMATS[f.doc.format ?? 'portrait'];
          const clear = Boolean(f.doc.background.transparent);
          return (
            <li key={f.id}>
              <button onClick={() => setDraft(f)} aria-label={f.name}>
                <img
                  className={clear ? 'clear' : ''} style={{ ['--shape' as string]: `${format.width} / ${format.height}`, objectFit: 'contain' }}
                  src={`/api/flyers/${f.id}/image.${clear ? 'png' : 'jpg'}?size=preview&v=${encodeURIComponent(f.updatedAt)}`} alt="" loading="lazy"
                />
                <span>{f.name}</span>
                <span className="muted small">{t(format.label)}</span>
              </button>
              <span className="row between">
                <button className="link" onClick={() => run(async () => {
                  await api('/api/flyers', 'POST', { name: t('{name} copy', { name: f.name }), doc: f.doc });
                  await flyers.reload();
                })}>{t('Duplicate')}</button>
                <button className="link" onClick={() => setSetFor(f)}>{t('Other sizes')}</button>
                <button className="link" onClick={() => run(async () => {
                  const next = prompt(t('New name'), f.name)?.trim();
                  if (!next || next === f.name) return;
                  await api(`/api/flyers/${f.id}`, 'PUT', { name: next, doc: f.doc });
                  await flyers.reload();
                })}>{t('Rename')}</button>
                <button className="link" onClick={() => run(async () => {
                  if (!confirm(t('Delete “{name}”?', { name: f.name }))) return;
                  await api(`/api/flyers/${f.id}`, 'DELETE');
                  await flyers.reload();
                })}>{t('Delete')}</button>
              </span>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && (flyers.data?.length ?? 0) > 0 && <p className="muted">{t('No flyers match.')}</p>}
      {setFor && <MakeSet flyer={setFor} onClose={() => setSetFor(null)} onDone={() => { setSetFor(null); void flyers.reload(); }} />}
      {panel === 'templates' && <Templates onClose={() => setPanel(null)} onPick={(d) => { setPanel(null); setDraft(d); }} />}
      {panel === 'style' && settings.data && fonts.data && (
        <Style initial={settings.data.styleKit} fonts={fonts.data} onClose={() => setPanel(null)} onSaved={() => { setPanel(null); void settings.reload(); }} />
      )}
      {panel === 'files' && <Files onClose={() => { setPanel(null); void fonts.reload(); }} />}
    </>
  );
}

function Templates({ onPick, onClose }: { onPick: (d: FlyerDraft) => void; onClose: () => void }) {
  const [format, setFormat] = useState<FormatKey>('portrait');
  const [frame, setFrame] = useState(false);
  const [category, setCategory] = useState<TemplateCategory | ''>('');
  const [search, setSearch] = useState('');
  const isProfile = FORMATS[format].group === 'profile';
  const query = `format=${encodeURIComponent(format)}${isProfile && frame ? '&frame=1' : ''}`;
  const templates = useLoad<FlyerTemplate[]>(`/api/flyer-templates?${query}`);
  const shown = templates.data?.filter((d) => (!category || d.category === category) && d.name.toLowerCase().includes(search.trim().toLowerCase()));
  const clear = isProfile && frame;
  return (
    <Dialog title={t('Start from a design')} onClose={onClose}>
      <ErrorNote>{templates.error}</ErrorNote>
      <div className="grid">
        <label>{t('Size')}<select value={format} onChange={(e) => setFormat(e.target.value as FormatKey)}>
            {(Object.keys(GROUPS) as FormatGroup[]).map((g) => (
              <optgroup key={g} label={t(GROUPS[g])}>
                {(Object.keys(FORMATS) as FormatKey[]).filter((k) => FORMATS[k].group === g).map((k) => <option key={k} value={k}>{t(FORMATS[k].label)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label>{t('Kind of design')}<select value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory | '')}>
            <option value="">{t('All designs')}</option>
            {(Object.keys(CATEGORIES) as TemplateCategory[]).map((c) => <option key={c} value={c}>{t(CATEGORIES[c])}</option>)}
          </select>
        </label>
        <label>{t('Search')}<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      </div>
      <p className="muted">{t(FORMATS[format].note)}</p>
      {isProfile && (
        <label className="check"><input type="checkbox" checked={frame} onChange={(e) => setFrame(e.target.checked)} />{' '}{t('Frame only, with a see-through middle (to lay over a photo)')}</label>
      )}
      <div className="thumbs" style={{ ['--shape' as string]: `${FORMATS[format].width} / ${FORMATS[format].height}` }}>
        {shown?.map((design) => (
          <button key={design.key} onClick={() => onPick({ id: null, name: design.name, doc: design.doc })}>
            <img className={clear ? 'clear' : ''} style={{ objectFit: 'contain' }} src={`/api/flyer-templates/${encodeURIComponent(design.key)}/image.jpg?${query}`} alt="" loading="lazy" />
            <span>{design.name}</span>
          </button>
        ))}
      </div>
      {shown?.length === 0 && <p className="muted">{t('No designs match.')}</p>}
    </Dialog>
  );
}

/** Copies one flyer into other sizes, so a whole set of covers and posts can match. */
function MakeSet({ flyer, onDone, onClose }: { flyer: Flyer; onDone: () => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<Set<FormatKey>>(new Set());
  const { run, busy, error } = useAction();
  const own = flyer.doc.format ?? 'portrait';
  const toggle = (key: FormatKey) => setChosen((c) => { const next = new Set(c); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  return (
    <Dialog title={t('Make this in other sizes')} onClose={onClose}>
      <p className="muted">{t('Each size becomes its own flyer, with your design carried over and centered. Open each one to tidy it. Your original stays as it is.')}</p>
      <ErrorNote>{error}</ErrorNote>
      {(Object.keys(GROUPS) as FormatGroup[]).map((g) => (
        (Object.keys(FORMATS) as FormatKey[]).some((k) => FORMATS[k].group === g && k !== own) && <fieldset key={g}>
          <legend>{t(GROUPS[g])}</legend>
          {(Object.keys(FORMATS) as FormatKey[]).filter((k) => FORMATS[k].group === g && k !== own).map((k) => (
            <label key={k} className="check"><input type="checkbox" checked={chosen.has(k)} onChange={() => toggle(k)} />{' '}{t(FORMATS[k].label)} ({FORMATS[k].width} × {FORMATS[k].height})</label>
          ))}
        </fieldset>
      ))}
      <p><button className="primary" disabled={busy || chosen.size === 0} onClick={() => run(async () => {
        for (const key of chosen) {
          await api('/api/flyers', 'POST', { name: `${flyer.name} – ${t(FORMATS[key].label)}`, doc: resizeDoc(flyer.doc, key) });
        }
        onDone();
      })}>{t('Make {count} flyers', { count: chosen.size })}</button></p>
    </Dialog>
  );
}

function Style({ initial, fonts, onSaved, onClose }: { initial: StyleKit; fonts: FontChoice[]; onSaved: () => void; onClose: () => void }) {
  const [kit, setKit] = useState(initial);
  const { run, busy, error } = useAction();
  return (
    <Dialog title={t('My style')} onClose={onClose}>
      <p className="muted">{t('Your signature is added to new flyers. In a flyer, “Apply my style” uses these colors and fonts.')}</p>
      <ErrorNote>{error}</ErrorNote>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/style-kit', 'PUT', kit); onSaved(); }); }}>
        <Looks current={kit} onPick={(p) => setKit({ ...kit, paper: p.paper, primary: p.primary, accent: p.accent, ink: p.ink })} />
        <details>
          <summary>{t('Fine-tune each color')}</summary>
        {([['primary', msg('Main color')], ['accent', msg('Second color')], ['ink', msg('Writing color')], ['paper', msg('Background color')]] as const).map(([key, label]) => (
          <ColorPicker key={key} label={t(label)} value={kit[key]} kit={kit} onChange={(c) => setKit({ ...kit, [key]: c })} />
        ))}
        </details>
        <div className="grid">
          <FontSelect label={t('Heading font')} value={kit.headingFont} fonts={fonts} onChange={(headingFont) => setKit({ ...kit, headingFont })} />
          <FontSelect label={t('Everyday font')} value={kit.bodyFont} fonts={fonts} onChange={(bodyFont) => setKit({ ...kit, bodyFont })} />
        </div>
        <label style={{ marginTop: '.7rem' }}>{t('Signature (for example your name and number)')}<input value={kit.signature} maxLength={120} onChange={(e) => setKit({ ...kit, signature: e.target.value })} />
        </label>
        <p><button className="primary" disabled={busy}>{t('Save my style')}</button></p>
      </form>
    </Dialog>
  );
}

function Files({ onClose }: { onClose: () => void }) {
  const media = useLoad<MediaItem[]>('/api/media');
  const { run, busy, error } = useAction();
  return (
    <Dialog title={t('My photos and fonts')} onClose={onClose}>
      <ErrorNote>{media.error || error}</ErrorNote>
      {media.data?.length === 0 && <p className="muted">{t('Nothing uploaded yet. Add photos and fonts while editing a flyer.')}</p>}
      <ul className="list">
        {media.data?.map((m) => (
          <li key={m.id} className="row between">
            <span className="row">
              {m.kind === 'photo' && <img className="mini" src={`/api/media/${m.id}/thumbnail.jpg`} alt="" />}
              <span>{m.name} <span className="muted">{m.kind === 'font' ? t('font, {size} KB', { size: Math.ceil(m.bytes / 1000) }) : t('photo, {size} KB', { size: Math.ceil(m.bytes / 1000) })}</span></span>
            </span>
            <button className="danger" disabled={busy} onClick={() => run(async () => {
              if (!confirm(t('Delete {name}?', { name: m.name }))) return;
              await api(`/api/media/${m.id}`, 'DELETE');
              await media.reload();
            })}>{t('Delete')}</button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
