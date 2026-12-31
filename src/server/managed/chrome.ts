// The look of every page the hosted service serves itself (sign-up, sign-in, the emailed-link page, the account page, and the
// workspace's passphrase and recovery pages). It copies the marketing site's own tokens and shapes (the dark purple hero, the glass
// bar on top, the cards, the purple button, the footer with the legal links) so the funnel and the app read as one product. The marketing
// site's stylesheet is not linked: these pages must keep working if the site's files change, and they are served by two different processes.
import { isLanguage, type Language, msg, translate } from '../../shared/i18n/core.ts';
import { catalog } from '../i18n.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const CHROME_CSS = `:root{color-scheme:light dark;--paper:#f6f2fd;--card:#fff;--ink:#1d1530;--body:#2c2540;--mute:#5e5578;--line:rgba(36,16,79,.14);--accent:#6d28d9;--accent-ink:#6d28d9;--soft:#ece6ff;--ok:#0b6b43;--bad:#b3210a;--btn:linear-gradient(90deg,#6d28d9,#a21caf);--ring:#a78bfa;--shadow:0 24px 60px rgba(36,16,79,.18),0 4px 12px rgba(36,16,79,.08)}
@media(prefers-color-scheme:dark){:root{--paper:#0e0a1a;--card:#1b1430;--ink:#f6f3ff;--body:#dcd5ee;--mute:#aaa0c4;--line:rgba(214,200,255,.16);--accent-ink:#c4b5fd;--soft:#2a2150;--ok:#6fe0ae;--bad:#ff9d85;--shadow:0 24px 60px rgba(0,0,0,.5)}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--paper);color:var(--body);font:16px/1.6 system-ui,-apple-system,"SF Pro Text","Segoe UI",sans-serif}
.skip{position:absolute;left:-999px;top:0;z-index:50;padding:.6rem 1rem;background:#fff;color:#24104f;border-radius:0 0 8px 0}.skip:focus{left:0}
.hero{background:radial-gradient(ellipse 60% 45% at 50% 100%,rgba(232,121,249,.16),transparent 70%),radial-gradient(ellipse 45% 40% at 88% 4%,rgba(167,139,250,.30),transparent 70%),linear-gradient(180deg,#120726 0%,#24104f 58%,#351a78 100%);color:#f6f2ff;padding-bottom:5.2rem}
.bar-top{display:flex;align-items:center;gap:.4rem 1.2rem;flex-wrap:wrap;max-width:70rem;margin:0 auto;padding:1rem 1.25rem}
.brand{display:flex;align-items:center;gap:.6rem;color:#f6f2ff;font-weight:700;font-size:1.15rem;text-decoration:none;margin-right:auto}.brand svg{width:2rem;height:2rem;border-radius:.55rem;flex:none}
.links-top{display:flex;align-items:center;gap:.2rem .5rem;list-style:none;margin:0;padding:0;flex-wrap:wrap}
.links-top a{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 .7rem;color:#d6c8ff;text-decoration:none;border-radius:.6rem;font-weight:550;font-size:.95rem}.links-top a:hover{color:#fff}
.links-top a.join{background:var(--btn);color:#fff;padding:0 1.1rem;border-radius:999px;box-shadow:0 0 0 1px rgba(255,255,255,.3)}
@media(max-width:44rem){.links-top .opt{display:none}}
.intro{max-width:42rem;margin:0 auto;padding:clamp(1.2rem,4vw,2.6rem) 1.25rem 0;text-align:center}
.eyebrow{margin:0 0 .6rem;font-size:.8rem;font-weight:650;letter-spacing:.1em;text-transform:uppercase;color:rgba(196,181,253,.95)}
h1{font-size:clamp(1.8rem,5.4vw,2.7rem);line-height:1.15;margin:0;color:#fff;letter-spacing:-.01em;text-wrap:balance}
.lede{margin:.9rem auto 0;max-width:34rem;font-size:1.06rem;color:#d6c8ff}
main{flex:1;width:100%;max-width:34rem;margin:-3.4rem auto 0;padding:0 1.25rem 3rem;position:relative}
main.wide{max-width:70rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:1.2rem;padding:clamp(1.3rem,4.5vw,2.2rem);box-shadow:var(--shadow)}
h2{font-size:1.15rem;line-height:1.3;margin:1.8rem 0 .3rem;color:var(--ink)}.card>h2:first-child{margin-top:0}p{margin:.7rem 0}a{color:var(--accent-ink)}strong{color:var(--ink)}
label{display:block;margin:1.1rem 0 .35rem;font-weight:600;color:var(--ink);font-size:.95rem}.row{display:flex;gap:.7rem;align-items:flex-start;font-weight:400}.row input,.check input{margin-top:.25rem;width:1.3rem;height:1.3rem;accent-color:var(--accent);flex:none}.check{display:flex;gap:.7rem;align-items:flex-start;font-weight:400}
input[type=email],input[type=text],input[type=password],select{display:block;width:100%;min-height:3rem;margin-top:.3rem;padding:.7rem .9rem;border:1px solid var(--line);border-radius:.75rem;font:inherit;background:var(--paper);color:var(--ink)}
input:focus-visible,button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--ring);outline-offset:2px}
button{display:flex;align-items:center;justify-content:center;width:100%;min-height:3rem;margin-top:1.2rem;padding:.7rem 1.2rem;border:0;border-radius:999px;background:var(--btn);color:#fff;font:inherit;font-weight:650;cursor:pointer}
button:disabled{opacity:.7;cursor:progress}button.plain{width:auto;background:transparent;color:var(--accent-ink);border:1px solid var(--accent-ink);min-height:2.75rem;margin-top:.7rem;padding:.5rem 1.2rem}
button[aria-busy=true]::before{content:"";width:1em;height:1em;margin-right:.6em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;flex:none;animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){button[aria-busy=true]::before{animation:none}}
@media(prefers-reduced-motion:no-preference){button{transition:filter .15s,transform .15s}button:hover:not(:disabled){filter:brightness(1.1)}}
.note{color:var(--mute);font-size:.92rem}.msg{margin-top:1rem;font-weight:600;min-height:1.4em}.msg.err{color:var(--bad)}.msg.ok{color:var(--ok);background:var(--soft);padding:.8rem 1rem;border-radius:.7rem}
.err{color:var(--bad);min-height:1.3em;font-size:.92rem;font-weight:600}.hint{margin:.3rem 0 0;font-size:.85rem;color:var(--mute)}.links{font-size:.9rem;text-align:center}
.warn{background:rgba(179,33,10,.1);color:var(--bad);padding:.7rem .9rem;border-radius:.7rem;font-size:.92rem}
.steps{display:flex;gap:.4rem;list-style:none;padding:0;margin:0 0 1.4rem;font-size:.78rem;color:var(--mute)}.steps li{flex:1;border-top:4px solid var(--line);padding-top:.35rem}.steps li.done,.steps li.now{border-color:var(--accent);color:var(--ink)}.steps li.now{font-weight:700}
.facts{list-style:none;padding:0;margin:1.1rem 0}.facts li{padding:.4rem 0 .4rem 1.7rem;position:relative}.facts li:before{content:"";position:absolute;left:.25rem;top:.95rem;width:.6rem;height:.6rem;border-radius:50%;background:var(--accent)}
.fine{margin-top:1.5rem;border-top:1px solid var(--line);padding-top:1rem}.who{margin:.2rem 0 1rem;padding:.9rem 1rem;border-radius:.8rem;background:var(--soft);color:var(--ink);font-weight:650;overflow-wrap:anywhere}
.sent h2{margin-top:0}.sent[hidden],[hidden]{display:none!important}
.bar{height:.6rem;background:var(--line);border-radius:1rem;overflow:hidden}.bar div{height:100%;width:0;background:var(--accent);transition:width .4s}
pre{font-size:1.1rem;line-height:1.6;white-space:pre-wrap;word-break:break-all;background:var(--soft);color:var(--ink);padding:1rem;border-radius:.7rem;user-select:all;border:1px dashed var(--accent)}
#nojs{visibility:hidden;margin:0;height:0;overflow:hidden}body:not([data-ready]) #nojs{animation:nojs 0s 4s forwards}@keyframes nojs{to{visibility:visible;height:auto;margin:.6rem 0}}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:.5rem;text-align:left;font-size:.9rem}
footer{border-top:1px solid var(--line);padding:1.6rem 1.25rem 2.2rem;text-align:center;font-size:.9rem;color:var(--mute)}footer nav{display:flex;flex-wrap:wrap;justify-content:center;gap:.2rem 1.2rem}footer a{display:inline-flex;align-items:center;min-height:2.75rem;color:var(--accent-ink)}footer p{margin:.2rem 0 0}`;

const ICON = '<svg viewBox="0 0 180 180" aria-hidden="true"><rect width="180" height="180" fill="#6d28d9"/><path d="M38 76 L104 48 V132 L38 104 Z" fill="#fff"/><rect x="104" y="44" width="12" height="92" rx="6" fill="#fff"/><rect x="54" y="106" width="18" height="34" rx="8" fill="#fff" transform="rotate(-10 63 123)"/><rect x="130" y="50" width="22" height="9" rx="3" fill="#c4b5fd" transform="rotate(-32 141 54)"/><circle cx="149" cy="90" r="7" fill="#f472b6"/><rect x="130" y="119" width="22" height="9" rx="3" fill="#34d399" transform="rotate(32 141 123)"/><circle cx="132" cy="26" r="5" fill="#38bdf8"/><circle cx="134" cy="155" r="5" fill="#c4b5fd"/></svg>';

export function translator(language: Language | string) {
  const lang: Language = isLanguage(language) ? language : 'en';
  return (key: string): string => translate(catalog('ui', lang), key);
}

/** One complete page in the shared look. `bodyAttrs` and `scripts` are the caller's own (already escaped / trusted markup). */
export function page(o: { language: string; title: string; lead?: string; body: string; wide?: boolean; bodyAttrs?: string; scripts: string; extraCss?: string }): string {
  const lang = isLanguage(o.language) ? o.language : 'en';
  const t = translator(lang);
  const e = (key: string) => escapeHtml(t(key));
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#24104f"><title>${escapeHtml(t(o.title))} · Shoutfetti</title><style>${CHROME_CSS}${o.extraCss ?? ''}</style></head>
<body${o.bodyAttrs ? ` ${o.bodyAttrs}` : ''}><a class="skip" href="#main">${e(msg('Skip to content'))}</a>
<header class="hero"><div class="bar-top"><a class="brand" href="/" aria-label="Shoutfetti">${ICON}<span>Shoutfetti</span></a>
<ul class="links-top"><li class="opt"><a href="/features/">${e(msg('Features'))}</a></li><li class="opt"><a href="/pricing/">${e(msg('Pricing'))}</a></li><li class="opt"><a href="/faq/">${e(msg('FAQ'))}</a></li><li><a href="/signin">${e(msg('Sign in'))}</a></li><li><a class="join" href="/join">${e(msg('Join'))}</a></li></ul></div>
<div class="intro"><p class="eyebrow">Shoutfetti · ${escapeHtml(t(msg('Hosted edition')))}</p><h1>${escapeHtml(t(o.title))}</h1>${o.lead ? `<p class="lede">${escapeHtml(t(o.lead))}</p>` : ''}</div></header>
<main id="main"${o.wide ? ' class="wide"' : ''}><div class="card">${o.body}</div></main>
<footer><nav aria-label="${e(msg('Legal'))}"><a href="/privacy/">${e(msg('Privacy'))}</a><a href="/terms/">${e(msg('Terms'))}</a><a href="/pricing/">${e(msg('Pricing'))}</a><a href="https://wemiller.com/support/" rel="noopener">${e(msg('Support'))}</a></nav><p>© 2026 Blaine Miller</p></footer>
${o.scripts}</body></html>`;
}
