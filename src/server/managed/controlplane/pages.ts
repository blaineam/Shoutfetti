// The few pages the control plane serves itself. Server-rendered, no framework, one small script under the page's own address
// (so the content security policy allows no inline script). Every visible phrase goes through `t`, which uses the nine languages.
import { catalog } from '../../i18n.ts';
import { isLanguage, type Language, msg, translate } from '../../../shared/i18n/core.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function translator(language: Language | string) {
  const lang: Language = isLanguage(language) ? language : 'en';
  return (key: string): string => translate(catalog('ui', lang), key);
}

/** The look is the app's own: the same violet, the same soft card, light and dark. */
export const STYLE = `:root{color-scheme:light dark;--bg:#f4f1fa;--card:#fff;--ink:#1d1830;--mute:#5d5675;--line:#d9d3ea;--accent:#6a3df0;--soft:#ece6ff;--ok:#0b6b43;--bad:#b3210a}
@media(prefers-color-scheme:dark){:root{--bg:#17142a;--card:#221e3b;--ink:#eeeaf8;--mute:#b6afd2;--line:#443f68;--soft:#2e2850;--ok:#6fe0ae;--bad:#ff9d85}}
*{box-sizing:border-box}body{font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;min-height:100vh;background:radial-gradient(60rem 30rem at 50% -8rem,var(--soft),var(--bg));color:var(--ink)}
main{max-width:34rem;margin:0 auto;padding:clamp(1.25rem,6vh,3.5rem) 1.25rem 3rem}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:700;font-size:1.15rem;margin-bottom:1.4rem}.brand i{width:1.7rem;height:1.7rem;border-radius:.55rem;background:linear-gradient(135deg,#8b63ff,#5a2fe0);display:inline-block}
.card{background:var(--card);border:1px solid var(--line);border-radius:1.1rem;padding:clamp(1.2rem,4vw,2rem);box-shadow:0 10px 40px #1d18301a}
h1{font-size:clamp(1.55rem,5vw,2rem);line-height:1.2;margin:0 0 .6rem}h2{font-size:1.1rem;margin:1.8rem 0 .3rem}p{margin:.6rem 0}a{color:var(--accent)}
label{display:block;margin:1rem 0 .3rem;font-weight:600}.row{display:flex;gap:.6rem;align-items:flex-start;font-weight:400}.row input{margin-top:.3rem;width:1.15rem;height:1.15rem;accent-color:var(--accent);flex:none}
input[type=email],input[type=text],input[type=password]{width:100%;padding:.75rem .85rem;border:1px solid var(--line);border-radius:.7rem;font:inherit;background:var(--card);color:var(--ink)}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
button{width:100%;min-height:3rem;margin-top:1.1rem;padding:.7rem 1.1rem;border:0;border-radius:.75rem;background:var(--accent);color:#fff;font:inherit;font-weight:650;cursor:pointer}button:disabled{opacity:.6;cursor:progress}
button.plain{width:auto;background:transparent;color:var(--accent);border:1px solid var(--accent);min-height:2.5rem;margin-top:.6rem}
.note{color:var(--mute);font-size:.92rem}.msg{margin-top:1rem;font-weight:600;min-height:1.4em}.msg.err{color:var(--bad)}.msg.ok{color:var(--ok);background:var(--soft);padding:.8rem 1rem;border-radius:.7rem}
.steps{display:flex;gap:.4rem;list-style:none;padding:0;margin:0 0 1.4rem;font-size:.8rem;color:var(--mute)}.steps li{flex:1;border-top:4px solid var(--line);padding-top:.35rem}.steps li.done{border-color:var(--accent);color:var(--ink)}.steps li.now{border-color:var(--accent);color:var(--ink);font-weight:700}
.facts{list-style:none;padding:0;margin:1.1rem 0}.facts li{padding:.45rem 0 .45rem 1.6rem;position:relative}.facts li:before{content:"";position:absolute;left:.2rem;top:.95rem;width:.6rem;height:.6rem;border-radius:50%;background:var(--accent)}
.fine{margin-top:1.4rem;border-top:1px solid var(--line);padding-top:1rem}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:.45rem;text-align:left;font-size:.9rem}
@media(prefers-reduced-motion:no-preference){button{transition:filter .15s}button:hover:not(:disabled){filter:brightness(1.08)}}`;

/** The same four steps on every page of getting started, so a person always knows where they are. `now` is 1 to 4. */
export function steps(t: (k: string) => string, now: number): string {
  const names = [msg('Your email'), msg('Open the link'), msg('Choose a passphrase'), msg('Bring your data')];
  return `<ol class="steps" aria-label="${escapeHtml(t(msg('Getting started')))}">${names.map((n, i) => `<li class="${i + 1 < now ? 'done' : i + 1 === now ? 'now' : ''}"${i + 1 === now ? ' aria-current="step"' : ''}>${escapeHtml(t(n))}</li>`).join('')}</ol>`;
}

function shell(language: string, title: string, body: string, wide = false): string {
  const lang = isLanguage(language) ? language : 'en';
  const t = translator(lang);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}${wide ? 'main{max-width:70rem}' : ''}</style></head><body data-offline="${escapeHtml(t(msg('Could not reach the service. Check your connection and try again.')))}" data-working="${escapeHtml(t(msg('Working…')))}"><main><div class="brand"><i aria-hidden="true"></i>Shoutfetti</div><div class="card">${body}</div></main><script src="/cp/page.js"></script></body></html>`;
}

/** The optional-support note, as in docs/MANAGED-BILLING.md. Every place that asks for money carries it. */
export function supportNote(t: (k: string) => string): string {
  return `<p class="note">${escapeHtml(t(msg('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')))}</p>`;
}

/** The terms checkbox's words, with the two documents as links (a new tab, so the form is not lost). The order of the words is each language's own. */
function accept(t: (k: string) => string): string {
  const link = (href: string, label: string) => `<a href="${href}" target="_blank" rel="noopener">${escapeHtml(t(label))}</a>`;
  const parts = t(msg('I accept the {terms} and the {privacy}.')).split(/(\{terms\}|\{privacy\})/);
  return parts.map((p) => p === '{terms}' ? link('/terms/', msg('terms')) : p === '{privacy}' ? link('/privacy/', msg('privacy notice')) : escapeHtml(p)).join('');
}

export function landing(language: string, signupOpen: boolean, legal = true): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  return shell(language, 'Shoutfetti', `${steps(t, 1)}<h1>${e(msg('A marketing desk for one-person businesses, run for you.'))}</h1>
<ul class="facts"><li>${e(msg('Your contacts, messages, flyers and posts in one private workspace.'))}</li>
<li>${e(msg('Locked with a passphrase only you know. While it is locked, nobody at the service can read it.'))}</li>
<li>${e(msg('Leave any time and take everything with you.'))}</li></ul>
${legal ? `<form data-post="/cp/api/login" data-ok="${escapeHtml(t(msg('Check your email. If that address can sign in, a link is on its way. It works once and expires in 15 minutes.')))}" data-hide-on-ok>
<label for="email">${e(msg('Your email address'))}</label><input id="email" name="email" type="email" autocomplete="email" required>
<label class="row"><input type="checkbox" name="acceptTerms" value="yes" required> <span>${accept(t)}</span></label>
<button type="submit">${e(signupOpen ? msg('Email me a link') : msg('Email me a sign-in link'))}</button><div class="msg" role="status"></div></form>` : `<p class="msg" role="status">${e(msg('Sign-up opens soon. The terms and the privacy notice are being finished.'))}</p>`}
<div class="fine"><p class="note">${e(msg('If you lose both your passphrase and your recovery key, nobody can get your data back. That is the price of nobody else being able to read it.'))}</p>
<p class="note">${e(msg('Already have a workspace?'))} <a href="/signin">${e(msg('Sign in'))}</a></p>
<p class="note">${e(msg('This is not end-to-end encryption. While you are signed in and unlocked the service handles your data, so a person who runs it could in principle capture it then. Read what that means before you sign up.'))}</p></div>${supportNote(t)}`);
}

/** The sign-in page for people who already have a workspace: an address, no terms to accept again. */
export function signin(language: string): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  return shell(language, 'Shoutfetti', `<h1>${e(msg('Sign in'))}</h1><p>${e(msg('Enter your email address and we will send you a link that signs you in.'))}</p>
<form data-post="/cp/api/login" data-ok="${escapeHtml(t(msg('Check your email. If that address can sign in, a link is on its way. It works once and expires in 15 minutes.')))}" data-hide-on-ok>
<input type="hidden" name="signin" value="yes"><label for="email">${e(msg('Your email address'))}</label><input id="email" name="email" type="email" autocomplete="email" required>
<button type="submit">${e(msg('Email me a sign-in link'))}</button><div class="msg" role="status"></div></form>
<div class="fine"><p class="note">${e(msg('New here?'))} <a href="/join">${e(msg('Create a workspace'))}</a></p></div>`);
}

export function enter(language: string): string {
  const t = translator(language);
  return shell(language, 'Shoutfetti', `${steps(t, 2)}<h1>${escapeHtml(t(msg('Sign in')))}</h1><div data-enter="/cp/api/redeem" data-purpose="customer">
<p>${escapeHtml(t(msg('Press the button to finish signing in on this device.')))}</p><button type="button">${escapeHtml(t(msg('Finish signing in')))}</button><div class="msg" role="status"></div></div>`);
}

export function paused(language: string, why: 'plan' | 'suspended'): string {
  const t = translator(language);
  const text = why === 'plan'
    ? msg('Your workspace is waiting for a plan. Nothing has been lost. The operator will set one up.')
    : msg('This workspace is paused. Nothing has been deleted. Contact the operator.');
  return shell(language, 'Shoutfetti', `<h1>${escapeHtml(t(msg('Shoutfetti is paused for this workspace')))}</h1><p>${escapeHtml(t(text))}</p>
<p><a href="/cp/account">${escapeHtml(t(msg('Your account')))}</a></p>${supportNote(t)}`);
}

export function account(language: string, info: { email: string; workspace: string; status: string; plan: string | null }): string {
  const t = translator(language);
  return shell(language, 'Shoutfetti', `<h1>${escapeHtml(t(msg('Your account')))}</h1>
<p><strong>${escapeHtml(info.email)}</strong></p><p>${escapeHtml(info.workspace)} · ${escapeHtml(t(info.status === 'active' ? msg('Active') : msg('Paused')))} · ${escapeHtml(info.plan ?? t(msg('No plan yet')))}</p>
<p><a href="/">${escapeHtml(t(msg('Open Shoutfetti')))}</a></p>
<h2>${escapeHtml(t(msg('Phone and desktop apps')))}</h2><form data-post="/cp/api/tokens" data-token><label for="n">${escapeHtml(t(msg('Name this device')))}</label><input id="n" name="name" type="text" maxlength="60" required>
<button type="submit">${escapeHtml(t(msg('Make an access token')))}</button><div class="msg" role="status"></div></form>
<h2>${escapeHtml(t(msg('Take your data with you')))}</h2><p>${escapeHtml(t(msg('Open Shoutfetti, then Settings, then Move to another instance, to download everything protected by a passphrase you choose.')))}</p>
<h2>${escapeHtml(t(msg('Delete this workspace')))}</h2><p>${escapeHtml(t(msg('This deletes everything and destroys its keys. It cannot be undone. Type your email address to confirm.')))}</p>
<form data-post="/cp/api/workspace/delete" data-ok="${escapeHtml(t(msg('Deleted.')))}" data-then="/"><input name="confirm" type="text" required autocomplete="off"><button type="submit">${escapeHtml(t(msg('Delete everything')))}</button><div class="msg" role="status"></div></form>
<form data-post="/cp/api/logout" data-then="/"><button class="plain" type="submit">${escapeHtml(t(msg('Sign out')))}</button></form>${supportNote(t)}`);
}

export function adminPage(language: string, signedIn: boolean): string {
  const t = translator(language);
  if (!signedIn) {
    return shell(language, 'Shoutfetti operator', `<h1>${escapeHtml(t(msg('Operator sign-in')))}</h1>
<form data-post="/cp/admin/api/login" data-ok="${escapeHtml(t(msg('If that address can sign in, a link is on its way. It works once and expires in 15 minutes.')))}">
<label for="email">${escapeHtml(t(msg('Your email address')))}</label><input id="email" name="email" type="email" required><input type="hidden" name="acceptTerms" value="yes">
<button type="submit">${escapeHtml(t(msg('Email me a sign-in link')))}</button><div class="msg" role="status"></div></form>`);
  }
  return shell(language, 'Shoutfetti operator', `<h1>${escapeHtml(t(msg('Workspaces')))}</h1>
<p class="note">${escapeHtml(t(msg('This view shows who the customers are and how much they use. It cannot open anyone\'s content.')))}</p>
<div id="admin" data-admin data-labels="${escapeHtml(JSON.stringify({ Email: t(msg('Email')), Status: t(msg('Status')), Plan: t(msg('Plan')), Storage: t(msg('Storage')), Running: t(msg('Running')), Suspend: t(msg('Suspend')), Resume: t(msg('Resume')), Delete: t(msg('Delete')), Yes: t(msg('Yes')), No: t(msg('No')), Active: t(msg('Active')), Paused: t(msg('Paused')), Deleted: t(msg('Deleted')) }))}" data-confirm="${escapeHtml(t(msg('Are you sure? Deleting destroys the workspace\'s keys and cannot be undone.')))}"></div><div class="msg" role="status"></div>
<h2>${escapeHtml(t(msg('Operator actions')))}</h2><div id="audit" data-audit></div>`, true);
}
