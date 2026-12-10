import { useEffect, useRef, useState } from 'react';
import {
  applyStyleKit, DECORATIONS, type Decoration, type Flyer, type FlyerDoc, type FlyerElement, type FlyerProblem,
  FORMATS, type FontChoice, type FormatGroup, type FormatKey, GROUPS, MAX_ELEMENTS, pageOf, resizeDoc, SIZES, type SizeName, type StyleKit,
  type TextElement,
} from '../../../src/shared/flyer.ts';
import type { Contact } from '../../../src/shared/types.ts';
import { api, message } from '../api.ts';
import { ChipEditor, fieldLabel } from '../ChipEditor.tsx';
import { ErrorNote, useAction } from '../ui.tsx';
import { mayLeave, useUnsaved } from '../unsaved.ts';
import { contactName } from './Contacts.tsx';
import { FlyerCanvas } from './FlyerCanvas.tsx';
import { ColorPicker, FontSelect, Looks, PhotoPicker, upload } from './flyerParts.tsx';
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
  const [preview, setPreview] = useState<{ image: string; problems: FlyerProblem[]; key: string; doc: FlyerDoc } | null>(null);
  const [guides, setGuides] = useState(true);
  const page = pageOf(doc);
  const clear = Boolean(doc.background.transparent);
  const [previewError, setPreviewError] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const past = useRef<FlyerDoc[]>([]);
  const lastEdit = useRef({ tag: '', at: 0 });
  /** Changing this refills the text box, which otherwise keeps its own contents. */
  const [revision, setRevision] = useState(0);
  const used = [...new Set([
    doc.background.color, doc.background.color2, ...doc.background.decorationColors,
    ...doc.elements.flatMap((e) => (e.type === 'text' ? [e.color, e.panel] : e.type === 'shape' ? [e.color] : [])),
  ].filter(Boolean))];
  const { run, busy, error } = useAction();
  const dirty = JSON.stringify([name, doc]) !== saved;
  useUnsaved(dirty);

  const previewKey = JSON.stringify([doc, contactId]);
  // The picture is redrawn steadily while something is being dragged or slid (not only once it stops), one request at a
  // time, and only the newest answer is shown.
  const wanted = useRef({ doc, contactId, key: previewKey });
  wanted.current = { doc, contactId, key: previewKey };
  const drawing = useRef({ timer: 0, busy: false, sentAt: 0, asked: 0, shown: 0, gone: false });
  const redraw = () => {
    const d = drawing.current;
    if (d.timer || d.busy || d.gone) return;
    d.timer = window.setTimeout(() => {
      d.timer = 0;
      const { doc: sent, contactId: who, key } = wanted.current;
      const n = ++d.asked;
      d.busy = true;
      d.sentAt = Date.now();
      api<{ image: string; problems: FlyerProblem[] }>('/api/flyer-preview', 'POST', { doc: sent, contactId: who || null }).then(
        (p) => { if (!d.gone && n > d.shown) { d.shown = n; setPreview({ ...p, key, doc: sent }); setPreviewError(''); } },
        (e) => { if (!d.gone && n > d.shown) setPreviewError(message(e)); },
      ).finally(() => {
        d.busy = false;
        if (!d.gone && wanted.current.key !== key) redraw();
      });
    }, Math.max(50, 250 - (Date.now() - d.sentAt)));
  };
  useEffect(() => { drawing.current.gone = false; redraw(); }, [previewKey]);
  useEffect(() => () => { drawing.current.gone = true; clearTimeout(drawing.current.timer); drawing.current.timer = 0; }, []);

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
  const downloadImage = (size: SizeName, png = false) => run(async () => {
    const response = await fetch(`/api/flyers/${id}/image.${png ? 'png' : 'jpg'}?size=${size}${contactId ? `&contactId=${contactId}` : ''}`);
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? t('The picture could not be made.'));
    const url = URL.createObjectURL(await response.blob());
    Object.assign(document.createElement('a'), { href: url, download: `${name.replace(/[^\p{L}\p{N} _-]/gu, '') || 'flyer'}-${size}.${png ? 'png' : 'jpg'}` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return (
    <>
      <div className="row between" style={{ marginBottom: '1rem' }}>
        <button onClick={() => { if (mayLeave()) onBack(); }}>{t('← All flyers')}</button>
        <span className="row">
          <button onClick={undo} disabled={!past.current.length}>{t('Undo')}</button>
          {id !== null && (
            <button disabled={busy} onClick={() => run(async () => {
              const result = await api<Flyer>('/api/flyers', 'POST', { name: t('{name} copy', { name }), doc });
              setId(result.id); setName(result.name); setDoc(result.doc); setSaved(JSON.stringify([result.name, result.doc]));
            })}>{t('Save as a new copy')}</button>
          )}
          <button className="primary" disabled={busy || !dirty} onClick={save}>{dirty ? t('Save flyer') : t('Saved')}</button>
        </span>
      </div>
      <ErrorNote>{error || previewError}</ErrorNote>
      <div className="studio">
        <div>
          <FlyerCanvas
            doc={doc} guides={guides} image={preview?.image ?? ''} shown={preview?.doc} busy={stale} selected={selected} bad={new Set(problems.map((p) => p.elementId))}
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
            <label>{t('Size')}<select value={doc.format ?? 'portrait'} onChange={(e) => {
                const to = e.target.value as FormatKey;
                if (to === (doc.format ?? 'portrait')) return;
                if (doc.elements.length && !confirm(t('Change to “{size}”? Your design is carried over and centered. You may want to tidy it afterwards. You can undo this.', { size: t(FORMATS[to].label) }))) return;
                change('format', (d) => resizeDoc(d, to));
                setRevision((r) => r + 1);
              }}>
                {(Object.keys(GROUPS) as FormatGroup[]).map((group) => (
                  <optgroup key={group} label={t(GROUPS[group])}>
                    {(Object.keys(FORMATS) as FormatKey[]).filter((k) => FORMATS[k].group === group).map((k) => (
                      <option key={k} value={k}>{t(FORMATS[k].label)} ({FORMATS[k].width} × {FORMATS[k].height})</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <p className="muted">{t(FORMATS[doc.format ?? 'portrait'].note)}</p>
            {'safe' in FORMATS[doc.format ?? 'portrait'] && (
              <label className="check"><input type="checkbox" checked={guides} onChange={(e) => setGuides(e.target.checked)} />{' '}{t('Show what stays visible (not part of the picture)')}</label>
            )}
            <p className="row">
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => add({
                type: 'text', id: newId(), role: 'body', x: Math.round(page.width * 0.13), y: Math.round(page.height * 0.44), w: Math.round(page.width * 0.74), h: Math.round(page.height * 0.11), parts: [{ type: 'text', text: t('New words') }],
                font: kit.bodyFont, bold: false, size: 60, color: kit.ink, align: 'center', uppercase: false, panel: '',
              })}>{t('+ Words')}</button>
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => {
                const elementId = newId();
                const side = Math.round(Math.min(page.width, page.height) * 0.46);
                add({ type: 'photo', id: elementId, x: Math.round((page.width - side) / 2), y: Math.round((page.height - side) / 2), w: side, h: side, mediaId: null, radius: 30 });
                setPicking(elementId);
              }}>{t('+ Photo')}</button>
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => add({
                type: 'shape', id: newId(), x: Math.round(page.width * 0.13), y: Math.round(page.height * 0.37), w: Math.round(page.width * 0.74), h: Math.round(page.height * 0.26), color: kit.paper, radius: 40, opacity: 0.9,
              })}>{t('+ Color box')}</button>
              <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => {
                const side = Math.round(Math.min(page.width, page.height) * 0.5);
                add({ type: 'shape', id: newId(), x: Math.round((page.width - side) / 2), y: Math.round((page.height - side) / 2), w: side, h: side, color: kit.primary, radius: 0, opacity: 1, kind: 'ellipse', border: Math.round(side * 0.08), filled: false });
              }}>{t('+ Ring')}</button>
              <button onClick={() => { change('style', (d) => applyStyleKit(d, kit)); setRevision((r) => r + 1); }}>{t('Apply my style')}</button>
            </p>
            <Looks current={kit} onPick={(palette) => { change('style', (d) => applyStyleKit(d, { ...kit, paper: palette.paper, primary: palette.primary, accent: palette.accent, ink: palette.ink })); setRevision((r) => r + 1); }} />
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
                  <ColorPicker label={t('Text color')} value={element.color} kit={kit} used={used} behind={element.panel || (doc.background.mediaId || clear ? undefined : doc.background.color)} onChange={(color) => replace({ ...element, color }, `color-${element.id}`)} />
                  <ColorPicker label={t('Panel behind')} allowNone value={element.panel} kit={kit} used={used} behind={element.panel ? element.color : undefined} onChange={(panel) => replace({ ...element, panel }, `panel-${element.id}`)} />
                  <ColorPicker label={t('Outline')} allowNone value={element.outline ?? ''} kit={kit} used={used} onChange={(outline) => replace({ ...element, outline, outlineWidth: element.outlineWidth ?? 6 }, `outline-${element.id}`)} />
                  {element.outline && (
                    <label>{t('Outline thickness: {size}', { size: element.outlineWidth ?? 6 })}
                      <input type="range" min={1} max={30} step={1} value={element.outlineWidth ?? 6} onChange={(e) => replace({ ...element, outlineWidth: Number(e.target.value) }, `outline-size-${element.id}`)} />
                    </label>
                  )}
                  <ColorPicker label={t('Shadow')} allowNone value={element.shadow ?? ''} kit={kit} used={used} onChange={(shadow) => replace({ ...element, shadow, shadowSize: element.shadowSize ?? 10 }, `shadow-${element.id}`)} />
                  {element.shadow && (
                    <label>{t('Shadow size: {size}', { size: element.shadowSize ?? 10 })}
                      <input type="range" min={1} max={40} step={1} value={element.shadowSize ?? 10} onChange={(e) => replace({ ...element, shadowSize: Number(e.target.value) }, `shadow-size-${element.id}`)} />
                    </label>
                  )}
                </>
              )}
              {element.type === 'photo' && <p><button onClick={() => setPicking(element.id)}>{element.mediaId ? t('Change photo') : t('Choose photo')}</button></p>}
              {element.type === 'shape' && (
                <>
                  <ColorPicker label={t('Color')} value={element.color} kit={kit} used={used} onChange={(color) => replace({ ...element, color }, `color-${element.id}`)} />
                  <label>{t('Strength')}<input type="range" min={0.1} max={1} step={0.05} value={element.opacity} onChange={(e) => replace({ ...element, opacity: Number(e.target.value) }, `opacity-${element.id}`)} /></label>
                </>
              )}
              {element.type === 'shape' && (
                <>
                  <div className="grid">
                    <label>{t('Shape')}<select value={element.kind ?? 'rect'} onChange={(e) => replace({ ...element, kind: e.target.value as 'rect' | 'ellipse' })}>
                        <option value="rect">{t('Box')}</option><option value="ellipse">{t('Oval or circle')}</option>
                      </select>
                    </label>
                    <label>{t('Outline width: {size}', { size: element.border ?? 0 })}
                      <input type="range" min={0} max={Math.round(Math.min(element.w, element.h) / 2)} step={2} value={element.border ?? 0} onChange={(e) => replace({ ...element, border: Number(e.target.value) }, `border-${element.id}`)} />
                    </label>
                  </div>
                  <label className="check"><input type="checkbox" checked={element.filled !== false} onChange={(e) => replace({ ...element, filled: e.target.checked })} />{' '}{t('Fill the middle')}</label>
                </>
              )}
              <label>{t('Turn: {degrees}°', { degrees: element.rotate ?? 0 })}
                <input type="range" min={-180} max={180} step={1} value={element.rotate ?? 0} onChange={(e) => replace({ ...element, rotate: Number(e.target.value) }, `rotate-${element.id}`)} />
              </label>
              {(element.type === 'photo' || (element.type === 'shape' && element.kind !== 'ellipse')) && (
                <label>{t('Rounded corners')}<input type="range" min={0} max={500} step={10} value={element.radius} onChange={(e) => replace({ ...element, radius: Number(e.target.value) }, `radius-${element.id}`)} /></label>
              )}
              <div className="grid" style={{ marginTop: '.6rem' }}>
                <label>{t('Width')}<input type="range" min={60} max={page.width} step={10} value={element.w} onChange={(e) => {
                  // Grow and shrink around the middle.
                  const w = Number(e.target.value);
                  replace({ ...element, w, x: element.x + (element.w - w) / 2 }, `width-${element.id}`);
                }} /></label>
                <label>{t('Height')}<input type="range" min={40} max={page.height} step={10} value={element.h} onChange={(e) => replace({ ...element, h: Number(e.target.value) }, `height-${element.id}`)} /></label>
              </div>
              <p className="row">
                <button onClick={() => replace({ ...element, x: Math.round((page.width - element.w) / 2) })}>{t('Center across')}</button>
                <button onClick={() => replace({ ...element, y: Math.round((page.height - element.h) / 2) })}>{t('Center down')}</button>
                <button disabled={doc.elements.length >= MAX_ELEMENTS} onClick={() => {
                  const copy = { ...structuredClone(element), id: newId(), x: element.x + 30, y: element.y + 30 };
                  add(copy);
                }}>{t('Duplicate item')}</button>
                <button onClick={() => reorder(element.id, 1)}>{t('Bring forward')}</button>
                <button onClick={() => reorder(element.id, -1)}>{t('Send back')}</button>
                <button className="danger" onClick={() => { change('remove', (d) => ({ ...d, elements: d.elements.filter((e) => e.id !== element.id) })); setSelected(null); }}>{t('Remove')}</button>
              </p>
            </div>
          ) : (
            <div className="card">
              <h2>{t('Background')}</h2>
              <label className="check"><input type="checkbox" checked={clear} onChange={(e) => background({ transparent: e.target.checked })} />{' '}{t('See-through background (for a frame over a photo)')}</label>
              {!clear && <ColorPicker label={t('Color')} value={doc.background.color} kit={kit} used={used} onChange={(color) => background({ color })} />}
              {!clear && <ColorPicker label={t('Fade to')} allowNone value={doc.background.color2} kit={kit} used={used} onChange={(color2) => background({ color2 })} />}
              {!clear && <p className="row">
                <button onClick={() => setPicking('background')}>{doc.background.mediaId ? t('Change background photo') : t('Add background photo')}</button>
                {doc.background.mediaId && <button onClick={() => background({ mediaId: null })}>{t('Remove photo')}</button>}
              </p>}
              {!clear && doc.background.mediaId && (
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
            {clear && <p className="muted">{t('A see-through picture is saved as a PNG so the clear parts stay clear.')}</p>}
            {!clear && FORMATS[doc.format ?? 'portrait'].group !== 'print' && (
              <p className="muted">{t('{width} × {height} pixels. “Print or large” is twice as big.', { width: page.width, height: page.height })}</p>
            )}
            <p className="row">
              {(['share', 'large', 'mms', 'sheet'] as const).filter((size) => !(clear && (size === 'mms' || size === 'sheet')) && (size !== 'sheet' || doc.format === 'half')).map((size) => (
                <button key={size} disabled={busy || dirty || !id || stale || problems.length > 0} onClick={() => downloadImage(size, clear)}>{t(SIZES[size].label)}{clear ? ' (PNG)' : ''}</button>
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
