// Server-side translation, for pages customers see and messages sent to them.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Catalog, type Language, type Params, translate } from '../shared/i18n/core.ts';

const folder = resolve(import.meta.dirname, '../../i18n');
const cache = new Map<string, Catalog>();

export function catalog(page: 'ui' | 'public' | 'flyers', language: Language): Catalog {
  const name = `${page}.${language}.json`;
  let found = cache.get(name);
  if (!found) {
    const path = join(folder, name);
    found = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Catalog) : {};
    cache.set(name, found);
  }
  return found;
}

/** Text a customer reads, in their language. */
export const tr = (language: Language, key: string, params?: Params): string => translate(catalog('public', language), key, params);

/** Wording on the built-in flyer designs. */
export const trFlyer = (language: Language, key: string): string => translate(catalog('flyers', language), key);

/** A phrase from the app itself, in a given language. */
export const trUi = (language: Language, key: string): string => translate(catalog('ui', language), key);
