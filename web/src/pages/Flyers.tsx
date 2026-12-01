import { useState } from 'react';
import type { Flyer, FlyerTemplate, FontChoice, MediaItem, StyleKit } from '../../../src/shared/flyer.ts';
import type { Contact, Settings } from '../../../src/shared/types.ts';
import { api, useLoad } from '../api.ts';
import { Dialog, ErrorNote, PageHead, useAction } from '../ui.tsx';
import { type FlyerDraft, FlyerEditor } from './FlyerEditor.tsx';
import { ColorPicker, FontSelect } from './flyerParts.tsx';
import { msg, t } from '../i18n.ts';

export function Flyers({ action = '' }: { action?: string }) {
  const flyers = useLoad<Flyer[]>('/api/flyers');
  const settings = useLoad<Settings>('/api/settings');
  const contacts = useLoad<Contact[]>('/api/contacts');
  const fonts = useLoad<FontChoice[]>('/api/fonts');
  const [draft, setDraft] = useState<FlyerDraft | null>(null);
  const [panel, setPanel] = useState<'templates' | 'style' | 'files' | null>(action === 'new' ? 'templates' : null);
  const { run, error } = useAction();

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
      {flyers.data?.length === 0 && <div className="card muted">{t('No flyers yet. Choose “New flyer” to start from a design.')}</div>}
      <ul className="thumbs list">
        {flyers.data?.map((f) => (
          <li key={f.id}>
            <button onClick={() => setDraft(f)}>
              <img src={`/api/flyers/${f.id}/image.jpg?size=preview&v=${encodeURIComponent(f.updatedAt)}`} alt="" loading="lazy" />
              <span>{f.name}</span>
            </button>
            <span className="row between">
              <button className="link" onClick={() => setDraft({ id: null, name: `${f.name} copy`, doc: f.doc })}>{t('Copy')}</button>
              <button className="link" onClick={() => run(async () => {
                if (!confirm(t('Delete “{name}”?', { name: f.name }))) return;
                await api(`/api/flyers/${f.id}`, 'DELETE');
                await flyers.reload();
              })}>{t('Delete')}</button>
            </span>
          </li>
        ))}
      </ul>
      {panel === 'templates' && <Templates onClose={() => setPanel(null)} onPick={(d) => { setPanel(null); setDraft(d); }} />}
      {panel === 'style' && settings.data && fonts.data && (
        <Style initial={settings.data.styleKit} fonts={fonts.data} onClose={() => setPanel(null)} onSaved={() => { setPanel(null); void settings.reload(); }} />
      )}
      {panel === 'files' && <Files onClose={() => { setPanel(null); void fonts.reload(); }} />}
    </>
  );
}

function Templates({ onPick, onClose }: { onPick: (d: FlyerDraft) => void; onClose: () => void }) {
  const templates = useLoad<FlyerTemplate[]>('/api/flyer-templates');
  return (
    <Dialog title={t('Start from a design')} onClose={onClose}>
      <ErrorNote>{templates.error}</ErrorNote>
      <div className="thumbs">
        {templates.data?.map((design) => (
          <button key={design.key} onClick={() => onPick({ id: null, name: design.name, doc: design.doc })}>
            <img src={`/api/flyer-templates/${design.key}/image.jpg`} alt="" loading="lazy" />
            <span>{design.name}</span>
          </button>
        ))}
      </div>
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
        {([['primary', msg('Main color')], ['accent', msg('Second color')], ['ink', msg('Writing color')], ['paper', msg('Background color')]] as const).map(([key, label]) => (
          <ColorPicker key={key} label={t(label)} value={kit[key]} kit={kit} onChange={(c) => setKit({ ...kit, [key]: c })} />
        ))}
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
