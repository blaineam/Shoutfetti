// Talking to the desktop app's shell, when this page is inside it. In a browser none of this exists and nothing here does anything.
import { useEffect, useState } from 'react';
import { api } from './api.ts';

export interface DesktopInfo {
  version: string;
  platform: 'macos' | 'windows' | 'linux';
  dataDir: string;
  logDir: string;
  port: number;
  launchAtLogin: boolean;
  redirectBase: string | null;
  updates: boolean;
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
const invoke = (): Invoke | undefined => (window as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__?.invoke;

/** Asks the shell for something. Resolves to undefined outside the app. */
export const shell = <T,>(command: string, args?: Record<string, unknown>): Promise<T | undefined> =>
  invoke()?.(command, args) as Promise<T | undefined> ?? Promise.resolve(undefined);

let found: Promise<DesktopInfo | null> | undefined;
/** Info about the app around this page, or null in an ordinary browser. */
export function desktopInfo(): Promise<DesktopInfo | null> {
  found ??= api<{ desktop: boolean }>('/__desktop/info').then(async (i) => (i.desktop ? (await shell<DesktopInfo>('desktop_info')) ?? null : null), () => null);
  return found;
}

export function useDesktop(): DesktopInfo | null {
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  useEffect(() => { void desktopInfo().then(setInfo); }, []);
  return info;
}

/** Opens a page in the person's own browser. */
export const openOutside = (url: string) => shell('open_external', { url });
