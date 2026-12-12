// The signed-in screens, drawn to static HTML and checked by script: settings navigation, the social accounts list, headings, contrast,
// touch targets and colors. Nothing here opens a browser, so it says nothing about how the screens look: it checks how they are built.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import type { SocialAccount, SocialStatus } from '../src/shared/social.ts';

const root = resolve(import.meta.dirname, '..');
// The bundle runs outside a browser: the few things the app reads at load time are stood in for.
const g = globalThis as unknown as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => undefined };
g.document ??= { documentElement: { lang: '', dataset: {} }, querySelectorAll: () => [] };
g.window ??= globalThis;
g.location ??= { reload: () => undefined, hash: '' };

type Entry = typeof import('./ui-entry.tsx');
let ui: Entry;
let dir = '';

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shoutfetti-ui-'));
  await build({
    root, configFile: false, logLevel: 'silent', plugins: [react()],
    build: { ssr: join(root, 'test/ui-entry.tsx'), outDir: dir, emptyOutDir: true, minify: false, rollupOptions: { output: { entryFileNames: 'entry.mjs', format: 'es' } } },
    ssr: { noExternal: true },
  });
  ui = (await import(pathToFileURL(join(dir, 'entry.mjs')).href)) as Entry;
});
test('cleanup', () => { rmSync(dir, { recursive: true, force: true }); });

const css = readFileSync(join(root, 'web/src/styles.css'), 'utf8');
const links = (html: string) => [...html.matchAll(/<a [^>]*href="(#\/settings\/[a-z]+)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1]!, m[2]!]);
const headings = (html: string) => [...html.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));

function noSkippedLevel(html: string, label: string) {
  const levels = headings(html);
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i]! - levels[i - 1]! <= 1, `${label}: h${levels[i - 1]} then h${levels[i]}`);
}

test('settings: a short, ordered list of sections, with the plan only in the hosted edition', () => {
  const own = links(ui.settings('account', false)).map(([href]) => href!.split('/').pop());
  assert.deepEqual(own, ['account', 'security', 'business', 'accounts', 'texting', 'email', 'data']);
  const hosted = links(ui.settings('account', true)).map(([href]) => href!.split('/').pop());
  assert.deepEqual(hosted, [...own, 'plan']);
  assert.match(ui.settings('plan', true), /settings-title">Plan and billing</);
  assert.doesNotMatch(ui.settings('plan', false), /settings-title">Plan and billing</, 'a self-hosted install has no plan screen');
});

test('settings: one current section, an unknown one falls back to Account, and the page has one h1', () => {
  for (const hosted of [false, true]) {
    for (const action of ['security', 'data', 'nonsense', '']) {
      const html = ui.settings(action, hosted);
      assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1, action);
      assert.equal(headings(html).filter((h) => h === 1).length, 1);
      noSkippedLevel(html, `settings/${action}`);
    }
  }
  assert.match(ui.settings('nonsense', false), /aria-current="page" href="#\/settings\/account"|href="#\/settings\/account"[^>]*aria-current="page"/);
});

test('settings: the section nav is a labelled navigation, not a second copy of the app menu', () => {
  const html = ui.settings('account', false);
  assert.match(html, /<nav class="settings-nav" aria-label="Settings sections">/);
});

const account = (over: Partial<SocialAccount>): SocialAccount => ({
  id: 1, name: 'Corner Bakery', accountType: 'facebook', platform: 'facebook', canPublish: true, needsReactivation: false, ...over,
});
function status(over: Partial<SocialStatus>): SocialStatus {
  const net = { appSaved: false, clientId: '', pages: false, connected: false, redirectUri: 'https://x.test/cb', problem: '', accounts: [] };
  return {
    connected: false, live: false, simulated: false, accounts: [], usage: null, problem: '', accountsAt: null, storageBytes: 0, slotLimit: 0, autoFill: false,
    meta: { appSaved: false, appId: '', connected: 0, redirectUri: '', problem: '', instagram: { appSaved: false, appId: '', connected: 0, redirectUri: '', problem: '' } },
    x: { accounts: [], appSaved: false, clientId: '', connected: false, username: '', redirectUri: '', problem: '' },
    networks: { linkedin: net, pinterest: { ...net }, threads: { ...net } },
    bluesky: { accounts: [], connected: false, problem: '' },
    haven: { connected: false, url: '', device: '', circles: 0, problem: '' },
    tiktok: { accounts: [], appSaved: false, clientKey: '', direct: false, drafts: false, connected: false, name: '', redirectUri: '', problem: '', canDirect: false, canDraft: false },
    youtube: { accounts: [], appSaved: false, clientId: '', connected: false, channel: '', redirectUri: '', problem: '', audited: false },
    ...over,
  } as SocialStatus;
}

test('social accounts: nothing connected shows one way forward, not a wall of forms', () => {
  const html = ui.accounts(status({}));
  assert.match(html, /No accounts connected yet/);
  assert.equal((html.match(/Connect an account<\/button>/g) ?? []).length, 1, 'one primary action');
  assert.doesNotMatch(html, /<form/, 'no network form until one is chosen');
  assert.doesNotMatch(html, /Client secret|App password|API token/);
  assert.doesNotMatch(html, /Social posting is/, 'no on/off switch with nothing to switch');
  noSkippedLevel(html, 'accounts empty');
});

test('social accounts: one list grouped by network, with a status on every account and the problem spelled out', () => {
  const html = ui.accounts(status({
    connected: true, live: true, accountsAt: Date.now(),
    accounts: [
      account({ id: 1, name: 'Corner Bakery', platform: 'facebook' }),
      account({ id: 2, name: 'cornerbakery', platform: 'instagram', needsReactivation: true }),
      account({ id: 3, name: 'Bakery on X', platform: 'x', source: 'x', canPublish: false }),
    ],
  }));
  assert.equal((html.match(/class="account-group"/g) ?? []).length, 3, 'one group per network');
  assert.equal((html.match(/class="badge warn">Needs attention/g) ?? []).length, 2);
  assert.equal((html.match(/class="badge good">Ready/g) ?? []).length, 1);
  assert.match(html, /Reconnect in SmartPost/, 'a SmartPost account says where to fix it');
  assert.match(html, /Cannot publish/);
  assert.match(html, /Accounts needing attention: 2/);
  assert.match(html, /Social posting is ON/);
  assert.equal((html.match(/Connect an account<\/button>/g) ?? []).length, 1, 'still one primary action');
  noSkippedLevel(html, 'accounts list');
});

test('a network whose developer app the service provides asks for a log in only', () => {
  const own = ui.xScreen(status({}));
  assert.match(own, /X client secret/);
  assert.match(own, /Save app details/);
  const shared = ui.xScreen(status({ x: { ...status({}).x, shared: true } }));
  assert.doesNotMatch(shared, /client secret|Save app details|<input/i);
  assert.match(shared, /nothing to set up/);
  assert.match(shared, /Log in with X/);
  assert.doesNotMatch(shared, /class="primary" disabled=""/, 'the log in button is usable at once');
});

test('hosted: no developer app form is ever shown, even before the service has the app set up', () => {
  const html = ui.xScreen(status({}), true);
  assert.doesNotMatch(html, /client secret|Save app details|<input/i);
  assert.doesNotMatch(html, /nothing to set up/, 'it does not claim an app that is not there');
  assert.match(html, /Log in with X/);
});

test('plan and billing: every state reads honestly, shows no fake buttons, and carries the optional-support note', () => {
  const screens = ui.planScreens();
  assert.deepEqual(Object.keys(screens), ['trial', 'active', 'grace', 'expired', 'refunded', 'store']);
  for (const [state, html] of Object.entries(screens)) {
    assert.match(html, /Paid features are completely optional/, state);
    assert.match(html, /Delete this workspace/, state);
    assert.doesNotMatch(html, /<button/, `${state}: nothing to press while billing is closed`);
    noSkippedLevel(`<h1>x</h1>${html}`, state);
  }
  assert.match(screens.trial!, /Your trial ends/);
  assert.match(screens.active!, /Your plan renews/);
  assert.match(screens.active!, /<progress max="314572800" value="125829120"|<progress max="300" value="120"/);
  assert.match(screens.grace!, /did not go through/);
  assert.match(screens.expired!, /nothing is deleted/);
  assert.match(screens.refunded!, /refunded/);
  assert.match(screens.store!, /managed in the App Store/);
  assert.doesNotMatch(screens.store!, /Cancel at the end of the period|Change plan/, 'a store plan is changed in the store');
  assert.match(screens.active!, /Available when billing opens\./);
});

test('plan and billing: when billing is open only the allowed actions are buttons', () => {
  const html = ui.planOpen();
  assert.match(html, /Manage subscription<\/button>/);
  assert.doesNotMatch(html, /Cancel at the end of the period|Resume plan|Change plan/, 'changes happen in the provider portal');
  assert.doesNotMatch(html, /Starter, \$6\.99 a month/, 'plan buttons are only for a first checkout');
  assert.match(html, /X allowance/);
  assert.match(html, /A post with a link counts as 14\./);
  assert.doesNotMatch(html, /Available when billing opens/);
  assert.match(ui.planStore(), /Manage in the App Store/);
  assert.match(ui.planOver(), /over this plan’s storage; uploads are paused/);
  assert.match(ui.planFirst(), /Starter, \$6\.99 a month<\/button>/);
  assert.doesNotMatch(ui.planFirst(), /Manage subscription/);
  const comp = ui.planComp();
  assert.doesNotMatch(comp, /<button/, 'a plan with nothing to pay has no buttons');
  assert.match(comp, /nothing to pay/);
});

test('social accounts: the limits and move tools are folded away until asked for', () => {
  const html = ui.accounts(status({ connected: true, accounts: [account({})], slotLimit: 0 }));
  const details = html.match(/<details class="card advanced"[^>]*>/);
  assert.ok(details, 'an Advanced section exists');
  assert.doesNotMatch(details![0], / open/, 'and it starts closed');
  assert.match(html, /Room in SmartPost/);
});

test('shared pieces: empty state, section, steps, save bar and connect frame', () => {
  const p = ui.pieces();
  assert.match(p.empty!, /class="empty"><svg[^>]*aria-hidden="true"/);
  assert.match(p.section!, /class="card section danger-zone" id="x" aria-labelledby="x-title"/);
  assert.match(p.steps!, /class="done"/);
  assert.equal((p.steps!.match(/aria-current="step"/g) ?? []).length, 1, 'exactly one current step');
  assert.match(p.steps!, /<li class="current" aria-current="step"><span class="step-dot" aria-hidden="true">2</);
  assert.match(p.saveClean!, /<button class="primary" disabled="">Save/);
  assert.match(p.saveDirty!, /Discard changes/);
  assert.match(p.saveDirty!, /You have changes that are not saved\./);
  assert.match(p.shell!, /class="notice bad" role="alert"/);
  assert.match(p.shell!, /Fix the details below and try again/, 'a problem says what to do next');
});

// ---- Colors, contrast and touch targets, from the stylesheet itself ----

const block = (selector: string) => {
  const found = css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g'));
  return [...found].map((m) => m[1]).join(' ');
};
function vars(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const light = vars(block(':root'));
const dark = vars(block(":root[data-theme='dark']"));
const hex = (c: string) => {
  const full = c.length === 4 ? `#${[...c.slice(1)].map((d) => d + d).join('')}` : c;
  return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16));
};
const luminance = (c: string) => {
  const [r, g, b] = hex(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
const hue = (c: string) => {
  const [r, g, b] = hex(c).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return { h: 0, s: 0 };
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l = (max + min) / 2;
  return { h: (h * 60 + 360) % 360, s: d / (1 - Math.abs(2 * l - 1)) };
};

test('contrast: every text and background pair the screens use reads at 4.5:1, light and dark', () => {
  const pairs: Array<[string, string]> = [
    ['ink', 'card'], ['ink', 'bg'], ['muted', 'card'], ['muted', 'bg'], ['muted', 'soft'], ['accent', 'card'], ['accent', 'soft'],
    ['accent-ink', 'accent'], ['accent-ink', 'accent-2'], ['good', 'good-bg'], ['warn', 'warn-bg'], ['bad', 'bad-bg'], ['bad', 'card'], ['muted', 'card-2'],
  ];
  for (const [name, set] of [['light', light], ['dark', dark]] as const) {
    for (const [fg, bg] of pairs) {
      const value = ratio(set[fg]!, set[bg]!);
      assert.ok(value >= 4.5, `${name}: ${fg} on ${bg} is ${value.toFixed(2)}:1`);
    }
  }
});

test('colors: nothing in the stylesheet is yellow, gold or amber, and warnings are orange-red', () => {
  const offenders = [...new Set(css.match(/#[0-9a-fA-F]{6}\b/g) ?? [])].filter((c) => { const { h, s } = hue(c); return h >= 38 && h <= 68 && s > 0.35; });
  assert.deepEqual(offenders, [], 'yellow, gold or amber colors found');
  for (const set of [light, dark]) for (const name of ['warn', 'warn-bg']) assert.ok(hue(set[name]!).h < 30, `${name} should lean orange-red`);
});

test('touch targets and focus: buttons, fields and navigation are at least 44px, and focus is visible', () => {
  assert.match(block('button, .button'), /min-height:\s*44px/);
  assert.match(css, /input:not\(\[type='checkbox'\], \[type='radio'\], \[type='range'\]\), select \{ min-height: 44px; \}/);
  assert.match(block('.settings-nav a'), /min-height:\s*44px/);
  assert.match(block('label.check'), /min-height:\s*44px/);
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--accent\)/);
});

test('phones: settings become tabs along the top, and the save bar clears the bottom menu', () => {
  assert.match(css, /@media \(max-width: 799px\) \{[^@]*\.settings \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.settings-nav \{[^}]*overflow-x: auto/);
  assert.match(css, /\.save-bar \{ bottom: calc\(4\.6rem/);
  assert.match(block('.connect'), /overflow-wrap: anywhere/);
});
