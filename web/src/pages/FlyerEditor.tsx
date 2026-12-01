import { useEffect, useRef, useState } from 'react';
import {
  applyStyleKit, DECORATIONS, type Decoration, type Flyer, type FlyerDoc, type FlyerElement, type FlyerProblem,
  type FontChoice, MAX_ELEMENTS, SIZES, type SizeName, type StyleKit, type TextElement,
} from '../../../src/shared/flyer.ts';
import type { Contact } from '../../../src/shared/types.ts';
import { api, message } from '../api.ts';
import { ChipEditor, fieldLabel } from '../ChipEditor.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { mayLeave, useUnsaved } from '../unsaved.ts';
import { contactName } from './Contacts.tsx';
import { FlyerCanvas } from './FlyerCanvas.tsx';
import { ColorPicker, FontSelect, PhotoPicker, upload } from './flyerParts.tsx';
import { t, tm } from '../i18n.ts';

export interface FlyerDraft { id: number | null; name: string; doc: FlyerDoc }

const plain = (e: TextElement) =>
  e.parts.map((p) => (p.type === 'text' ? p.text : `‹${fieldLabel(p.type === 'field' ? p.field : p.needs)}›`)).join('').trim();

const describe = (e: FlyerElement) =>
  e.type === 'text' ? t('Words: {text}', { text: plain(e).slice(0, 30) || t('(empty)') }) : e.type === 'photo' ? t('Photo') : t('Color box');

const newId = () => `e${crypto.randomUUID().slice(0, 8)}`;

export function FlyerEditor({ initial, kit, customFields, contacts, fonts, reloadFonts, onBack }: {
  initial: FlyerDraft; kit: StyleKit; customFields: string[]; contacts: Contact[]; fonts: FontChoice[];
  reloadFonts: () => Promise<void>; onBack: () => void;
}) {
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [doc, setDoc] = useState(initial.doc);
  const [saved, setSaved] = useState(initial.id ? JSON.stringify([initial.name, initial.doc]) : '');
  const [selected, setSelected] = useState<string | null>(null);
  const [contactId, setContactId] = useState(0);
  const [preview, setPreview] = useState<{ image: string; problems: FlyerProblem[]; key: string } | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const past = useRef<FlyerDoc[]>([]);
  const lastEdit = useRef({ tag: '', at: 0 });
  /** Changing this refills the text box, which otherwise keeps its own contents. */
  const [revision, setRevision] = useState(0);
  const { run, busy, error } = useAction();
  const dirty = JSON.stringify([name, doc]) !== saved;
  useUnsaved(dirty);

  const previewKey = JSON.stringify([doc, contactId]);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api<{ image: string; problems: FlyerProblem[] }>('/api/flyer-preview', 'POST', { doc, contactId: contactId || null }).then(
        (p) => { if (current) { setPreview({ ...p, key: previewKey }); setPreviewError(''); } },
        (e) => { if (current) setPreviewError(message(e)); },
      );
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [previewKey]);

  /** Quick repeats of the same kind of change (typing, a slider) undo together. */
  const change = (tag: string, next: (d: FlyerDoc) => FlyerDoc) => {
    setDoc((d) => {
      const result = next(d);
      if (JSON.stringify(result) === JSON.stringify(d)) return d;
      const quick = lastEdit.current.tag === tag && Date.now() - lastEdit.current.at < 900;
      if (!quick && past.current.at(-1) !== d) past.current = [...past.current.slice(-60), d];
      lastEdit.current = { tag, at: Date.now() };
      return result;
    });
  };
  const undo = () => {
    const previous = past.current.pop();
    if (!previous) return;
    lastEdit.current = { tag: '', at: 0 };
    setDoc(previous);
    setRevision((r) => r + 1);
  };
  const replace = (element: FlyerElement, tag = `edit-${element.id}`) =>
    change(tag, (d) => ({ ...d, elements: d.elements.map((e) => (e.id === element.id ? element : e)) }));
  const background = (patch: Partial<FlyerDoc['background']>) =>
    change(`background-${Object.keys(patch).join()}`, (d) => ({ ...d, background: { ...d.background, ...patch } }));
  const add = (element: FlyerElement) => {
    change('add', (d) => ({ ...d, elements: [...d.elements, element] }));
    setSelected(element.id);
  };
  const reorder = (elementId: string, by: number) => change('order', (d) => {
    const elements = [...d.elements];
    const from = elements.findIndex((e) => e.id === elementId);
    const to = Math.min(elements.length - 1, Math.max(0, from + by));
    elements.splice(to, 0, ...elements.splice(from, 1));
    return { ...d, elements };
  });

  const element = doc.elements.find((e) => e.id === selected);
  const problems = preview?.problems ?? [];
  const stale = preview?.key !== previewKey;

  const save = () => run(async () => {
    const result = await api<Flyer>(id ? `/api/flyers/${id}` : '/api/flyers', id ? 'PUT' : 'POST', { name, doc });
    setId(result.id);
    setName(result.name);
    setDoc(result.doc);
    setSaved(JSON.stringify([result.name, result.doc]));
  });
  const downloadImage = (size: SizeName) => run(async () => {
    const response = await fetch(`/api/flyers/${id}/image.jpg?size=${size}${contactId ? `&contactId=${contactId}` : ''}`);
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? t('The picture could not be made.'));
    const url = URL.createObjectURL(await response.blob());
    Object.assign(document.createElement('a'), { href: url, download: `${name.replace(/[^\p{L}\p{N} _-]/gu, '') || 'flyer'}-${size}.jpg` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return (
    <>
      <div className="row between" style={{ marginBottom: '1rem' }}>
        <button onClick={() => { if (mayLeave()) onBack(); }}>{t('← All flyers')}</button>
        <span className="row">
          <button onClick={undo} disabled={!past.current.length}>{t('Undo')}</button>
          <button className="primary" disabled={busy || !dirty} onClick={save}>{dirty ? t('Save flyer') : t('Saved')}</button>
        </span>
      </div>
      <ErrorNote>{error || previewError}</ErrorNote>
      <div className="studio">
        <div>
          <FlyerCanvas
            doc={doc} image={preview?.image ?? ''} busy={stale} selected={selected} bad={new Set(problems.map((p) => p.elementId))}
            label={describe} onSelect={setSelected} onChange={(e) => replace(e, `move-${e.id}`)}
          />
          <label>{t('Preview as')}<select value={contactId} onChange={(e) => setContactId(Number(e.target.value))}>
              <option value={0}>{t('Someone with no details')}</option>
              {contacts.map((c) => <option key={c.id} value={c.id}>{contactName(c)}</option>)}
            </select>
          </label>
          <div role="status">
            {!stale && problems.length === 0 && <p><span className="badge good">{t('Ready for this person')}</span></p>}
            {problems.length > 0 && (
              <div className="notice bad">{t('Fix before sending:')}{' '}{problems.map((p, i) => (
                  <button key={i} type="button" className="link problem" onClick={() => setSelected(p.elementId)}>{tm(p.message)}</button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <label>{t('Flyer name (only you see this)')}<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <p className="row">
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => add({
                type: 'text', id: newId(), role: 'body', x: 140, y: 600, w: 800, h: 150, parts: [{ type: 'text', text: t('New words') }],
                font: kit.bodyFont, bold: false, size: 60, color: kit.ink, align: 'center', uppercase: false, panel: '',
              })}>{t('+ Words')}</button>
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => {
                const elementId = newId();
                add({ type: 'photo', id: elementId, x: 290, y: 425, w: 500, h: 500, mediaId: null, radius: 30 });
                setPicking(elementId);
              }}>{t('+ Photo')}</button>
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => add({
                type: 'shape', id: newId(), x: 140, y: 500, w: 800, h: 350, color: kit.paper, radius: 40, opacity: 0.9,
              })}>{t('+ Color box')}</button>
              <button onClick={() => { change('style', (d) => applyStyleKit(d, kit)); setRevision((r) => r + 1); }}>{t('Apply my style')}</button>
            </p>
            <label>{t('Choose an item')}<select value={selected ?? ''} onChange={(e) => setSelected(e.target.value || null)}>
                <option value="">{t('Background')}</option>
                {[...doc.elements].reverse().map((e) => <option key={e.id} value={e.id}>{describe(e)}</option>)}
              </select>
            </label>
          </div>

          {element ? (
            <div className="card">
              <h2>{element.type === 'text' ? t('Words') : element.type === 'photo' ? t('Photo') : t('Color box')}</h2>
              {element.type === 'text' && (
                <>
                  <ChipEditor
                    key={`${element.id}-${revision}`} initial={element.parts} customFields={customFields}
                    onChange={(parts) => change(`words-${element.id}`, (d) => ({ ...d, elements: d.elements.map((e) => (e.id === element.id && e.type === 'text' ? { ...e, parts } : e)) }))}
                  />
                  <div className="grid">
                    <FontSelect label={t('Font')} value={element.font} fonts={fonts} onChange={(font) => replace({ ...element, font })} />
                    <label>{t('Largest size: {size}', { size: element.size })}
                      <input type="range" min={24} max={260} step={2} value={element.size} onChange={(e) => replace({ ...element, size: Number(e.target.value) }, `size-${element.id}`)} />
                    </label>
                    <label>{t('Alignment')}<select value={element.align} onChange={(e) => replace({ ...element, align: e.target.value as TextElement['align'] })}>
                        <option value="left">{t('Left')}</option><option value="center">{t('Center')}</option><option value="right">{t('Right')}</option>
                      </select>
                    </label>
                  </div>
                  <p className="row">
                    <label className="check"><input type="checkbox" checked={element.bold} disabled={!fonts.find((f) => f.id === element.font)?.hasBold} onChange={(e) => replace({ ...element, bold: e.target.checked })} />{' '}{t('Bold')}</label>
                    <label className="check"><input type="checkbox" checked={element.uppercase} onChange={(e) => replace({ ...element, uppercase: e.target.checked })} />{' '}{t('ALL CAPS')}</label>
                  </p>
                  <p className="muted">{t('Long words shrink a little to fit. If they still do not fit, that person is skipped until you fix it.')}</p>
                  <ColorPicker label={t('Text color')} value={element.color} kit={kit} onChange={(color) => replace({ ...element, color }, `color-${element.id}`)} />
                  <ColorPicker label={t('Panel behind')} allowNone value={element.panel} kit={kit} onChange={(panel) => replace({ ...element, panel }, `panel-${element.id}`)} />
                </>
              )}
              {element.type === 'photo' && <p><button onClick={() => setPicking(element.id)}>{element.mediaId ? t('Change photo') : t('Choose photo')}</button></p>}
              {element.type === 'shape' && (
                <>
                  <ColorPicker label={t('Color')} value={element.color} kit={kit} onChange={(color) => replace({ ...element, color }, `color-${element.id}`)} />
                  <label>{t('Strength')}<input type="range" min={0.1} max={1} step={0.05} value={element.opacity} onChange={(e) => replace({ ...element, opacity: Number(e.target.value) }, `opacity-${element.id}`)} /></label>
                </>
              )}
              {element.type !== 'text' && (
                <label>{t('Rounded corners')}<input type="range" min={0} max={500} step={10} value={element.radius} onChange={(e) => replace({ ...element, radius: Number(e.target.value) }, `radius-${element.id}`)} /></label>
              )}
              <div className="grid" style={{ marginTop: '.6rem' }}>
                <label>{t('Width')}<input type="range" min={60} max={1080} step={10} value={element.w} onChange={(e) => {
                  // Grow and shrink around the middle.
                  const w = Number(e.target.value);
                  replace({ ...element, w, x: element.x + (element.w - w) / 2 }, `width-${element.id}`);
                }} /></label>
                <label>{t('Height')}<input type="range" min={40} max={1350} step={10} value={element.h} onChange={(e) => replace({ ...element, h: Number(e.target.value) }, `height-${element.id}`)} /></label>
              </div>
              <p className="row">
                <button onClick={() => replace({ ...element, x: Math.round((1080 - element.w) / 2) })}>{t('Center across')}</button>
                <button onClick={() => reorder(element.id, 1)}>{t('Bring forward')}</button>
                <button onClick={() => reorder(element.id, -1)}>{t('Send back')}</button>
                <button className="danger" onClick={() => { change('remove', (d) => ({ ...d, elements: d.elements.filter((e) => e.id !== element.id) })); setSelected(null); }}>{t('Remove')}</button>
              </p>
            </div>
          ) : (
            <div className="card">
              <h2>{t('Background')}</h2>
              <ColorPicker label={t('Color')} value={doc.background.color} kit={kit} onChange={(color) => background({ color })} />
              <ColorPicker label={t('Fade to')} allowNone value={doc.background.color2} kit={kit} onChange={(color2) => background({ color2 })} />
              <p className="row">
                <button onClick={() => setPicking('background')}>{doc.background.mediaId ? t('Change background photo') : t('Add background photo')}</button>
                {doc.background.mediaId && <button onClick={() => background({ mediaId: null })}>{t('Remove photo')}</button>}
              </p>
              {doc.background.mediaId && (
                <label>{t('Soften the photo')}<input type="range" min={0} max={0.9} step={0.05} value={doc.background.wash} onChange={(e) => background({ wash: Number(e.target.value) })} /></label>
              )}
              <div className="grid">
                <label>{t('Decoration')}<select value={doc.background.decoration} onChange={(e) => background({ decoration: e.target.value as Decoration })}>
                    {Object.entries(DECORATIONS).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
                  </select>
                </label>
              </div>
              <p className="row">
                <button disabled={doc.background.decoration === 'none'} onClick={() => background({ seed: Math.floor(Math.random() * 1e6) })}>{t('Shuffle decoration')}</button>
                <button disabled={doc.background.decoration === 'none'} onClick={() => background({ decorationColors: [kit.primary, kit.accent] })}>{t('Use my colors')}</button>
              </p>
            </div>
          )}

          <div className="card">
            <h2>{t('Get the picture')}</h2>
            <p className="muted">{dirty || !id ? t('Save the flyer first.') : t('Made for the person chosen under “Preview as”.')}</p>
            <p className="row">
              {(['share', 'large', 'mms'] as const).map((size) => (
                <button key={size} disabled={busy || dirty || !id || stale || problems.length > 0} onClick={() => downloadImage(size)}>{t(SIZES[size].label)}</button>
              ))}
            </p>
          </div>

          <details className="card">
            <summary>{t('Add your own font')}</summary>
            <p className="muted">{t('TTF, OTF, WOFF or WOFF2. Only upload fonts you have the right to use.')}</p>
            <input type="file" aria-label={t('Font file')} accept=".ttf,.otf,.woff,.woff2" disabled={busy} onChange={(e) => {
              const input = e.target;
              const file = input.files?.[0];
              if (file) void run(async () => { await upload('font', file); await reloadFonts(); input.value = ''; });
            }} />
          </details>
        </div>
      </div>
      {picking && (
        <PhotoPicker
          onClose={() => setPicking(null)}
          onPick={(mediaId) => {
            if (picking === 'background') background({ mediaId });
            else change('photo', (d) => ({ ...d, elements: d.elements.map((e) => (e.id === picking && e.type === 'photo' ? { ...e, mediaId } : e)) }));
            setPicking(null);
          }}
        />
      )}
    </>
  );
}
