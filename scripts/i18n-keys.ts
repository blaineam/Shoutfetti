// Finds every phrase that needs translating, in the three groups Shoutfetti uses:
//   ui      the app, including messages the server hands to it
//   public  what customers read: sign-up pages, automatic texts and emails
//   flyers  the wording on the built-in designs
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';

export const ROOT = resolve(import.meta.dirname, '..');
export const PAGES = ['ui', 'public', 'flyers'] as const;
export type Page = (typeof PAGES)[number];

const sources = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join(folder, f));

const LITERAL = /'((?:[^'\\\n]|\\.)*)'/.source;
const unescape = (text: string) => text.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));

function find(files: string[], before: string): Set<string> {
  const found = new Set<string>();
  const expression = new RegExp(`${before}\\s*${LITERAL}`, 'g');
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const match of text.matchAll(expression)) found.add(unescape(match[1]!));
  }
  return found;
}

export function collect(): Record<Page, string[]> {
  const app = [...sources('web/src'), ...sources('src/shared'), ...sources('src/server'), ...sources('edge')]
    .filter((f) => !f.endsWith(join('i18n', 'core.ts')));
  const ui = find(app.filter((f) => !f.startsWith(join('src', 'server'))), '(?<![\\w.])(?:t|msg)\\(');
  for (const key of find(app.filter((f) => f.startsWith(join('src', 'server'))), '(?<![\\w.])msg\\(')) ui.add(key);

  const server = sources('src/server');
  // Notes written straight into the database in English, and translated when shown.
  for (const file of server) {
    for (const match of readFileSync(join(ROOT, file), 'utf8').matchAll(/\b(?:reason|note) = '([A-Z][^'$]+)'/g)) ui.add(match[1]!);
  }
  const customer = find(server, '(?<![\\w.])tr\\([^\'()]*(?:\\([^()]*\\))?[^\'()]*,');
  // The public pages wrap tr() in a few short helpers.
  const pages = server.filter((f) => f.endsWith(join('texting', 'public.ts')) || f.endsWith('public-page.ts'));
  for (const before of ['(?<![\\w.])(?:paragraph|say|p|h|again)\\(', '(?<![\\w.])(?:line|button)\\(\\w+,', '(?<![\\w.])show\\(c,']) {
    for (const key of find(pages, before)) customer.add(key);
  }

  const flyers = new Set<string>();
  for (const template of flyerTemplates(DEFAULT_STYLE_KIT, 'en')) {
    for (const element of template.doc.elements) {
      if (element.type !== 'text') continue;
      for (const part of element.parts) {
        if (part.type === 'text') flyers.add(part.text);
        else if (part.type === 'field') flyers.add(part.fallback);
        else {
          flyers.add(`${part.before}{name}${part.after}`);
          flyers.add(part.otherwise);
        }
      }
    }
  }
  const tidy = (set: Set<string>) => [...set].filter((k) => /\p{L}/u.test(k)).sort();
  return { ui: tidy(ui), public: tidy(customer), flyers: tidy(flyers) };
}
