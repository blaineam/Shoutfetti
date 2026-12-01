// Rewrites i18n/<group>.en.json from the code, and lists what each language is missing.
// The files are laid out for Levi (see levi.config.mjs), which can fill the gaps.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANGUAGES } from '../src/shared/i18n/core.ts';
import { collect, PAGES, ROOT } from './i18n-keys.ts';

mkdirSync(join(ROOT, 'i18n'), { recursive: true });
const keys = collect();
for (const page of PAGES) {
  writeFileSync(join(ROOT, 'i18n', `${page}.en.json`), `${JSON.stringify(Object.fromEntries(keys[page].map((k) => [k, k])), null, 2)}\n`);
  const missing = Object.keys(LANGUAGES).filter((l) => l !== 'en').map((language) => {
    const path = join(ROOT, 'i18n', `${page}.${language}.json`);
    const have = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    return `${language} ${keys[page].filter((k) => !have[k]).length}`;
  });
  console.log(`${page}: ${keys[page].length} phrases. Missing: ${missing.join(', ')}`);
}
