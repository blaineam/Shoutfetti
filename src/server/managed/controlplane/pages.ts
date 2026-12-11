// The few pages the control plane serves itself. Server-rendered, no framework, one small script under the page's own address
// (so the content security policy allows no inline script). Every visible phrase goes through `t`, which uses the nine languages.
import { catalog } from '../../i18n.ts';
import { isLanguage, type Language, msg, translate } from '../../../shared/i18n/core.ts';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function translator(language: Language | string) {
  const lang: Language = isLanguage(language) ? language : 'en';
  return (key: string): string => translate(catalog('ui', lang), key);
}

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#faf7f5;color:#241f2b}main{max-width:34rem;margin:8vh auto;padding:0 1.25rem}
h1{font-size:1.7rem;margin:0 0 .5rem}p{margin:.6rem 0}label{display:block;margin:.8rem 0 .2rem;font-weight:600}input[type=email],input[type=text]{width:100%;box-sizing:border-box;padding:.65rem;border:1px solid #9a8fa6;border-radius:.5rem;font:inherit}
button{margin-top:1rem;padding:.7rem 1.1rem;border:0;border-radius:.5rem;background:#5b2a86;color:#fff;font:inherit;font-weight:600;cursor:pointer}button.plain{background:#fff;color:#5b2a86;border:1px solid #5b2a86}
.note{color:#4d4458;font-size:.92rem}.msg{margin-top:1rem;font-weight:600}.row{display:flex;gap:.5rem;align-items:center}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.4rem;text-align:left;font-size:.9rem}`;

function shell(language: string, title: string, body: string, wide = false): string {
  const lang = isLanguage(language) ? language : 'en';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}${wide ? 'main{max-width:70rem}' : ''}</style></head><body><main>${body}</main><script src="/cp/page.js"></script></body></html>`;
}

/** The optional-support note, as in docs/MANAGED-BILLING.md. Every place that asks for money carries it. */
export function supportNote(t: (k: string) => string): string {
  return `<p class="note">${escapeHtml(t(msg('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')))}</p>`;
}

export function landing(language: string, signupOpen: boolean): string {
  const t = translator(language);
  return shell(language, 'Shoutfetti', `<h1>Shoutfetti</h1>
<p>${escapeHtml(t(msg('A marketing desk for one-person businesses, run for you.')))}</p>
<form data-post="/cp/api/login" data-ok="${escapeHtml(t(msg('If that address can sign in, a link is on its way. It works once and expires in 15 minutes.')))}">
<label for="email">${escapeHtml(t(msg('Your email address')))}</label><input id="email" name="email" type="email" autocomplete="email" required>
<label class="row"><input type="checkbox" name="acceptTerms" value="yes" required> <span>${escapeHtml(t(msg('I accept the terms and the privacy notice.')))}</span></label>
<button type="submit">${escapeHtml(signupOpen ? t(msg('Email me a link')) : t(msg('Email me a sign-in link')))}</button><div class="msg" role="status"></div></form>
<p class="note">${escapeHtml(t(msg('The service holds the keys to your data while it runs, so we can technically read it. This is not end-to-end encryption. Read what that means before you sign up.')))}</p>
<p class="note">${escapeHtml(t(msg('You can leave at any time and take your data with you.')))}</p>${supportNote(t)}`);
}

export function enter(language: string): string {
  const t = translator(language);
  return shell(language, 'Shoutfetti', `<h1>${escapeHtml(t(msg('Sign in')))}</h1><div data-enter="/cp/api/redeem" data-purpose="customer">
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
