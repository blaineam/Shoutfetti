// Builds an email. The preview and the real message come from here, so they match.
import { emailSettings } from './settings.ts';
import type { DB } from '../db.ts';
import type { Language } from '../../shared/i18n/core.ts';
import { tr } from '../i18n.ts';
import { getSettings, languageFor } from '../settings.ts';

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Escapes text and makes plain web addresses clickable. */
function linked(text: string): string {
  return text.split(/(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g)
    .map((part, i) => (i % 2 ? `<a href="${escape(part)}">${escape(part)}</a>` : escape(part)))
    .join('');
}

export interface Picture {
  /** "cid:..." in a real message, or a data address in a preview. */
  src: string;
  /** What the picture says, for people who cannot see it. */
  alt: string;
}

export interface Composed {
  subject: string;
  text: string;
  html: string;
}

export function footerLines(db: DB, language: Language): string[] {
  const { businessName } = getSettings(db);
  const { postalAddress } = emailSettings(db);
  return [
    tr(language, 'This is a promotional email from {business}.', { business: businessName }),
    tr(language, 'You are getting it because you asked to receive email from us.'),
    postalAddress,
  ].filter(Boolean);
}

const STYLE = `body{margin:0;padding:0;background:#f4f2f8;color:#1d1530;font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}
.card{max-width:560px;margin:0 auto;padding:24px 20px;background:#ffffff}img{display:block;width:100%;height:auto;border-radius:10px;margin:0 0 18px}
p{margin:0 0 14px}a{color:#5b21b6}.foot{margin-top:24px;padding-top:14px;border-top:1px solid #ddd6ec;color:#5d556f;font-size:13px}
@media (prefers-color-scheme:dark){body{background:#14101d !important;color:#f1edfa !important}.card{background:#1e1829 !important}a{color:#c4b5fd !important}.foot{color:#b5adc9 !important;border-color:#3d3452 !important}}`;

function page(language: Language, title: string, inner: string, forceScheme?: 'light' | 'dark'): string {
  // A preview can show either appearance whatever the device is set to.
  const style = forceScheme === 'dark' ? STYLE.replace('(prefers-color-scheme:dark)', 'all')
    : forceScheme === 'light' ? STYLE.replace('(prefers-color-scheme:dark)', 'not all') : STYLE;
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escape(title)}</title><style>${style}</style></head><body><div class="card">${inner}</div></body></html>`;
}

const paragraphs = (text: string) =>
  text.split(/\n{2,}/).filter(Boolean).map((p) => `<p>${linked(p).replaceAll('\n', '<br>')}</p>`).join('');

export function composeCampaign(
  db: DB, message: { subject: string; body: string }, unsubscribeUrl: string, picture?: Picture, scheme?: 'light' | 'dark',
  language: Language = languageFor(db),
): Composed {
  const footer = footerLines(db, language);
  const unsubscribe = tr(language, 'Unsubscribe');
  const described = picture?.alt ? `\n\n[${tr(language, 'Picture: {description}', { description: picture.alt })}]` : '';
  const text = `${message.body}${described}\n\n--\n${footer.join('\n')}\n${unsubscribe}: ${unsubscribeUrl}\n`;
  const image = picture ? `<img src="${escape(picture.src)}" alt="${escape(picture.alt)}" width="520">` : '';
  const html = page(language, message.subject,
    `${image}${paragraphs(message.body)}<div class="foot">${footer.map(escape).join('<br>')}<br><a href="${escape(unsubscribeUrl)}">${escape(unsubscribe)}</a></div>`,
    scheme);
  return { subject: message.subject, text, html };
}

/** The "please confirm" message after someone fills in the sign-up form. It advertises nothing. */
export function composeConfirmation(db: DB, confirmUrl: string, language: Language = languageFor(db)): Composed {
  const { businessName: business } = getSettings(db);
  const { postalAddress } = emailSettings(db);
  const subject = tr(language, 'Please confirm your email for {business}', { business });
  const ask = tr(language, 'Someone, hopefully you, asked for news and offers from {business} at this address.', { business });
  const how = tr(language, 'To confirm, open this link and press Confirm:');
  const ignore = tr(language, 'If this was not you, ignore this email. Nothing more will be sent.');
  return {
    subject,
    text: `${ask}\n\n${how}\n${confirmUrl}\n\n${ignore}\n\n${postalAddress}\n`,
    html: page(language, subject,
      `<p>${escape(ask)}</p><p><a href="${escape(confirmUrl)}">${escape(tr(language, 'Confirm my email'))}</a></p><p>${escape(ignore)}</p><div class="foot">${escape(postalAddress)}</div>`),
  };
}
