// Translation. The English sentence is the key, so changed wording can never keep an old
// translation, and anything missing falls back to readable English.

export const LANGUAGES = {
  en: 'English', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어',
  'pt-BR': 'Português (Brasil)', 'zh-Hans': '简体中文',
} as const;
export type Language = keyof typeof LANGUAGES;

export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(LANGUAGES, value);

/** The first of these preferences that is supported, or English. */
export function pickLanguage(preferences: readonly string[]): Language {
  for (const preference of preferences) {
    const tag = preference.trim().toLowerCase();
    if (tag.startsWith('zh')) return 'zh-Hans';
    if (tag.startsWith('pt')) return 'pt-BR';
    const base = tag.split('-')[0];
    if (isLanguage(base)) return base;
  }
  return 'en';
}

/** Reads an Accept-Language header, best first. */
export const fromAcceptHeader = (header: string): Language =>
  pickLanguage(
    header.split(',')
      .map((part) => {
        const [tag, ...params] = part.split(';');
        const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
        return { tag: tag!.trim(), q: q ? Number(q.slice(2)) : 1 };
      })
      .filter((p) => p.tag && p.q > 0)
      .sort((a, b) => b.q - a.q)
      .map((p) => p.tag),
  );

export type Catalog = Record<string, string>;
export type Params = Record<string, string | number>;

export const fill = (template: string, params: Params = {}): string =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));

export const translate = (catalog: Catalog, key: string, params?: Params): string =>
  fill((Object.hasOwn(catalog, key) && catalog[key]) || key, params);

/**
 * Marks a sentence as translatable and fills it in English. Used where the text is stored or
 * sent on, and translated later by whoever shows it.
 */
export const msg = fill;

interface Pattern {
  key: string;
  expression: RegExp;
  names: string[];
  fixed: number;
}

const patternCache = new WeakMap<Catalog, Pattern[]>();

function patterns(catalog: Catalog): Pattern[] {
  let found = patternCache.get(catalog);
  if (!found) {
    found = Object.keys(catalog)
      .filter((key) => /\{\w+\}/.test(key))
      .map((key) => {
        const names: string[] = [];
        const source = key.split(/\{(\w+)\}/g).map((piece, i) => {
          if (i % 2) {
            names.push(piece);
            return '([\\s\\S]*?)';
          }
          return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }).join('');
        return { key, names, expression: new RegExp(`^${source}$`), fixed: key.replace(/\{\w+\}/g, '').trim().length };
      })
      // A sentence that is only placeholders would match anything.
      .filter((p) => p.fixed >= 3)
      // The most specific wording wins.
      .sort((a, b) => b.fixed - a.fixed);
    patternCache.set(catalog, found);
  }
  return found;
}

/**
 * Translates finished English text, such as an error or a note that was saved earlier, by
 * working out which sentence it came from. Parts filled into it are translated too.
 */
export function translateText(catalog: Catalog, text: string, depth = 0): string {
  if (!text) return text;
  if (Object.hasOwn(catalog, text)) return catalog[text] || text;
  if (depth > 3) return text;
  // Reasons joined with "; " are separated first when each is recognized by itself. Otherwise a
  // wording that starts with a name could swallow the reasons before it into that name.
  if (text.includes('; ')) {
    const parts = text.split('; ');
    const done = parts.map((part) => translateText(catalog, part, depth + 1));
    if (done.every((part, i) => part !== parts[i] || Object.hasOwn(catalog, parts[i]!))) return done.join('; ');
  }
  for (const pattern of patterns(catalog)) {
    const match = pattern.expression.exec(text);
    if (!match) continue;
    const params = Object.fromEntries(pattern.names.map((name, i) => [name, translateText(catalog, match[i + 1]!, depth + 1)]));
    return translate(catalog, pattern.key, params);
  }
  // Several sentences or reasons joined together.
  for (const separator of ['; ', '. ', ', ']) {
    if (!text.includes(separator)) continue;
    const parts = text.split(separator === '. ' ? /(?<=\.) / : separator);
    // A comma list is only translated when every item is a known phrase, so people's words are left alone.
    if (separator === ', ' && !parts.every((part) => Object.hasOwn(catalog, part))) continue;
    if (parts.length < 2) continue;
    const done = parts.map((part) => translateText(catalog, part, depth + 1));
    if (done.some((part, i) => part !== parts[i])) return done.join(separator === '. ' ? ' ' : separator);
  }
  return text;
}
