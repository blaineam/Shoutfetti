import { useState } from 'react';
import { colorName, isReadable, NAMED_COLORS, normalizeHex, PALETTES, readableOn, swatchName, type Palette } from '../../../src/shared/colors.ts';
import type { FontChoice, MediaItem, StyleKit } from '../../../src/shared/flyer.ts';
import { api, message } from '../api.ts';
import { Dialog, ErrorNote, useAction } from '../ui.tsx';
import { t } from '../i18n.ts';

export async function upload(kind: 'photo' | 'font', file: File): Promise<MediaItem> {
  const response = await fetch(`/api/media?kind=${kind}&name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file,
  }).catch(() => {
    throw new Error(t('The upload did not reach Shoutfetti.'));
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? t('The server answered {status}.', { status: response.status }));
  return data;
}

/**
 * One color choice. It shows the color in words, and opens a short list: the user's own style,
 * colors already on the flyer, then friendly names. "Any other color" is last, not first.
 */
export function ColorPicker({ label, value, kit, allowNone, behind, used = [], onChange }: {
  label: string; value: string; kit: StyleKit; allowNone?: boolean;
  /** The color this sits on, so a hard-to-read choice can be flagged and fixed in one tap. */
  behind?: string; used?: string[]; onChange: (color: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const mine = [...new Set([kit.primary, kit.accent, kit.ink, kit.paper])];
  const onFlyer = [...new Set(used.filter((c) => c && !mine.includes(c)))].slice(0, 8);
  // Each color is listed once, in the first group that has it.
  const rest = NAMED_COLORS.filter((c) => !mine.includes(c.hex) && !onFlyer.includes(c.hex));
  const pick = (color: string) => { onChange(color); setOpen(false); };
  const swatch = (c: string, name: string) => (
    <button key={c} type="button" className="swatch" style={{ background: c }} title={name} aria-pressed={value === c} aria-label={t('{label}: {name}', { label, name })} onClick={() => pick(c)} />
  );
  const unreadable = Boolean(behind && value && !isReadable(value, behind));
  return (
    <fieldset className="colors picker">
      <legend>{label}</legend>
      <button type="button" className="color-now" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`dot${value ? '' : ' none'}`} style={value ? { background: value } : undefined} aria-hidden="true" />
        {value ? colorName(value) : t('None')}
        <span className="muted">{open ? t('Close') : t('Change')}</span>
      </button>
      {unreadable && (
        <p className="notice bad">{t('Hard to read on this background.')}{' '}
          <button type="button" onClick={() => pick(readableOn(behind!))}>{t('Make it readable')}</button>
        </p>
      )}
      {open && (
        <div className="color-panel">
          {allowNone && <button type="button" className="swatch none" aria-pressed={value === ''} aria-label={t('{label}: none', { label })} onClick={() => pick('')}>{t('None')}</button>}
          <p className="small-title">{t('My style')}</p>
          <div className="swatch-row">{mine.map((c) => swatch(c, swatchName(c)))}</div>
          {onFlyer.length > 0 && (<>
            <p className="small-title">{t('On this flyer')}</p>
            <div className="swatch-row">{onFlyer.map((c) => swatch(c, swatchName(c)))}</div>
          </>)}
          <p className="small-title">{t('Colors')}</p>
          <div className="swatch-row">{rest.map((c) => swatch(c.hex, c.name))}</div>
          <p className="small-title">{t('Any other color')}</p>
          <div className="swatch-row">
            <input type="color" aria-label={t('{label}: any color', { label })} value={value || '#ffffff'} onChange={(e) => onChange(e.target.value)} />
            <input className="hex" aria-label={t('Color code, like #6d28d9')} placeholder="#6d28d9" value={typed} maxLength={7}
              onChange={(e) => { setTyped(e.target.value); const hex = normalizeHex(e.target.value); if (hex) onChange(hex); }} />
          </div>
        </div>
      )}
    </fieldset>
  );
}

/** Ready-made color looks. One tap recolors everything. */
export function Looks({ current, onPick }: { current: Pick<StyleKit, 'paper' | 'primary' | 'accent' | 'ink'>; onPick: (palette: Palette) => void }) {
  return (
    <fieldset className="looks">
      <legend>{t('Pick a color look')}</legend>
      {PALETTES.map((p) => {
        const on = p.paper === current.paper && p.primary === current.primary && p.accent === current.accent && p.ink === current.ink;
        return (
          <button key={p.key} type="button" className="look" aria-pressed={on} onClick={() => onPick(p)}>
            <span className="chips" style={{ background: p.paper }} aria-hidden="true">
              <i style={{ background: p.primary }} /><i style={{ background: p.accent }} /><i style={{ background: p.ink }} />
            </span>
            <span>{p.name}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

export function FontSelect({ label, value, fonts, onChange }: {
  label: string; value: string; fonts: FontChoice[]; onChange: (id: string) => void;
}) {
  return (
    <label>{label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {fonts.map((f) => <option key={f.id} value={f.id}>{f.name}{f.builtIn ? '' : ' (yours)'}</option>)}
      </select>
    </label>
  );
}

export function PhotoPicker({ onPick, onClose }: { onPick: (id: number) => void; onClose: () => void }) {
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const { run, busy, error, setError } = useAction();
  const load = () => api<MediaItem[]>('/api/media').then((all) => setItems(all.filter((m) => m.kind === 'photo')), (e) => setError(message(e)));
  if (items === null && !error) void load();
  return (
    <Dialog title={t('Choose a photo')} onClose={onClose}>
      <ErrorNote>{error}</ErrorNote>
      <label>{t('Add a new photo')}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void run(async () => onPick((await upload('photo', file)).id));
        }} />
      </label>
      {busy && <p className="muted" role="status">{t('Adding your photo…')}</p>}
      <div className="thumbs small">
        {items?.map((m) => (
          <button key={m.id} type="button" onClick={() => onPick(m.id)}>
            <img src={`/api/media/${m.id}/thumbnail.jpg`} alt={m.name} loading="lazy" />
          </button>
        ))}
      </div>
    </Dialog>
  );
}
