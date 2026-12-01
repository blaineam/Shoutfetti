import { useState } from 'react';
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

export function ColorPicker({ label, value, kit, allowNone, onChange }: {
  label: string; value: string; kit: StyleKit; allowNone?: boolean; onChange: (color: string) => void;
}) {
  const swatches = [...new Set([kit.primary, kit.accent, kit.ink, kit.paper, '#ffffff', '#111827'])];
  return (
    <fieldset className="colors">
      <legend>{label}</legend>
      {allowNone && <button type="button" className="swatch none" aria-pressed={value === ''} aria-label={t('{label}: none', { label: label })} onClick={() => onChange('')}>{t('None')}</button>}
      {swatches.map((c) => (
        <button key={c} type="button" className="swatch" style={{ background: c }} aria-pressed={value === c} aria-label={`${label}: ${c}`} onClick={() => onChange(c)} />
      ))}
      <input type="color" aria-label={t('{label}: any color', { label: label })} value={value || '#ffffff'} onChange={(e) => onChange(e.target.value)} />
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
