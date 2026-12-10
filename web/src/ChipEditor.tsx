// A message box where contact details are inserted as buttons ("chips"), so nobody types braces.
import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import { BUILT_IN_FIELDS, type Part } from '../../src/shared/template.ts';
import { Dialog } from './ui.tsx';
import { t } from './i18n.ts';

type Chip = Exclude<Part, { type: 'text' }>;

export const fieldLabel = (field: string) => (BUILT_IN_FIELDS[field] ? t(BUILT_IN_FIELDS[field]) : field.replace(/^custom:/, ''));

function chipTitle(chip: Chip): string {
  if (chip.type === 'field') {
    const field = fieldLabel(chip.field);
    return chip.fallback ? t('{field} (or “{fallback}”)', { field, fallback: chip.fallback }) : t('{field} (or nothing)', { field });
  }
  const filled = `${chip.before}${chip.showValue ? `‹${fieldLabel(chip.needs)}›` : ''}${chip.after}`;
  return chip.otherwise
    ? t('{text} (or “{otherwise}”)', { text: filled, otherwise: chip.otherwise })
    : t('{text} (only with: {field})', { text: filled, field: fieldLabel(chip.needs) });
}

function chipElement(chip: Chip): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = 'chip';
  el.contentEditable = 'false';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.dataset.part = JSON.stringify(chip);
  el.textContent = chipTitle(chip);
  return el;
}

/** An invisible character that gives the cursor somewhere to be next to a chip. It is never part of the message. */
const GAP = '\u200B';

/**
 * A chip cannot be typed into, so with nothing around it a phone has nowhere to put the cursor and typing goes nowhere. Whenever a
 * box has a chip, make sure there is a place to type before the first one, between two, and after the last.
 */
function pad(root: HTMLElement): void {
  if (!root.querySelector('[data-part]')) return;
  const isChip = (n: Node | null) => n instanceof HTMLElement && Boolean(n.dataset.part);
  const gap = () => document.createTextNode(GAP);
  if (isChip(root.firstChild)) root.insertBefore(gap(), root.firstChild);
  if (isChip(root.lastChild)) root.append(gap());
  for (const node of [...root.childNodes]) if (isChip(node) && isChip(node.nextSibling)) node.after(gap());
}

/** The cursor goes in the text that follows `node`, after its gap character. */
function caretAfter(node: Node): Range {
  const range = document.createRange();
  const next = node.nextSibling;
  if (next?.nodeType === Node.TEXT_NODE) {
    range.setStart(next, (next.textContent ?? '').startsWith(GAP) ? 1 : 0);
  } else range.setStartAfter(node);
  range.collapse(true);
  return range;
}

function read(root: Node): Part[] {
  const parts: Part[] = [];
  const addText = (text: string) => {
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else if (text) parts.push({ type: 'text', text });
  };
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) addText(child.textContent!.replaceAll(GAP, '').replaceAll(' ', ' '));
      else if (child instanceof HTMLElement && child.dataset.part) parts.push(JSON.parse(child.dataset.part));
      else if (child.nodeName === 'BR') addText('\n');
      else {
        if (child.nodeName === 'DIV' || child.nodeName === 'P') addText('\n');
        walk(child);
      }
    }
  };
  walk(root);
  return parts;
}

interface Editing {
  chip: Chip;
  /** The chip on screen being changed, or null when adding one. */
  element: HTMLElement | null;
}

export function ChipEditor({ initial, customFields, onChange, label = 'Message', singleLine = false }: {
  initial: Part[]; customFields: string[]; onChange: (parts: Part[]) => void; label?: string; singleLine?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const caret: MutableRefObject<Range | null> = useRef(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const changed = () => onChange(read(box.current!));
  const pending = useRef<string | null>(null);
  /** The latest version of the by-hand typing, for the listener set up once at mount. */
  const typedByHand = useRef<(text: string) => void>(() => {});

  // The browser owns this box's contents; it is filled once. Remount with a new key to replace it.
  useEffect(() => {
    box.current!.replaceChildren(
      ...initial.map((p) => (p.type === 'text' ? document.createTextNode(p.text) : chipElement(p))),
    );
    pad(box.current!);
    const remember = () => {
      const selection = getSelection();
      if (selection?.rangeCount && box.current?.contains(selection.anchorNode)) caret.current = selection.getRangeAt(0).cloneRange();
    };
    document.addEventListener('selectionchange', remember);
    // React's own "beforeinput" is not the browser's, so this listens to the browser's directly.
    const announced = (e: Event) => {
      const native = e as InputEvent;
      // Typed letters only: not deletions, not line breaks, and never mid-composition (accents, Chinese, Japanese).
      if (native.inputType !== 'insertText' || !native.data || native.isComposing) return;
      const text = native.data.replace(/[\r\n]/g, '');
      if (!text) return;
      pending.current = text;
      setTimeout(() => {
        if (pending.current !== text) return;
        pending.current = null;
        typedByHand.current(text);
      }, 30);
    };
    const el = box.current!;
    el.addEventListener('beforeinput', announced);
    return () => { document.removeEventListener('selectionchange', remember); el.removeEventListener('beforeinput', announced); };
  }, []);

  const insertNode = (node: Node) => {
    let range = caret.current;
    if (!range || !box.current!.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(box.current!);
      range.collapse(false);
    }
    range.deleteContents();
    range.insertNode(node);
    pad(box.current!);
    caret.current = caretAfter(node);
    changed();
  };

  /**
   * Some browsers (seen in Safari) accept deleting in this box but drop typed letters. A letter that was announced by
   * "beforeinput" and never became an "input" is put in by hand, so typing always works. Where typing already works this does nothing.
   */
  const typeIn = (text: string) => {
    const selection = getSelection();
    let range = selection?.rangeCount && box.current!.contains(selection.anchorNode) ? selection.getRangeAt(0) : caret.current;
    if (!range || !box.current!.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(box.current!);
      range.collapse(false);
    }
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const after = document.createRange();
    after.setStart(node, text.length);
    after.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(after);
    caret.current = after.cloneRange();
    pad(box.current!);
    changed();
  };
  typedByHand.current = typeIn;

  const save = (chip: Chip) => {
    const element = chipElement(chip);
    if (editing!.element) {
      editing!.element.replaceWith(element);
      pad(box.current!);
      changed();
    } else insertNode(element);
    setEditing(null);
    // Put the cursor back after the dialog has gone, so typing carries on where it was.
    const after = caret.current?.cloneRange();
    setTimeout(() => {
      box.current?.focus();
      if (after) getSelection()?.setBaseAndExtent(after.startContainer, after.startOffset, after.startContainer, after.startOffset);
    });
  };
  const open = (target: EventTarget) => {
    if (target instanceof HTMLElement && target.dataset.part) {
      setEditing({ chip: JSON.parse(target.dataset.part), element: target });
      return true;
    }
    return false;
  };
  const add = (chip: Chip) => setEditing({ chip, element: null });
  const fields = [...Object.keys(BUILT_IN_FIELDS), ...customFields.map((f) => `custom:${f}`)];

  return (
    <div>
      <div className="row chips" style={{ margin: '.4rem 0' }} role="group" aria-label={t('Add to: {label}', { label })}>
        <button type="button" onClick={() => add({ type: 'phrase', needs: 'first_name', before: t('Hi {name},').split('{name}')[0]!, showValue: true, after: t('Hi {name},').split('{name}')[1] ?? '', otherwise: t('Hi there,') })}>{t('+ Greeting')}</button>
        <button type="button" onClick={() => add({ type: 'field', field: 'first_name', fallback: t('friend') })}>{t('+ First name')}</button>
        {!singleLine && <button type="button" onClick={() => add({ type: 'phrase', needs: 'birthday', before: t('Your birthday is coming up!'), showValue: false, after: '', otherwise: '' })}>{t('+ Optional sentence')}</button>}
        <select
          aria-label={t('Add another contact detail')} value="" style={{ width: 'auto', margin: 0 }}
          onChange={(e) => e.target.value && add({ type: 'field', field: e.target.value, fallback: '' })}
        >
          <option value="">{t('+ Another detail…')}</option>
          {fields.map((f) => <option key={f} value={f}>{fieldLabel(f)}</option>)}
        </select>
      </div>
      <div
        ref={box} className={`editor${singleLine ? ' one-line' : ''}`} contentEditable suppressContentEditableWarning role="textbox"
        spellCheck={false} autoCorrect="off" autoCapitalize="off" {...{ writingsuggestions: 'false' }} aria-multiline={!singleLine} aria-label={label} data-placeholder={singleLine ? t('Type your subject here') : t('Type your message here')}
        onInput={() => { pending.current = null; pad(box.current!); changed(); }}
        onClick={(e) => {
          if (open(e.target)) return;
          // The browser puts the cursor where you clicked on text. Only a click on empty space (below the last
          // line, or when the cursor did not land in the box at all) sends it to the end, so typing always works.
          // (Text is not an element, so a click on words reports the box itself as its target.)
          if (e.target !== box.current) return;
          const selection = getSelection();
          const landed = selection?.rangeCount && box.current!.contains(selection.anchorNode);
          const all = document.createRange();
          all.selectNodeContents(box.current!);
          const lines = all.getClientRects();
          const lastBottom = lines.length ? Math.max(...[...lines].map((r) => r.bottom)) : -Infinity;
          if (landed && e.clientY <= lastBottom) return;
          all.collapse(false);
          selection?.removeAllRanges();
          selection?.addRange(all);
          box.current!.focus();
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && open(e.target)) e.preventDefault();
          else if (e.key === 'Enter') {
            e.preventDefault();
            if (!singleLine) document.execCommand('insertLineBreak');
          }
        }}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        }}
        onDrop={(e) => e.preventDefault()}
      />
      {editing && (
        <ChipDialog
          initial={editing.chip} fields={fields} existing={Boolean(editing.element)}
          onSave={save} onClose={() => setEditing(null)}
          onRemove={() => { editing.element!.remove(); changed(); setEditing(null); }}
        />
      )}
    </div>
  );
}

function ChipDialog({ initial, fields, existing, onSave, onRemove, onClose }: {
  initial: Chip; fields: string[]; existing: boolean;
  onSave: (c: Chip) => void; onRemove: () => void; onClose: () => void;
}) {
  const [chip, setChip] = useState(initial);
  const input = (label: string, value: string, change: (v: string) => void) => (
    <label style={{ marginBottom: '.6rem' }}>{label}<input value={value} onChange={(e) => change(e.target.value)} /></label>
  );
  return (
    <Dialog title={chip.type === 'field' ? fieldLabel(chip.field) : t('Sentence that adapts')} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(chip); }}>
        {chip.type === 'field' ? (
          <>
            {input(t('When a contact has no “{field}”, say this instead', { field: fieldLabel(chip.field) }), chip.fallback,
              (fallback) => setChip({ ...chip, fallback }))}
            <p className="muted">{chip.fallback ? t('They will see “{fallback}”.', { fallback: chip.fallback }) : t('Left empty: nothing is shown in its place.')}</p>
          </>
        ) : (
          <>
            <label style={{ marginBottom: '.6rem' }}>{t('When a contact has this')}<select value={chip.needs} onChange={(e) => setChip({ ...chip, needs: e.target.value })}>
                {fields.map((f) => <option key={f} value={f}>{fieldLabel(f)}</option>)}
              </select>
            </label>
            {input(chip.showValue ? t('Say this before it') : t('Say this'), chip.before, (before) => setChip({ ...chip, before }))}
            <label className="check">
              <input type="checkbox" checked={chip.showValue} onChange={(e) => setChip({ ...chip, showValue: e.target.checked })} />{t('Include this detail: {detail}', { detail: fieldLabel(chip.needs) })}
            </label>
            {input(t('Then say this'), chip.after, (after) => setChip({ ...chip, after }))}
            {input(t('When they do not, say this (empty shows nothing)'), chip.otherwise, (otherwise) => setChip({ ...chip, otherwise }))}
          </>
        )}
        <div className="row between">
          <button className="primary">{existing ? t('Update') : t('Add to message')}</button>
          {existing && <button type="button" className="danger" onClick={onRemove}>{t('Remove')}</button>}
        </div>
      </form>
    </Dialog>
  );
}
