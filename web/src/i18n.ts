// The web app's language: the device's unless another is chosen under Settings.
import { type Catalog, isLanguage, type Language, type Params, pickLanguage, translate, translateText } from '../../src/shared/i18n/core.ts';

export { LANGUAGES, type Language, msg } from '../../src/shared/i18n/core.ts';

const KEY = 'shoutfetti-language';
const files = import.meta.glob<{ default: Catalog }>('../../i18n/ui.*.json');

let catalog: Catalog = {};
export let language: Language = 'en';

export function savedLanguage(): Language | 'auto' {
  try {
    const value = localStorage.getItem(KEY);
    return isLanguage(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export async function loadLanguage(): Promise<void> {
  const saved = savedLanguage();
  language = saved === 'auto' ? pickLanguage(navigator.languages) : saved;
  const file = files[`../../i18n/ui.${language}.json`];
  catalog = file ? (await file()).default : {};
  document.documentElement.lang = language;
}

export function chooseLanguage(value: Language | 'auto'): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Private browsing: it cannot be remembered.
  }
  // Every screen is rebuilt in the new language.
  location.reload();
}

export const t = (key: string, params?: Params): string => translate(catalog, key, params);
/** For text that arrives already written in English: errors, reasons and notes from the server. */
export const tm = (text: string): string => translateText(catalog, text);

export const formatDate = (value: string | number): string =>
  new Date(value).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
export const monthName = (index: number): string => new Date(Date.UTC(2000, index, 15)).toLocaleString(language, { month: 'long', timeZone: 'UTC' });
