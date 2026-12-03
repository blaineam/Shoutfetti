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
