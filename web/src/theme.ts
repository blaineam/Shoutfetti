// Light, dark, or whatever the device is set to. The choice is remembered per device.
export type Theme = 'auto' | 'light' | 'dark';

const KEY = 'shoutfetti-theme';

export function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export function applyTheme(theme: Theme): void {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  // The color of the browser or phone chrome around the page.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const dark = theme === 'dark' || (theme === 'auto' && meta.dataset.scheme === 'dark');
    meta.content = dark ? '#14101d' : '#6d28d9';
  }
}

export function chooseTheme(theme: Theme): void {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private browsing: the choice lasts until the page is closed.
  }
  applyTheme(theme);
}
