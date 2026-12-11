import type { LucideIcon } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ConsentStatus } from '../../src/shared/types.ts';
import { message } from './api.ts';
import { formatDate, msg, t, tm } from './i18n.ts';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="row between">
        <h2>{title}</h2>
        <button type="button" onClick={onClose}>{t('Close')}</button>
      </div>
      {children}
    </dialog>
  );
}

export const ErrorNote = ({ children }: { children: string }) =>
  children ? <div className="notice bad" role="alert">{tm(children)}</div> : null;

/** Runs one action at a time and shows what went wrong. */
export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { run, busy, error, setError };
}

export const STATUS_LABEL: Record<ConsentStatus, string> = {
  unknown: msg('no consent'), pending: msg('pending'), opted_in: msg('opted in'), opted_out: msg('opted out'), undeliverable: msg('undeliverable'),
};

export function ConsentBadge({ channel, status }: { channel: 'Text' | 'Email'; status: ConsentStatus }) {
  const tone = status === 'opted_in' ? 'good' : status === 'opted_out' ? 'bad' : status === 'unknown' ? '' : 'warn';
  const values = { status: t(STATUS_LABEL[status]) };
  return <span className={`badge ${tone}`}>{channel === 'Text' ? t('Text: {status}', values) : t('Email: {status}', values)}</span>;
}

export const when = formatDate;

/** A colored circle with the person's initials. The color follows the name, so it stays put. */
export function Avatar({ name }: { name: string }) {
  const letters = name.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w)).slice(0, 2).map((w) => [...w][0]!).join('').toLocaleUpperCase();
  const tone = [...name].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % 6;
  return <span className={`avatar tone-${tone}`} aria-hidden="true">{letters || '#'}</span>;
}

/** What a list says when it has nothing yet: what it is for, and the one thing to do about it. */
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon aria-hidden="true" />
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A titled group inside a page: a heading, one plain sentence about it, then its controls. `danger` sets it apart for things that cannot be undone. */
export function Section({ title, hint, danger, id, children }: { title: string; hint?: string; danger?: boolean; id?: string; children: ReactNode }) {
  return (
    <section className={`card section${danger ? ' danger-zone' : ''}`} id={id} aria-labelledby={id ? `${id}-title` : undefined}>
      <h2 id={id ? `${id}-title` : undefined}>{title}</h2>
      {hint && <p className="muted hint">{hint}</p>}
      {children}
    </section>
  );
}

/** Where you are in a few steps. The first step not done is the current one. */
export function Steps({ steps }: { steps: Array<[label: string, done: boolean]> }) {
  const current = steps.findIndex(([, done]) => !done);
  return (
    <ol className="steps">
      {steps.map(([label, done], i) => (
        <li key={label} className={done ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="step-dot" aria-hidden="true">{done ? '✓' : i + 1}</span>
          <span>{label}{done && <span className="visually-hidden"> ({t('done')})</span>}</span>
        </li>
      ))}
    </ol>
  );
}

/** Stays at the bottom of a form that has changes: the one place to save or throw them away. */
export function SaveBar({ dirty, busy, saved, onDiscard }: { dirty: boolean; busy: boolean; saved: boolean; onDiscard: () => void }) {
  return (
    <div className={`save-bar${dirty ? ' dirty' : ''}`}>
      <span className="muted" role="status">{dirty ? t('You have changes that are not saved.') : saved ? t('Saved') : ''}</span>
      <span className="row">
        {dirty && <button type="button" disabled={busy} onClick={onDiscard}>{t('Discard changes')}</button>}
        <button className="primary" disabled={busy || !dirty}>{t('Save')}</button>
      </span>
    </div>
  );
}

/** Shown while a page's first load is on its way, so the layout does not jump. */
export const Loading = () => <p className="muted loading" role="status">{t('Loading…')}</p>;

export function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </header>
  );
}

/** A switch between views of the same page. */
export function Tabs<T extends string>({ value, options, onChange, label }: {
  value: T; options: Array<[T, string]>; onChange: (value: T) => void; label: string;
}) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>
      ))}
    </div>
  );
}

export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
