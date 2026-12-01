// The picture comes from the server (the same drawing that gets sent). Boxes on top let you move things.
import { type PointerEvent, useRef, useState } from 'react';
import { FORMATS, type FlyerDoc, type FlyerElement, pageOf } from '../../../src/shared/flyer.ts';
import { t } from '../i18n.ts';

interface Drag {
  id: string;
  mode: 'move' | 'size';
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

export function moved(e: FlyerElement, mode: Drag['mode'], dx: number, dy: number, PAGE: { width: number; height: number }): FlyerElement {
  const clamp = (n: number, low: number, high: number) => Math.round(Math.min(high, Math.max(low, n)));
  // At least a corner stays on the page, so nothing can be lost off the edge.
  return mode === 'move'
    ? { ...e, x: clamp(e.x + dx, 40 - e.w, PAGE.width - 40), y: clamp(e.y + dy, 40 - e.h, PAGE.height - 40) }
    : { ...e, w: clamp(e.w + dx, 60, PAGE.width), h: clamp(e.h + dy, 40, PAGE.height) };
}

export function FlyerCanvas({ doc, image, busy, selected, bad, guides, label, onSelect, onChange }: {
  doc: FlyerDoc; image: string; guides: boolean; busy: boolean; selected: string | null; bad: Set<string>;
  label: (e: FlyerElement) => string; onSelect: (id: string | null) => void; onChange: (e: FlyerElement) => void;
}) {
  const page = useRef<HTMLDivElement>(null);
  const PAGE = pageOf(doc);
  const safe = 'safe' in FORMATS[doc.format ?? 'portrait'] ? (FORMATS[doc.format ?? 'portrait'] as { safe: { x: number; y: number; w: number; h: number; round?: boolean } }).safe : null;
  const [drag, setDrag] = useState<Drag | null>(null);

  const start = (event: PointerEvent, element: FlyerElement, mode: Drag['mode']) => {
    event.stopPropagation();
    // On a touch screen the first tap only selects, so the page can still be scrolled.
    if (event.pointerType === 'touch' && selected !== element.id) return;
    onSelect(element.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id: element.id, mode, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 });
  };
  const move = (event: PointerEvent) => {
    if (!drag) return;
    const scale = PAGE.width / page.current!.clientWidth;
    setDrag({ ...drag, dx: (event.clientX - drag.startX) * scale, dy: (event.clientY - drag.startY) * scale });
  };
  const end = () => {
    const element = doc.elements.find((e) => e.id === drag?.id);
    if (drag && element && Math.hypot(drag.dx, drag.dy) > 4) onChange(moved(element, drag.mode, drag.dx, drag.dy, PAGE));
    setDrag(null);
  };

  return (
    <div
      ref={page} className={`page${doc.background.transparent ? ' clear' : ''}`} style={{ aspectRatio: `${PAGE.width} / ${PAGE.height}`, ['--ratio' as string]: PAGE.width / PAGE.height }}
      onClick={(e) => { if (e.target === e.currentTarget || e.target instanceof HTMLImageElement) onSelect(null); }}>
      {image ? <img src={image} alt={t('Flyer preview')} data-testid="flyer-image" className={busy ? 'stale' : ''} draggable={false} /> : <span className="muted">{t('Drawing…')}</span>}
      {guides && safe && (
        <span
          className="safe" aria-hidden="true"
          style={{ left: `${safe.x * 100}%`, top: `${safe.y * 100}%`, width: `${safe.w * 100}%`, height: `${safe.h * 100}%`, borderRadius: safe.round ? '50%' : 4 }}
        />
      )}
      {doc.elements.map((original) => {
        const element = drag?.id === original.id ? moved(original, drag.mode, drag.dx, drag.dy, PAGE) : original;
        const isSelected = selected === element.id;
        return (
          <div
            key={element.id} role="button" tabIndex={0} aria-label={t('{label}. Arrow keys move it.', { label: label(element) })} aria-pressed={isSelected}
            className={`box${isSelected ? ' selected' : ''}${bad.has(element.id) ? ' bad' : ''}${drag?.id === element.id ? ' dragging' : ''}`}
            style={{
              left: `${(element.x / PAGE.width) * 100}%`, top: `${(element.y / PAGE.height) * 100}%`,
              width: `${(element.w / PAGE.width) * 100}%`, height: `${(element.h / PAGE.height) * 100}%`,
              ...(element.rotate ? { transform: `rotate(${element.rotate}deg)` } : {}),
            }}
            onPointerDown={(e) => start(e, original, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={() => setDrag(null)}
            onClick={(e) => { e.stopPropagation(); onSelect(element.id); }}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 1 : 10;
              const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[e.key];
              if (by) { e.preventDefault(); onSelect(element.id); onChange(moved(original, 'move', by[0]!, by[1]!, PAGE)); }
              else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(element.id); }
            }}
          >
            {isSelected && (
              <span
                className="grip" aria-hidden="true" onPointerDown={(e) => start(e, original, 'size')}
                onPointerMove={(e) => { e.stopPropagation(); move(e); }} onPointerUp={(e) => { e.stopPropagation(); end(); }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
