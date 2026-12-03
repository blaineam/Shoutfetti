// The plain pages people reach without signing in. No scripts; light and dark.
import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { fromAcceptHeader, isLanguage, type Language, LANGUAGES } from '../shared/i18n/core.ts';
import { tr } from './i18n.ts';

export const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const STYLE = `body{margin:0;background:#faf8ff;color:#1d1530;font:17px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
main{max-width:34rem;margin:0 auto;padding:1.5rem 1rem 3rem}h1{font-size:1.5rem;line-height:1.25}h2{font-size:1.1rem}
label{display:block;font-weight:600;margin-top:.9rem}input,select{display:block;width:100%;box-sizing:border-box;margin-top:.3rem;padding:.65rem;font:inherit;border:1px solid #cfc6e4;border-radius:9px;background:#fff;color:inherit}
.check{display:flex;gap:.7rem;align-items:flex-start;font-weight:400}.check input{width:1.3rem;height:1.3rem;margin:.25rem 0 0;flex:none}
button{margin-top:1.2rem;width:100%;padding:.8rem;font:inherit;font-weight:700;border:0;border-radius:10px;background:#6d28d9;color:#fff}button:disabled{opacity:.5}
.row{display:grid;grid-template-columns:2fr 1fr;gap:.6rem}.note{background:#f0eafd;border-radius:10px;padding:.8rem 1rem}.hp{position:absolute;left:-9999px}small,footer{color:#5d556f}footer{margin-top:2rem;font-size:.9rem}a{color:#5b21b6}:root{color-scheme:light dark}
@media (prefers-color-scheme:dark){body{background:#14101d;color:#f1edfa}input,select{background:#1e1829;border-color:#5a4f75}.note{background:#2a2140}small,footer{color:#b5adc9}a{color:#c4b5fd}button{background:#a78bfa;color:#180f2b}}`;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

/** The visitor's choice, then their browser's languages, then the business default. */
export function visitorLanguage(c: Context, fallback: Language): Language {
  const chosen = c.req.query('lang');
  if (isLanguage(chosen)) return chosen;
  const header = c.req.header('accept-language');
  if (!header) return fallback;
  const found = fromAcceptHeader(header);
  // "en" is also the answer when nothing matched, so check that English was really asked for.
  return found === 'en' && !/(^|,)\s*en\b/i.test(header) ? fallback : found;
}

export function page(c: Context, language: Language, title: string, body: string, status: 200 | 400 | 429 = 200, switchable = '') {
  c.header('Content-Security-Policy', `default-src 'none'; img-src 'self'; style-src 'sha256-${STYLE_HASH}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  // "same-origin", so the browser still says where the form came from.
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cache-Control', 'no-store');
  c.header('Content-Language', language);
  const link = (path: string, label: string) => `<a href="${path}?lang=${language}">${escape(label)}</a>`;
  const languages = switchable
    ? `<p>${Object.entries(LANGUAGES).map(([code, name]) => (code === language ? `<strong lang="${code}">${name}</strong>` : `<a href="${switchable}?lang=${code}" hreflang="${code}" lang="${code}">${name}</a>`)).join(' · ')}</p>`
    : '';
  return c.html(
    `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><link rel="icon" href="/icon.svg" type="image/svg+xml"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1>${body}<footer>${link('/terms', tr(language, 'Terms'))} · ${link('/privacy', tr(language, 'Privacy Policy'))}${languages}</footer></main></body></html>`,
    status,
  );
}
