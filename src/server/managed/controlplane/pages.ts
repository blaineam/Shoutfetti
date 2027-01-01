// The few pages the control plane serves itself. Server-rendered, no framework, one small script under the page's own address
// (so the content security policy allows no inline script). Every visible phrase goes through `t`, which uses the nine languages.
import { page, escapeHtml, translator } from '../chrome.ts';
import { msg } from '../../../shared/i18n/core.ts';
import { PAGE_JS_VERSION } from './assets.ts';

export { escapeHtml, translator };

/** The four steps of first-time getting started, so a person always knows where they are. `now` is 1 to 4. Not shown on a plain sign-in. */
export function steps(t: (k: string) => string, now: number, hidden = false): string {
  const names = [msg('Your email'), msg('Open the link'), msg('Choose a passphrase'), msg('Bring your data')];
  return `<ol class="steps" data-steps${hidden ? ' hidden' : ''} aria-label="${escapeHtml(t(msg('Getting started')))}">${names.map((n, i) => `<li class="${i + 1 < now ? 'done' : i + 1 === now ? 'now' : ''}"${i + 1 === now ? ' aria-current="step"' : ''}>${escapeHtml(t(n))}</li>`).join('')}</ol>`;
}

const SCRIPT = `<script src="/cp/page.js?v=${PAGE_JS_VERSION}"></script>`;

function shell(language: string, title: string, body: string, opts: { lead?: string; wide?: boolean } = {}): string {
  const t = translator(language);
  return page({
    language, title, lead: opts.lead, body, wide: opts.wide, scripts: SCRIPT,
    bodyAttrs: `data-offline="${escapeHtml(t(msg('Could not reach the service. Check your connection and try again.')))}" data-working="${escapeHtml(t(msg('Working…')))}"`,
  });
}

/** The optional-support note, as in docs/MANAGED-BILLING.md. Every place that asks for money carries it. */
export function supportNote(t: (k: string) => string): string {
  return `<p class="note">${escapeHtml(t(msg('Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update requires. Shoutfetti is made and kept up by one person as a hobby project, not a full-time job, alongside more than twenty-four other apps. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.')))}</p>`;
}

/** The terms checkbox's words, with the two documents as links (a new tab, so the form is not lost). The order of the words is each language's own. */
function accept(t: (k: string) => string): string {
  const link = (href: string, label: string) => `<a href="${href}" target="_blank" rel="noopener">${escapeHtml(t(label))}</a>`;
  const parts = t(msg('I accept the {terms} and the {privacy}.')).split(/(\{terms\}|\{privacy\})/);
  return parts.map((p) => p === '{terms}' ? link('/terms/', msg('terms')) : p === '{privacy}' ? link('/privacy/', msg('privacy notice')) : escapeHtml(p)).join('');
}

/** The form that sends an emailed link, and the panel that replaces it once the link is on its way (with the address, and a way back). */
function linkForm(t: (k: string) => string, fields: string, button: string): string {
  const e = (m: string) => escapeHtml(t(m));
  return `<form data-post="/cp/api/login" data-sent="${escapeHtml(t(msg('If {email} can sign in, a link is on its way. It works once and expires in 15 minutes.')))}">
${fields}<button type="submit">${e(button)}</button><div class="msg" role="status"></div></form>
<div class="sent" hidden role="status"><h2>${e(msg('Check your email'))}</h2><p data-sent-text></p><p class="note">${e(msg('Nothing yet? Check your spam folder, wait a minute, then try again.'))}</p><button type="button" class="plain" data-again>${e(msg('Use a different address'))}</button></div>`;
}

export function landing(language: string, signupOpen: boolean, legal = true): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  return shell(language, msg('A marketing desk for one-person businesses, run for you.'), `${steps(t, 1)}
<ul class="facts"><li>${e(msg('Your contacts, messages, flyers and posts in one private workspace.'))}</li>
<li>${e(msg('Locked with a passphrase only you know. While it is locked, nobody at the service can read it.'))}</li>
<li>${e(msg('Leave any time and take everything with you.'))}</li></ul>
${legal ? linkForm(t, `<label for="email">${e(msg('Your email address'))}</label><input id="email" name="email" type="email" autocomplete="email" required>
<label class="row"><input type="checkbox" name="acceptTerms" value="yes" required> <span>${accept(t)}</span></label>`, signupOpen ? msg('Email me a link') : msg('Email me a sign-in link')) : `<p class="msg" role="status">${e(msg('Sign-up opens soon. The terms and the privacy notice are being finished.'))}</p>`}
<div class="fine"><p class="note">${e(msg('If you lose both your passphrase and your recovery key, nobody can get your data back. That is the price of nobody else being able to read it.'))}</p>
<p class="note">${e(msg('Already have a workspace?'))} <a href="/signin">${e(msg('Sign in'))}</a></p>
<p class="note">${e(msg('This is not end-to-end encryption. While you are signed in and unlocked the service handles your data, so a person who runs it could in principle capture it then. Read what that means before you sign up.'))}</p></div>${supportNote(t)}`);
}

/** The sign-in page for people who already have a workspace: an address, no terms to accept again, and no getting-started steps. */
export function signin(language: string): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  return shell(language, msg('Sign in'), `${linkForm(t, `<input type="hidden" name="signin" value="yes"><label for="email">${e(msg('Your email address'))}</label><input id="email" name="email" type="email" autocomplete="email" required>`, msg('Email me a sign-in link'))}
<div class="fine"><p class="note">${e(msg('New here?'))} <a href="/join">${e(msg('Create a workspace'))}</a></p></div>`, { lead: msg('Enter your email address and we will send you a link that signs you in.') });
}

/**
 * The page an emailed link opens. The link's secret is in the part after the # (it never reaches a server log), so the page asks the
 * service who the link is for and how long it has left, shows that, and signs in only when the button is pressed: a mail scanner
 * that opens the link without a person cannot use it up. The getting-started steps appear only for a brand-new account.
 */
export function enter(language: string, purpose: 'customer' | 'admin' = 'customer'): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  const attr = (m: string) => escapeHtml(t(m));
  return shell(language, msg('Finish signing in'), `${purpose === 'customer' ? steps(t, 2, true) : ''}<div data-enter="${purpose === 'admin' ? '/cp/admin/api/redeem' : '/cp/api/redeem'}" data-peek="${purpose === 'admin' ? '/cp/admin/api/peek' : '/cp/api/peek'}" data-purpose="${purpose}"
 data-t-signin="${attr(msg('You asked to sign in as {email}. Press the button to finish.'))}" data-t-create="${attr(msg('You asked to create a workspace for {email}. Press the button to finish.'))}"
 data-t-expires="${attr(msg('This link works once and expires in {minutes} min.'))}" data-t-invalid="${attr(msg('That link has expired or was already used. Ask for a new one.'))}">
<p class="note" data-checking role="status">${e(msg('Checking your link…'))}</p>
<div data-ready hidden><p class="who" data-who></p><p data-what></p><p class="note">${e(msg('We ask for a press so email scanners cannot use your link up.'))}</p>
<button type="button" data-go>${e(msg('Finish signing in'))}</button><p class="note" data-expires></p><p class="note"><a href="/signin">${e(msg('Use a different address'))}</a></p></div>
<div data-invalid hidden><p class="warn" role="alert" data-invalid-text></p><p><a href="/signin"><strong>${e(msg('Get a new link'))}</strong></a></p></div>
<div data-pending hidden role="status"><h2>${e(msg('Waiting for approval'))}</h2><p>${e(msg('Your request is in. Every new account is approved by hand while we test the service. Nothing is available until yours is, and we cannot say how long that will take. We will email you when you are approved. You can close this page.'))}</p></div>
<div class="msg" role="status"></div></div>`, { lead: msg('You are one press away.') });
}

/** The operators' decision page. The link's token stays in the address fragment, so it is never sent by a GET or read by a mail scanner; only a press on a button decides. */
export function reviewPage(language: string): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  return shell(language, msg('Approve or decline a request'), `<div data-review data-t-who="${escapeHtml(t(msg('{email} asked to join Shoutfetti. Nothing happens until you press a button.')))}"
 data-t-approved="${escapeHtml(t(msg('Approved. They were emailed a sign-in link.')))}" data-t-declined="${escapeHtml(t(msg('Declined. They are not told.')))}" data-t-already="${escapeHtml(t(msg('That request was already decided.')))}" data-t-invalid="${escapeHtml(t(msg('That link has expired or was already used.')))}">
<p class="note" data-checking role="status">${e(msg('Checking your link…'))}</p>
<div data-ready hidden><p class="who" data-who></p><button type="button" data-approve>${e(msg('Approve'))}</button> <button type="button" class="plain" data-decline>${e(msg('Decline'))}</button></div>
<div data-done hidden role="status"><p data-done-text></p></div><div data-invalid hidden><p class="warn" role="alert" data-invalid-text></p></div>
<div class="msg" role="status"></div></div>`);
}

export function paused(language: string, why: 'plan' | 'suspended'): string {
  const t = translator(language);
  const text = why === 'plan'
    ? msg('Your workspace is waiting for a plan. Nothing has been lost. The operator will set one up.')
    : msg('This workspace is paused. Nothing has been deleted. Contact the operator.');
  return shell(language, msg('Shoutfetti is paused for this workspace'), `<p>${escapeHtml(t(text))}</p>
<p><a href="/cp/account">${escapeHtml(t(msg('Your account')))}</a></p>${supportNote(t)}`);
}

export function account(language: string, info: { email: string; workspace: string; status: string; plan: string | null;
  tokens?: Array<{ id: number; name: string; scopes: string | null; lastUsedAt: number | null; expiresAt: number | null }>; keeps?: boolean; mayKeep?: boolean }): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  const pass = (id: string) => `<label for="${id}">${e(msg('Your passphrase'))}</label><input id="${id}" name="passphrase" type="password" autocomplete="current-password">`;
  const choices = (now: string | null) => ([
    ['all', msg('All, only while unlocked')],
    ['read edit', msg('Prepare, also while locked')],
    ['read edit send', msg('Post too, also while locked')],
  ] as const).map(([value, label]) => `<option value="${value}"${(now ?? 'all') === value ? ' selected' : ''}>${e(label)}</option>`).join('');
  const day = (at: number) => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(at);
  const fill = (m: string, at: number) => escapeHtml(t(m).replace('{date}', day(at)));
  const none = `<option value="">${e(msg('No end date'))}</option>`;
  const until = [30, 90, 365].map((n) => `<option value="${n}">${escapeHtml(day(Date.now() + n * 86_400_000))}</option>`).join('');
  const ends = (x: { expiresAt: number | null }) => (x.expiresAt === null ? e(msg('No end date')) : fill(msg('Ends {date}'), x.expiresAt));
  const keep = info.keeps
    ? `<p class="msg ok">${e(msg('On. Posts, release campaigns, scheduled sends and access tokens carry on while you are away, also after a restart or an update. Your screens still ask for your passphrase.'))}</p>
<form data-post="/cp/api/keep-open/stop" data-then="/cp/account"><p class="note">${e(msg('Turning this off destroys the key the service holds.'))}</p><button class="plain" type="submit">${e(msg('Turn off'))}</button><div class="msg" role="status"></div></form>`
    : `<p>${e(msg('Let posts, release campaigns, scheduled sends and access tokens carry on while you are away, also after a restart or an update. Your screens still ask for your passphrase.'))}</p>
<p class="note">${e(msg('For this the service keeps a key that opens your workspace, apart from your data. Whoever controls the server could use it to read your workspace and post as you. You can turn it off at any time, and the key is then destroyed.'))}</p>
<form data-post="/cp/api/keep-open" data-then="/cp/account">${pass('k')}<button type="submit">${e(msg('Keep working while locked'))}</button><div class="msg" role="status"></div></form>`;
  const tokens = (info.tokens ?? []).map((x) => `<details><summary>${escapeHtml(x.name)}</summary>
<p class="note">${x.lastUsedAt === null ? e(msg('Not used yet')) : fill(msg('Last used {date}'), x.lastUsedAt)} · ${ends(x)}</p>
<form data-post="/cp/api/tokens/change" data-then="/cp/account"><input type="hidden" name="id" value="${x.id}"><label for="c${x.id}">${e(msg('What it may do'))}</label><select id="c${x.id}" name="can">${choices(x.scopes)}</select><label for="u${x.id}">${e(msg('Until'))}</label><select id="u${x.id}" name="days"><option value="keep">${ends(x)}</option>${until}${x.expiresAt === null ? '' : none}</select>${pass(`p${x.id}`)}<button type="submit">${e(msg('Save'))}</button><div class="msg" role="status"></div></form>
<form data-post="/cp/api/tokens/revoke" data-then="/cp/account"><input type="hidden" name="id" value="${x.id}"><button class="plain" type="submit">${e(msg('Withdraw this token'))}</button><div class="msg" role="status"></div></form></details>`).join('\n');
  return shell(language, msg('Your account'), `<p><strong>${escapeHtml(info.email)}</strong></p><p>${escapeHtml(info.workspace)} · ${escapeHtml(t(info.status === 'active' ? msg('Active') : msg('Paused')))} · ${escapeHtml(info.plan ?? t(msg('No plan yet')))}</p>
<p><a href="/">${escapeHtml(t(msg('Open Shoutfetti')))}</a></p>
${info.mayKeep ? `<p><a href="/cp/campaigns">${e(msg('Accounts for release campaigns'))}</a></p>` : ''}
${info.keeps || info.mayKeep ? `<h2>${e(msg('Keep working while locked'))}</h2>${keep}` : ''}
<h2>${escapeHtml(t(msg('Phone and desktop apps')))}</h2>${tokens}<form data-post="/cp/api/tokens" data-token><label for="n">${escapeHtml(t(msg('Name this device')))}</label><input id="n" name="name" type="text" maxlength="60" required>
<label for="can">${e(msg('What it may do'))}</label><select id="can" name="can">${choices(null)}</select><label for="until">${e(msg('Until'))}</label><select id="until" name="days">${until.replace('value="365"', 'value="365" selected')}${none}</select><p class="note">${e(msg('A token that works while locked takes your passphrase once. Without posting, it can see your workspace and bring things in, and your yes stays with you.'))}</p>${pass('np')}
<button type="submit">${escapeHtml(t(msg('Make an access token')))}</button><div class="msg" role="status"></div></form>
<h2>${escapeHtml(t(msg('Take your data with you')))}</h2><p>${escapeHtml(t(msg('Open Shoutfetti, then Settings, then Move to another instance, to download everything protected by a passphrase you choose.')))}</p>
<h2>${escapeHtml(t(msg('Delete this workspace')))}</h2><p>${escapeHtml(t(msg('This deletes everything and destroys its keys. It cannot be undone. Type your email address to confirm.')))}</p>
<form data-post="/cp/api/workspace/delete" data-ok="${escapeHtml(t(msg('Deleted.')))}" data-then="/"><input name="confirm" type="text" required autocomplete="off"><button type="submit">${escapeHtml(t(msg('Delete everything')))}</button><div class="msg" role="status"></div></form>
<form data-post="/cp/api/logout" data-then="/"><button class="plain" type="submit">${escapeHtml(t(msg('Sign out')))}</button></form>${supportNote(t)}`);
}

/** Where an owner connects the accounts their release campaigns go out on. Everything about them is asked for by the script, once the page is open. */
export function campaigns(language: string): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  const connect = (network: string, label: string, plain = false) => `<form data-post="/cp/api/line/connect" data-leave><input type="hidden" name="network" value="${network}"><button${plain ? ' class="plain"' : ''} type="submit">${e(label)}</button><div class="msg" role="status"></div></form>`;
  return shell(language, msg('Accounts for release campaigns'), `<div data-line data-t-again="${e(msg('Connect this account again.'))}" data-t-none="${e(msg('No accounts connected yet'))}">
<p class="note" data-checking role="status">${e(msg('Loading…'))}</p>
<div data-out hidden><p>${e(msg('Sign in first.'))}</p><p><a href="/signin"><strong>${e(msg('Sign in'))}</strong></a></p></div>
<div data-in hidden><p class="warn" role="alert" data-problem hidden></p><ul data-accounts></ul>
${connect('meta', msg('Connect Facebook and Instagram'))}
<p class="note">${e(msg('An Instagram account that is not linked to a Facebook Page is connected by itself.'))}</p>
${connect('instagram', msg('Connect Instagram'), true)}
<p class="note">${e(msg('Your passphrase is not needed here and your workspace stays locked. The service keeps these sign-ins so it can post for you.'))}</p>
<form data-post="/cp/api/line/forget" data-then="/cp/campaigns" data-added hidden><button class="plain" type="submit">${e(msg('Disconnect'))}</button><div class="msg" role="status"></div></form>
<p class="note"><a href="/cp/account">${e(msg('Your account'))}</a></p></div>
<div class="msg" role="status"></div></div>`, { lead: msg('Posts for a new release go out by themselves through these accounts, also while your workspace is locked.') });
}

/** `out`: ask for the emailed link. `add` and `use`: the passkey step that follows it. `in`: the operator's view. */
export function adminPage(language: string, stage: 'out' | 'add' | 'use' | 'in'): string {
  const t = translator(language);
  const e = (m: string) => escapeHtml(t(m));
  const add = `<form data-passkey="register"><label for="code">${e(msg('Enter the setup code shown where the Shoutfetti server was started.'))}</label><input id="code" name="code" type="text" autocomplete="off" required>
<button type="submit">${e(msg('Create passkey'))}</button><div class="msg" role="status"></div></form>`;
  if (stage === 'add') return shell(language, msg('Operator sign-in'), add);
  if (stage === 'use') {
    return shell(language, msg('Operator sign-in'), `<form data-passkey="login"><button type="submit">${e(msg('Sign in with a passkey'))}</button><div class="msg" role="status"></div></form>
<details><summary>${e(msg('Lost your passkey?'))}</summary>${add}</details>`);
  }
  if (stage === 'out') {
    return shell(language, msg('Operator sign-in'), `<form data-post="/cp/admin/api/login" data-ok="${escapeHtml(t(msg('If that address can sign in, a link is on its way. It works once and expires in 15 minutes.')))}">
<label for="email">${escapeHtml(t(msg('Your email address')))}</label><input id="email" name="email" type="email" required>
<button type="submit">${escapeHtml(t(msg('Email me a sign-in link')))}</button><div class="msg" role="status"></div></form>`);
  }
  return shell(language, msg('Workspaces'), `<p class="note">${escapeHtml(t(msg('This view shows who the customers are and how much they use. It cannot open anyone\'s content.')))}</p>
<div id="admin" data-admin data-labels="${escapeHtml(JSON.stringify({ Email: t(msg('Email')), Status: t(msg('Status')), Plan: t(msg('Plan')), Storage: t(msg('Storage')), Running: t(msg('Running')), Suspend: t(msg('Suspend')), Resume: t(msg('Resume')), Delete: t(msg('Delete')), Yes: t(msg('Yes')), No: t(msg('No')), Active: t(msg('Active')), Paused: t(msg('Paused')), Deleted: t(msg('Deleted')), Texting: t(msg('Texting')), TextingOff: t(msg('Turn texting off')), Uncomp: t(msg('Remove complimentary plan')), Revoke: t(msg('Revoke access')), Approve: t(msg('Approve')), Decline: t(msg('Decline')), Waiting: t(msg('Waiting')), Declined: t(msg('Declined')), Revoked: t(msg('Revoked')), NoRequests: t(msg('Nothing is waiting.')) }))}" data-revoke="${escapeHtml(t(msg('Why? A reason is required and is recorded. The workspace is paused and its sign-ins end. Nothing is deleted, and approving again brings it back.')))}" data-decline="${escapeHtml(t(msg('Why? A reason is required and is recorded. They are not told, and that address cannot ask again.')))}" data-uncomp="${escapeHtml(t(msg('Why? A reason is required and is recorded. The workspace goes back to the free trial. Nothing is deleted and it is not paused.')))}" data-reason="${escapeHtml(t(msg('Why? A reason is required and is recorded. This restarts the workspace and locks it until its owner unlocks it, and texting stays off for it.')))}" data-confirm="${escapeHtml(t(msg('Are you sure? Deleting destroys the workspace\'s keys and cannot be undone.')))}"></div><div class="msg" role="status"></div>
<h2>${escapeHtml(t(msg('Requests')))}</h2><div id="requests" data-requests></div>
<h2>${escapeHtml(t(msg('Plans and margin')))}</h2><div data-margin></div>
<form data-passkey="register"><button class="plain" type="submit">${e(msg('Add a passkey'))}</button><div class="msg" role="status"></div></form>
<h2>${escapeHtml(t(msg('Operator actions')))}</h2><div id="audit" data-audit></div>`, { wide: true });
}
