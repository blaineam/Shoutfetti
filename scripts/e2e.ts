// Drives the built app in headless Chrome with a virtual passkey device, plus the real CLI.
// Uses a throwaway data folder and made-up contacts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import sharp from 'sharp';
import { isOpen } from '../src/server/texting/window.ts';
import { lowContrast } from './contrast.ts';
import { FAKE_MAIL, startFakeSmtp } from './fake-smtp.ts';
import { FAKE_META, startFakeMeta } from './fake-meta.ts';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from './fake-smartpost.ts';
import { FAKE_TT, startFakeTikTok } from './fake-tiktok.ts';
import { FAKE_X, startFakeX } from './fake-x.ts';
import { FAKE_YT, startFakeYoutube } from './fake-youtube.ts';
import { sampleMp4 } from './sample-video.ts';
import { FAKE, startFakeTwilio } from './fake-twilio.ts';
import { LANGUAGES } from '../src/shared/i18n/core.ts';
import { listContacts, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';

const root = resolve(import.meta.dirname, '..');
const shots = join(root, 'test-output');
mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-e2e-'));
const port = await new Promise<number>((done) => {
  const probe = createServer().listen(0, () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});
const url = `http://localhost:${port}`;
const carrier = await startFakeTwilio();
const mailServer = await startFakeSmtp();
const smartpost = await startFakeSmartPost();
const metaApi = await startFakeMeta();
const xApi = await startFakeX();
const youtubeApi = await startFakeYoutube();
const tiktokApi = await startFakeTikTok();
const env = { ...process.env, SHOUTFETTI_META_API: metaApi.origin, SHOUTFETTI_X_API: xApi.origin, SHOUTFETTI_GOOGLE_API: youtubeApi.origin, SHOUTFETTI_TIKTOK_API: tiktokApi.origin, SHOUTFETTI_SMARTPOST_API: smartpost.url, SHOUTFETTI_TWILIO_API: carrier.origin, SHOUTFETTI_DATA: dir, SHOUTFETTI_ENCRYPTION: 'off', SHOUTFETTI_PORT: String(port), SHOUTFETTI_ORIGIN: url, SHOUTFETTI_URL: url, XDG_CONFIG_HOME: join(dir, 'config') };

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], { cwd: root, env });
let serverOutput = '';
const setupCode = await new Promise<string>((done, fail) => {
  const timer = setTimeout(() => fail(new Error(`No setup code.\n${serverOutput}`)), 15000);
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', (chunk) => {
      serverOutput += chunk;
      const found = serverOutput.match(/setup code: (\S+)/);
      if (found) { clearTimeout(timer); done(found[1]!); }
    });
  }
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const problems: string[] = [];
const step = (name: string) => console.log(`✔ ${name}`);
let page: Page | undefined;

try {
  const context = await browser.newContext({ viewport: { width: 1100, height: 850 }, acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[139]/.test(m.text()) && !(/status of 400/.test(m.text()) && /\/api\/migration\/(open|export)$/.test(m.location().url))) problems.push(`${m.text()} (${m.location().url})`); });
  page.on('pageerror', (e) => problems.push(e.message));
  // Which address a "404" console error was for, so it can be named instead of guessed at.
  const notFound: string[] = [];
  page.on('response', (r) => { if (r.status() === 404) notFound.push(`${r.request().method()} ${r.url()}`); });
  page.on('dialog', (d) => void d.accept());
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const button = (name: string | RegExp) => page!.getByRole('button', { name });
  const go = async (name: string) => {
    const link = page!.getByRole('navigation').getByRole('link', { name });
    // On a phone, some pages are under "More".
    if (!(await link.isVisible())) await page!.getByRole('navigation').getByRole('button', { name: 'More' }).click();
    await link.click();
  };

  await page.goto(url);
  await page.getByLabel('Setup code').fill('WRONG-CODE');
  await button('Create passkey').click();
  await page.getByRole('alert').getByText('That code is not valid.').waitFor();
  await page.getByLabel('Setup code').fill(setupCode.toLowerCase());
  await button('Create passkey').click();
  const recovery = await page.locator('.codes li').first().textContent();
  await page.getByLabel('I saved these codes').check();
  await button('Continue').click();
  // A new installation opens the setup guide; this test sets things up by hand instead.
  await page.getByRole('heading', { level: 1, name: 'Welcome' }).waitFor();
  await page.getByRole('link', { name: 'Finish later' }).click();
  await page.getByRole('heading', { level: 1, name: 'Home' }).waitFor();
  await page.getByText('Name your business').waitFor();
  step('first-time setup with a passkey');

  await go('Settings');
  await page.getByLabel('Business name, as customers know it').fill('Sunny Side Studio');
  await button('Use the suggested footer').click();
  await button('Save').click();
  await page.getByRole('status').getByText('Saved').waitFor();
  step('business settings');

  await go('Import');
  const file = 'first_name,last_name,phone,birthday\nDana,Reyes,202-555-0101,3/14\n,,202-555-0102,\nMarcus,Bell,202-555-0103,\nBad,Row,12,\n';
  await page.getByLabel('CSV or vCard file').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from(file) });
  await button('Preview').click();
  await page.getByText('Will add: 3').waitFor();
  assert.equal(listCount(), 0, 'a preview must not change anything');
  await button('Apply 3 changes').click();
  await page.getByText('Done: 3').waitFor();
  assert.equal(listCount(), 3);
  step('CSV preview, then apply');

  await go('Contacts');
  await button('Add contact').click();
  await page.getByLabel('First name').fill('Priya');
  await page.getByLabel('Mobile number').fill('(202) 555-0104');
  await button('Save').click();
  await page.getByText('4 of 4 contacts').waitFor();
  await button(/Marcus Bell/).click();
  await button('Opt out of texts').click();
  await page.getByRole('dialog').getByText('Text: opted out').first().waitFor();
  assert.equal(await button(/opt in.*text/i).count(), 0, 'there is no way to opt someone in to texts');
  await button('Close').click();
  step('add a contact and opt one out');

  // Stands in for the sign-up form and JOIN keyword, which arrive with texting.
  const db = openDb(dir);
  for (const c of listContacts(db)) if (['Dana', ''].includes(c.firstName)) seedOptIn(db, c.id, 'sms');
  db.close();

  await go('Messages');
  await button('New text message').click();
  await page.getByLabel('Name (only you see this)').fill('Holiday hello');
  await button('+ Greeting').click();
  await button('Add to message').click();
  const box = page.getByRole('textbox', { name: 'Message' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'textbox');
  await page.keyboard.type(' Holiday glow is here, ');
  await button('+ First name').click();
  await button('Add to message').click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'textbox');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await page.keyboard.type('See you soon.');
  // A phone puts no cursor in a box holding only a chip, so tapping empty space must give typing somewhere to go, and the
  // invisible characters that make room for it must never reach the message.
  await page.getByRole('textbox', { name: 'Message' }).click({ position: { x: 20, y: 140 } });
  await page.keyboard.type(' Bring a friend.');
  const bubble = page.getByTestId('bubble');
  const seen = new Set<string>();
  await page.getByText('Would be texted: 2').waitFor();
  await bubble.filter({ hasText: 'See you soon. Bring a friend.' }).waitFor();
  assert.ok(!(await bubble.textContent())!.includes('\u200B'), 'no invisible characters in the message');
  await page.getByText('(1 of 4)').waitFor();
  for (let i = 1; i <= 4; i++) {
    seen.add((await bubble.textContent())!);
    if (i < 4) { await button('Next contact').click(); await page.getByText(`(${i + 1} of 4)`).waitFor(); }
  }
  const footer = '\nSee you soon. Bring a friend.\nSunny Side Studio. Reply STOP to unsubscribe.';
  assert.ok(seen.has(`Hi Dana, Holiday glow is here, Dana!${footer}`), [...seen].join('\n---\n'));
  assert.ok(seen.has(`Hi there, Holiday glow is here, friend!${footer}`), [...seen].join('\n---\n'));
  assert.ok([...seen].every((s) => !/[{}]/.test(s)));
  await box.locator('.chip').nth(1).click();
  await page.getByLabel(/say this instead/).fill('pal');
  await button('Update').click();
  await button('Fewest details').click();
  await bubble.filter({ hasText: 'here, pal!' }).waitFor();
  await page.screenshot({ path: join(shots, 'composer.png'), fullPage: true });
  step('chips, fallbacks and preview for each contact');

  await button('Review practice send').click();
  await page.getByRole('dialog').getByText('Would be texted: 2').waitFor();
  await button('Record practice send').click();
  await page.getByText('Nothing was sent.').waitFor();
  await go('History');
  await button(/Holiday hello/).click();
  await page.getByRole('dialog').getByText('skipped: Opted out').waitFor();
  await button('Close').click();
  step('practice send and history');

  await go('Flyers');
  await button('My style').click();
  await page.getByLabel('Signature (for example your name and number)').fill('Sunny Side Studio');
  await button('Save my style').click();
  await button('New flyer').click();
  await button('Thank you').click();
  const art = page.getByTestId('flyer-image');
  await art.waitFor();
  await page.getByText('Ready for this person').waitFor();
  const picture = async () => {
    await page!.getByText(/Ready for this person|Fix before sending/).first().waitFor();
    return (await art.getAttribute('src'))!;
  };
  const changedFrom = async (before: string) => {
    await page!.waitForFunction((old) => {
      const img = document.querySelector<HTMLImageElement>('[data-testid="flyer-image"]');
      return img && img.src !== old && !img.classList.contains('stale');
    }, before);
  };
  const anyone = await picture();
  await page.getByLabel('Preview as').selectOption({ label: 'Dana Reyes' });
  await changedFrom(anyone);
  const title = page.getByRole('button', { name: /^Words: Thank You/ });
  const top = async () => (await title.boundingBox())!.y;
  const start = await top();
  await title.press('ArrowDown');
  await title.press('ArrowDown');
  assert.ok((await top()) > start + 4, 'arrow keys move a box');
  await button('Undo').click();
  assert.ok(Math.abs((await top()) - start) < 1, 'undo puts it back');
  const bounds = (await title.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 12);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y - 28, { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs((await top()) - (start - 40)) < 3, 'dragging moves a box');
  await title.click();
  const words = page.getByRole('textbox', { name: 'Message' });
  const beforeTyping = await picture();
  await words.fill('Thank You So Very Much');
  await changedFrom(beforeTyping);
  // Real keys, one at a time, the way a person types (fill() sets the whole text at once and would not catch a box that undoes each key).
  await words.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' now!', { delay: 60 });
  await page.waitForTimeout(700);
  assert.equal((await words.innerText()).replaceAll('\u200b', '').trim(), 'Thank You So Very Much now!', 'typing in the flyer words box keeps each key');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(700);
  assert.equal((await words.innerText()).replaceAll('\u200b', '').trim(), 'Thank You So Very Much no', 'deleting in the flyer words box works');
  // A browser that drops typed letters (seen in Safari) still gets them: an announced letter that never arrived is put in by hand.
  await words.click();
  await words.evaluate((el) => {
    el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '!', bubbles: true, cancelable: false }));
  });
  await page.waitForTimeout(150);
  assert.ok((await words.innerText()).replaceAll('\u200b', '').includes('!'), 'a letter the browser dropped is typed in by hand');
  await page.getByRole('button', { name: '+ Words' }).click();
  const fresh = page.getByRole('textbox', { name: 'Message' });
  await fresh.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Brand new', { delay: 60 });
  await page.waitForTimeout(1200);
  assert.equal((await fresh.innerText()).replaceAll('\u200b', '').trim(), 'Brand new', 'a newly added words box takes typing');
  await page.waitForTimeout(11000);
  await fresh.click();
  await page.keyboard.type('!', { delay: 60 });
  await page.waitForTimeout(500);
  assert.equal((await fresh.innerText()).replaceAll('\u200b', '').trim(), 'Brand new!', 'typing still works after the page refreshes its status');
  // Clicking on words puts the cursor there (not always at the end), and clicking below them still lands at the end.
  await words.fill('First line of words');
  await words.click({ position: { x: 14, y: 14 } });
  await page.keyboard.type('X');
  await page.waitForTimeout(300);
  assert.ok((await words.innerText()).replaceAll('\u200b', '').startsWith('X') || (await words.innerText()).replaceAll('\u200b', '').startsWith('FX'), 'a click on the first word puts the cursor there');
  // Outline and shadow draw on the picture, and the picture follows a slider while it is still held.
  const plainWords = await picture();
  await page.getByRole('group', { name: 'Outline' }).getByRole('button', { name: /None/ }).click();
  await page.getByRole('group', { name: 'Outline' }).locator('.swatch').first().click();
  await page.getByLabel(/^Outline thickness/).waitFor();
  await changedFrom(plainWords);
  const shadowBefore = await picture();
  await page.getByRole('group', { name: 'Shadow' }).getByRole('button', { name: /None/ }).click();
  await page.getByRole('group', { name: 'Shadow' }).locator('.swatch').first().click();
  await page.getByLabel(/^Shadow size/).waitFor();
  await changedFrom(shadowBefore);
  const sizeSlider = page.getByLabel(/^Largest size/);
  const slid = await picture();
  const slider = (await sizeSlider.boundingBox())!;
  await page.mouse.move(slider.x + slider.width * 0.3, slider.y + slider.height / 2);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width * 0.6, slider.y + slider.height / 2, { steps: 12 });
  // The mouse button is still down: the picture must already have followed.
  await changedFrom(slid);
  await page.mouse.up();
  await page.getByText('Ready for this person').waitFor();
  await words.fill('Thank you '.repeat(40));
  await page.getByText(/does not fit its box/).waitFor();
  assert.ok(await button('Social post').isDisabled());
  await button('Undo').click();
  await page.getByText('Ready for this person').waitFor();
  // Colors: a ready-made look recolors the whole flyer, and an unreadable choice is flagged and fixed in one tap.
  const beforeLook = await picture();
  await page.getByRole('button', { name: 'Ocean' }).click();
  await changedFrom(beforeLook);
  await title.click();
  const textColor = page.getByRole('group', { name: 'Text color' });
  await textColor.locator('.color-now').click();
  await textColor.getByRole('button', { name: 'Text color: White', exact: true }).click();
  await page.getByText('Hard to read on this background.').waitFor();
  await button('Make it readable').click();
  await page.getByText('Hard to read on this background.').waitFor({ state: 'detached' });
  await page.getByText('Ready for this person').waitFor();
  await button('+ Photo').click();
  const photo = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#0ea5e9' } }).jpeg().toBuffer();
  await page.getByLabel('Add a new photo').setInputFiles({ name: 'blue.jpg', mimeType: 'image/jpeg', buffer: photo });
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByText('Ready for this person').waitFor();
  await button('Remove').click();
  await page.getByLabel('Flyer name (only you see this)').fill('Thank you card');
  await button('Save flyer').click();
  await button('Saved').waitFor();
  await page.getByText('Ready for this person').waitFor();
  await page.screenshot({ path: join(shots, 'flyer-editor.png'), fullPage: true });
  const [saved] = await Promise.all([page.waitForEvent('download'), button('Social post').click()]);
  const file1 = join(shots, 'downloaded-flyer.jpg');
  await saved.saveAs(file1);
  assert.equal((await sharp(file1).metadata()).width, 1080);
  await page.setViewportSize({ width: 375, height: 812 });
  const sideways: number = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(sideways <= 0, `flyer editor scrolls sideways by ${sideways}px`);
  await page.getByRole('button', { name: 'Add your own font' }).or(page.getByText('Add your own font')).first().scrollIntoViewIfNeeded();
  const inView = await art.boundingBox();
  assert.ok(inView && inView.y >= 0 && inView.y + inView.height <= 812, 'the flyer stays on screen while using the controls');
  await page.screenshot({ path: join(shots, 'phone-flyer-editor.png') });
  await page.setViewportSize({ width: 1100, height: 850 });
  await title.press('ArrowDown');
  step('flyer: template, per-contact preview, keys, drag, undo, overflow, photo, save, download');

  await go('Messages');
  assert.ok(page.url().includes('messages'), 'accepted the unsaved-changes question');
  await button(/Holiday hello/).click();
  await page.getByLabel('Send a picture with it').selectOption({ label: 'Thank you card' });
  const inMessage = page.getByRole('img', { name: /Flyer as/ });
  await inMessage.waitFor();
  await page.waitForFunction(() => (document.querySelector<HTMLImageElement>('.flyer-in-message')?.naturalWidth ?? 0) > 0);
  await page.getByText('Sent as one picture message.').waitFor();
  await button('Review practice send').click();
  await page.getByRole('dialog').getByText('2 picture messages').waitFor();
  await button('Record practice send').click();
  await page.getByText('Nothing was sent.').waitFor();
  await go('History');
  await page.getByText('flyer: Thank you card').waitFor();
  step('flyer attached to a message and practice-sent');

  // Profile pictures, frames and covers, copying a flyer, and other sizes.
  await go('Flyers');
  await button('New flyer').click();
  const picker = page.getByRole('dialog');
  await picker.getByLabel('Size').selectOption({ label: 'Profile picture' });
  await picker.getByLabel(/Frame only/).check();
  await picker.getByRole('button', { name: /^Spring$/ }).click();
  await page.getByLabel('Flyer name (only you see this)').fill('Spring frame');
  assert.equal(await page.getByLabel('Size').inputValue(), 'profile');
  assert.equal(await page.getByLabel(/See-through background/).isChecked(), true);
  assert.match((await page.locator('.page').getAttribute('style')) ?? '', /aspect-ratio: 1080 \/ 1080/);
  await page.getByText('Ready for this person').waitFor();
  await button('Save flyer').click();
  await button('Saved').waitFor();
  const [frameDownload] = await Promise.all([page.waitForEvent('download'), button('Social post (PNG)').click()]);
  const framePng = join(shots, 'downloaded-frame.png');
  await frameDownload.saveAs(framePng);
  const frameMeta = await sharp(framePng).metadata();
  assert.deepEqual([frameMeta.width, frameMeta.height, frameMeta.hasAlpha], [1080, 1080, true]);
  // The same design as a Facebook cover: the size changes and the design comes along.
  await page.getByLabel('Size').selectOption({ label: 'Facebook cover (1640 × 624)' });
  assert.match((await page.locator('.page').getAttribute('style')) ?? '', /aspect-ratio: 1640 \/ 624/);
  await page.getByText(/Phones show less of the sides/).waitFor();
  await button('Undo').click();
  assert.equal(await page.getByLabel('Size').inputValue(), 'profile');
  await button('← All flyers').click();
  const spring = page.locator('.thumbs.list li').filter({ has: page.getByRole('button', { name: 'Spring frame', exact: true }) });
  await spring.waitFor();
  await spring.getByRole('button', { name: 'Duplicate' }).click();
  await page.locator('.thumbs.list li', { hasText: 'Spring frame copy' }).waitFor();
  await spring.getByRole('button', { name: 'Other sizes' }).click();
  const sizes = page.getByRole('dialog');
  await sizes.getByRole('checkbox', { name: /X header/ }).check();
  await sizes.getByRole('checkbox', { name: /YouTube banner/ }).check();
  await sizes.getByRole('button', { name: 'Make 2 flyers' }).click();
  await page.locator('.thumbs.list li', { hasText: 'Spring frame – X header' }).waitFor();
  await page.locator('.thumbs.list li', { hasText: 'Spring frame – YouTube banner' }).waitFor();
  await page.getByLabel('Search flyers').fill('banner');
  assert.equal(await page.locator('.thumbs.list li').count(), 1);
  await page.getByLabel('Search flyers').fill('');
  await page.screenshot({ path: join(shots, 'flyers-sizes.png'), fullPage: true });
  step('flyers: profile frame, other sizes, copy and make a set');

  // Address labels.
  await go('Labels');
  await page.getByRole('heading', { name: 'Labels', level: 1 }).waitFor();
  await page.getByLabel('Your name or business').fill('Pat Miller');
  await page.getByLabel('Street').first().fill('77 Birch Street');
  await page.getByLabel('City').first().fill('Springfield');
  await page.getByLabel('State or region').first().fill('IL');
  await page.getByLabel('Postal code').first().fill('62704');
  await page.getByText('30 labels on 1 sheets.').waitFor();
  await page.getByRole('button', { name: 'Label 5', exact: true }).click();
  await page.getByText('26 labels on 1 sheets.').waitFor();
  await page.getByRole('img', { name: 'Sheet 1 of 1' }).waitFor();
  const [pdfDownload] = await Promise.all([page.waitForEvent('download'), button('Download the PDF').click()]);
  const pdfFile = join(shots, 'downloaded-labels.pdf');
  await pdfDownload.saveAs(pdfFile);
  assert.ok(readFileSync(pdfFile).subarray(0, 8).toString().startsWith('%PDF-1.4'));
  await page.screenshot({ path: join(shots, 'labels-return.png'), fullPage: true });
  await button('Shipping').click();
  await page.getByLabel('Name', { exact: true }).fill('Dana Whitfield');
  await page.getByLabel('Street').first().fill('12 Oak Lane');
  await page.getByLabel('City').first().fill('Austin');
  await page.getByLabel('State or region').first().fill('TX');
  await page.getByLabel('Postal code').first().fill('78701');
  await page.getByLabel('A little message on each label').selectOption({ label: 'Special delivery!' });
  await page.getByLabel('Which labels do you have?').selectOption('5163');
  await page.getByText('1 labels on 1 sheets.').waitFor();
  await page.screenshot({ path: join(shots, 'labels-shipping.png'), fullPage: true });
  // A saved return address is there next time.
  await button('Download the PDF').click();
  await page.waitForResponse((r) => r.url().endsWith('/api/labels/settings') && r.ok());
  await page.reload();
  await page.getByLabel('Your name or business').waitFor();
  assert.equal(await page.getByLabel('Your name or business').inputValue(), 'Pat Miller');
  step('labels: sheet preview, partly used sheet, PDF, shipping, remembered return address');

  await go('Settings');
  await page.getByLabel('Name', { exact: true }).fill('e2e');
  await page.getByLabel('Edit contacts and messages').check();
  await button('Create token').click();
  const token = (await page.locator('code.secret').textContent())!;
  await button('Close').click();
  const cli = (args: string[], input?: string) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'bin/shoutfetti.js', ...args], { cwd: root, env, encoding: 'utf8', input });
  assert.equal(cli(['login', '--url', url], token).status, 0);
  const csvPath = join(dir, 'more.csv');
  writeFileSync(csvPath, 'first_name,phone\nZoe,202-555-0188\n');
  const dry = cli(['contacts', 'import', csvPath]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Nothing changed/);
  assert.equal(listCount(), 4);
  const applied = cli(['contacts', 'import', csvPath, '--apply', '--json']);
  assert.deepEqual(JSON.parse(applied.stdout).counts, { done: 1 });
  assert.deepEqual(JSON.parse(cli(['contacts', 'import', csvPath, '--apply', '--json']).stdout).counts, { skip: 1 });
  writeFileSync(csvPath, 'first_name,phone\nBad,1\n');
  assert.equal(cli(['contacts', 'import', csvPath]).status, 1);
  writeFileSync(csvPath, 'phone\n202-555-0188\n');
  assert.equal(cli(['consent', 'opt-out', csvPath, '--apply']).status, 0);
  assert.match(cli(['contacts', 'export']).stdout, /Zoe,.*opted_out/);
  assert.equal(cli(['contacts', 'nonsense']).status, 2);
  assert.match(cli(['flyers', 'list']).stdout, /1\tThank you card/);
  const cliImage = join(dir, 'cli-flyer.jpg');
  const rendered = cli(['flyers', 'render', '1', '--out', cliImage, '--size', 'mms', '--phone', '202-555-0101']);
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.ok(readFileSync(cliImage).length <= 600_000);
  assert.match(cli(['campaigns', 'list']).stdout, /Holiday hello/);
  assert.equal(cli(['campaigns', 'send', '1']).status, 3, 'this token has no send permission');
  assert.equal(cli(['campaigns', 'send', '1', '--apply']).status, 2);
  assert.equal(cli(['runs', 'list']).status, 0);
  assert.equal(cli(['admin', 'backup']).status, 0);
  step('command line: preview, apply, rerun, opt out, export, exit codes');

  assert.equal(carrier.sends.length, 0, 'nothing is sent in practice mode');
  await go('Inbox');
  await page.getByRole('link', { name: 'Texting settings' }).click();
  await page.getByText('Still to do:').waitFor();
  assert.ok(await button('Switch real texting on').isDisabled());
  await page.getByLabel('Contact email (shown on your terms pages)').fill('owner@example.com');
  await page.getByLabel('Your cell: replies are forwarded here').fill('202-555-0150');
  await page.getByLabel('Number customers may text you on directly').fill('202-555-0150');
  await page.getByLabel('Accept sign-ups on the web form (needs real texting on)').check();
  // The test runs at any time of day, so pick a time zone where campaigns may send now, if there is one.
  const zones: Array<[string, string]> = [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'],
    ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii']];
  const open = zones.find(([zone]) => isOpen({ timeZones: [zone], startHour: 8, endHour: 21 }, Date.now()));
  const [, zoneLabel] = open ?? zones[0]!;
  for (const [, label] of [...zones, ['', 'Arizona']]) await page.getByLabel(label!, { exact: true }).setChecked(label === zoneLabel);
  await page.getByRole('combobox', { name: /^From/ }).selectOption('8');
  await page.getByRole('combobox', { name: /^Until/ }).selectOption('21');
  await page.getByLabel('Seconds between texts').fill('1');
  await button('Save settings').click();
  await page.getByText('Settings saved.').waitFor();
  await page.getByLabel('Account SID').fill(FAKE.accountSid);
  await page.getByLabel('Auth Token').fill(FAKE.authToken);
  await page.getByLabel('Your Twilio phone number').fill(FAKE.number);
  await button('Save Twilio details').click();
  await page.getByText('Now test the connection.').waitFor();
  await button('Test connection').click();
  await page.getByText('The connection works.').waitFor();
  await page.getByLabel('Twilio has approved my texting campaign', { exact: false }).check();
  await button('Switch real texting on').click();
  await page.getByRole('heading', { name: 'Real texting is ON' }).waitFor();
  await page.getByText('SIMULATED CARRIER').waitFor();
  // Sending from the Worker is offered, but needs a Worker: with none here it says what to do instead of showing a switch.
  await page.getByRole('heading', { name: 'Send while this computer is off' }).waitFor();
  await page.getByText(/Run npm run setup to update it/).waitFor();
  assert.equal(await page.getByLabel('Let the Cloudflare Worker send my approved texts').count(), 0);
  await page.screenshot({ path: join(shots, 'texting-setup.png'), fullPage: true });
  step('texting setup, connection test and the on switch');

  const until = async (what: string, check: () => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise((done) => setTimeout(done, 150));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  // A customer: another browser with no sign-in, on a phone.
  const visitor = await (await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })).newPage();
  visitor.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await visitor.goto(`${url}/join`);
  await visitor.screenshot({ path: join(shots, 'phone-signup.png'), fullPage: true });
  assert.ok((await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, 'sign-up page fits a phone');
  await visitor.getByLabel('Mobile number').fill('(202) 555-0133');
  await visitor.getByLabel(/^First name/).fill('Robin');
  await visitor.getByRole('checkbox', { name: /recurring marketing text messages/ }).check();
  await visitor.getByRole('button', { name: 'Yes, sign me up!' }).click();
  await visitor.getByRole('heading', { name: 'One more step' }).waitFor();
  await until('the confirmation text', () => carrier.sends.some((s) => s.to === '+12025550133' && s.body.includes('Reply YES')));
  const hook = async (from: string, body: string) => {
    const message = carrier.inbound(from, body);
    const signed = carrier.webhook(`${url}/hooks/twilio/inbound`, { AccountSid: FAKE.accountSid, MessageSid: message.sid, From: from, To: FAKE.number, Body: body });
    assert.equal((await fetch(`${url}/hooks/twilio/inbound`, signed)).status, 200);
  };
  await hook('+12025550133', 'YES');
  await go('Contacts');
  await button(/Robin/).getByText('Text: opted in').waitFor();
  await hook('+12025550133', 'What time is the party?');
  await until('the forward', () => carrier.sends.some((s) => s.to === '+12025550150' && s.body.includes('What time is the party?')));
  await go('Inbox');
  await page.getByText('What time is the party?').waitFor();
  await page.screenshot({ path: join(shots, 'inbox.png'), fullPage: true });
  step('sign-up page, YES, forwarding and inbox');

  await go('Messages');
  await button(/Holiday hello/).click();
  await button('Send this one to my phone as a test').waitFor();
  const before = carrier.sends.length;
  await button('Review and send').click();
  await page.getByRole('dialog').getByText('This sends real text messages.').waitFor();
  await page.screenshot({ path: join(shots, 'send-dialog.png') });
  await button(/^Send to \d+$/).click();
  await page.getByText(/^Started: \d+ texts/).waitFor();
  await go('History');
  if (open) {
    await until('campaign texts', () => carrier.sends.slice(before).some((s) => s.body.includes('Holiday glow') && s.media.length === 1));
    await page.getByText('Finished').waitFor({ timeout: 20000 });
    const picture = carrier.sends.slice(before).find((s) => s.media.length)!.media[0]!;
    const served = await fetch(picture);
    assert.equal(served.headers.get('content-type'), 'image/jpeg');
    assert.ok((await served.arrayBuffer()).byteLength <= 600_000);
  } else {
    await page.getByText('Waiting for sending hours.').waitFor();
  }
  await page.screenshot({ path: join(shots, 'history-live.png'), fullPage: true });
  step(`live send through the simulated carrier${open ? '' : ' (held for sending hours)'}`);

  await go('Inbox');
  await page.getByRole('link', { name: 'Texting settings' }).click();
  await button('Switch real texting off').click();
  await page.getByRole('heading', { name: 'Real texting is off' }).waitFor();

  // ---- Email, through the pretend mail server ----
  await go('Inbox');
  await page.getByRole('link', { name: 'Email', exact: true }).click();
  await page.getByRole('heading', { name: 'Real email is off' }).waitFor();
  await page.getByLabel('From name').fill('Sunny Side Studio');
  await page.getByLabel('From address (on your own domain)').fill('news@sunny.example');
  await page.getByLabel('Replies go to (optional)').fill('owner@example.com');
  await page.getByLabel('Postal address, shown in every marketing email (a PO box is fine)').fill('PO Box 12, Springfield');
  await page.getByLabel('Seconds between emails').fill('1');
  await page.getByLabel('Accept email sign-ups on the web form (needs real email on)').check();
  await button('Save email settings').click();
  await page.getByText('Email settings saved.').waitFor();
  // The provider buttons fill in the server, port and security, and the user name from the From address.
  await button('Fill in for Gmail').first().click();
  assert.equal(await page.getByLabel('SMTP server').inputValue(), 'smtp.gmail.com');
  assert.equal(await page.getByLabel('SMTP user name').inputValue(), 'news@sunny.example');
  await button('Fill in for iCloud Mail').first().click();
  assert.equal(await page.getByLabel('SMTP server').inputValue(), 'smtp.mail.me.com');
  assert.equal(await page.getByLabel('Sending security').inputValue(), 'starttls');
  await button('Fill in for Gmail').last().click();
  assert.equal(await page.getByLabel('IMAP server').inputValue(), 'imap.gmail.com');
  assert.equal(await page.getByLabel('IMAP port').inputValue(), '993');
  await page.getByLabel('SMTP user name').fill('');
  await page.getByLabel('IMAP server').fill('');
  await page.getByLabel('SMTP server').fill('localhost');
  await page.getByLabel('SMTP port').fill(String(mailServer.port));
  await page.getByLabel('Sending security').selectOption('none');
  await page.getByLabel('SMTP user name').fill(FAKE_MAIL.username);
  await page.getByLabel('SMTP password').fill(FAKE_MAIL.password);
  await button('Save sending server').click();
  await page.getByText('Sending server saved. Now test the connection.').waitFor();
  await button('Test the mail connection').click();
  await page.getByText('The mail connection works.').waitFor();
  await page.getByLabel('My sending domain is set up', { exact: false }).check();
  await button('Switch real email on').click();
  await page.getByRole('heading', { name: 'Real email is ON' }).waitFor();
  await page.getByText('SIMULATED MAIL SERVER').waitFor();
  // Sending from the Worker is offered for email too, but needs a Worker: with none here it says what to do.
  await page.getByRole('heading', { name: 'Send while this computer is off' }).waitFor();
  await page.getByText(/Run npm run setup to update it/).waitFor();
  assert.equal(await page.getByLabel('Let the Cloudflare Worker send my approved email').count(), 0);
  await page.screenshot({ path: join(shots, 'email-setup.png'), fullPage: true });
  step('email setup, connection test and the on switch');

  await visitor.goto(`${url}/join`);
  await visitor.getByLabel(/^First name/).fill('Mia');
  await visitor.getByLabel('Email address').fill('mia@example.com');
  await visitor.getByRole('checkbox', { name: /email me news and offers/ }).check();
  await visitor.getByRole('button', { name: 'Yes, sign me up!' }).click();
  await visitor.getByRole('heading', { name: 'One more step' }).waitFor();
  await until('the confirmation email', () => mailServer.received.some((m) => m.to[0] === 'mia@example.com'));
  await visitor.goto(mailServer.received.find((m) => m.to[0] === 'mia@example.com')!.mail.text!.match(/http\S+\/c\/[A-Za-z0-9_-]+/)![0]);
  await visitor.getByRole('button', { name: 'Confirm' }).click();
  await visitor.getByRole('heading', { name: 'You are signed up' }).waitFor();
  await go('Contacts');
  await button(/Mia/).getByText('Email: opted in').waitFor();
  step('email sign-up with its confirmation link');

  await go('Messages');
  await button('New email').click();
  await page.getByLabel('Name (only you see this)').fill('Spring news');
  const subject = page.getByRole('textbox', { name: 'Subject' });
  await subject.click();
  await page.keyboard.type('Fresh picks for ');
  await page.getByRole('group', { name: 'Add to: Subject' }).getByRole('button', { name: '+ First name' }).click();
  await button('Add to message').click();
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Come and see what is new.');
  await page.getByLabel('Send a picture with it').selectOption({ label: 'Thank you card' });
  await page.getByText(/Would be emailed: 1/).first().waitFor();
  await button('Longest').click();
  const choose = async () => {
    for (let i = 0; i < 12; i++) {
      if (await page!.getByText('Would be emailed', { exact: true }).isVisible()) return;
      await button('Next contact').click();
    }
    assert.fail('no emailable contact in the preview');
  };
  await button('Fewest details').click();
  while (await button('Previous contact').isEnabled()) await button('Previous contact').click();
  await choose();
  await page.getByTestId('email-subject').filter({ hasText: 'Fresh picks for Mia' }).waitFor();
  const frame = page.frameLocator('iframe[title="Email preview"]');
  await frame.getByText('Come and see what is new.').waitFor();
  await frame.getByText('PO Box 12, Springfield').waitFor();
  const frameColor = () => frame.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor);
  await button('In light mail').click();
  await page.waitForTimeout(700);
  const lightMail = await frameColor();
  await button('In dark mail').click();
  await page.waitForTimeout(700);
  assert.notEqual(await frameColor(), lightMail, 'the preview shows dark mail');
  await page.screenshot({ path: join(shots, 'email-composer.png'), fullPage: true });
  await button('Review and send').click();
  await page.getByRole('dialog').getByText('This sends real email.').waitFor();
  await button('Send to 1').click();
  await page.getByText(/^Started: 1 emails/).waitFor();
  await until('the campaign email', () => mailServer.received.some((m) => m.mail.subject === 'Fresh picks for Mia'));
  const sentMail = mailServer.received.find((m) => m.mail.subject === 'Fresh picks for Mia')!;
  assert.equal(sentMail.header('List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  assert.equal(sentMail.mail.attachments.length, 1);
  await visitor.goto(sentMail.header('List-Unsubscribe').match(/<(http[^>]+)>/)![1]!);
  await visitor.getByRole('button', { name: 'Unsubscribe' }).click();
  await visitor.getByRole('heading', { name: 'You are unsubscribed' }).waitFor();
  await go('Contacts');
  await button(/Mia/).getByText('Email: opted out').waitFor();
  await go('Inbox');
  await page.getByText('unsubscribe link').waitFor();
  await go('History');
  await page.getByText(/Email · /).first().waitFor();
  step('email campaign: preview in light and dark, send, one-click link, unsubscribe');

  await go('Settings');
  await button('Back up now').click();
  await page.getByText(/Latest: .* kept\./).waitFor();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await button('Sign in with a passkey').click();
  await page.getByRole('navigation').waitFor();
  await go('Settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await button('Lost your passkey?').click();
  await cdp.send('WebAuthn.disable');
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.getByLabel('Recovery code').fill(recovery!);
  await button('Create passkey').click();
  await page.getByRole('navigation').waitFor();
  step('sign out, sign in, and recover with a one-time code');

  // ---- Social posting with a video, through the pretend SmartPost ----
  await go('Social');
  await page.getByText('Connect your social accounts').waitFor();
  await button('Connect an account').first().click();
  await button('Connect an account').click();
  await button(/SmartPost/).click();
  await page.getByLabel('SmartPost API token').fill('not-the-right-token');
  await button(/^Connect$/).click();
  await page.getByRole('alert').getByText('SmartPost refused the token.', { exact: false }).waitFor();
  await page.getByLabel('SmartPost API token').fill(FAKE_SMARTPOST_TOKEN);
  await button(/^Connect$/).click();
  await page.getByRole('heading', { name: 'Social posting is off' }).waitFor();
  await page.getByRole('main').getByRole('button', { name: 'New post' }).click();
  await page.getByText('Social posting is off, so this can only be saved as a draft.').waitFor();
  assert.ok(await button('Review and schedule').isDisabled());
  await button('Back to Social').click();
  await button('Accounts').click();
  await button('Switch posting on').click();
  await page.getByRole('heading', { name: 'Social posting is ON' }).waitFor();
  await page.screenshot({ path: join(shots, 'social-accounts.png'), fullPage: true });
  step('social: a wrong token is refused; connect and switch posting on');

  await page.getByRole('main').getByRole('button', { name: 'New post' }).click();
  await page.getByRole('textbox', { name: 'Words' }).fill('Watch the spring colors in action.');
  const clip = sampleMp4({ seconds: 15 });
  await page.locator('input[type=file]').setInputFiles({ name: 'spring.mp4', mimeType: 'video/mp4', buffer: clip });
  await page.getByText('0:15').waitFor();
  await page.getByRole('checkbox', { name: /Facebook/ }).check();
  await page.getByRole('checkbox', { name: /YouTube/ }).check();
  await page.getByText('YouTube needs a title.').waitFor();
  assert.ok(await button('Review and schedule').isDisabled());
  await page.getByLabel('Video title').fill('Spring colors');
  await page.getByLabel('Category number').fill('22');
  await page.getByText('Ready to schedule').waitFor();
  await page.getByTestId('post-preview').getByText('Watch the spring colors in action.').waitFor();
  await page.screenshot({ path: join(shots, 'social-composer.png'), fullPage: true });
  await button('Review and schedule').click();
  await page.getByRole('dialog').getByText('This publishes real posts at that time.').waitFor();
  assert.equal(smartpost.state.creates, 0, 'nothing is sent before the final yes');
  await button('Schedule post').click();
  await page.getByRole('status').getByText(/^Scheduled for/).waitFor();
  await until('the video post to reach SmartPost', () => smartpost.state.posts.size === 1);
  assert.deepEqual([...smartpost.state.uploads.values()][0]!.bytes, clip, 'the video arrives unchanged');
  const remote = [...smartpost.state.posts.values()][0]!;
  assert.deepEqual(remote.destinations.map((d) => d.connectedAccountId).sort(), [12, 13]);
  const entry = page.locator('.cal-post').filter({ hasText: 'Watch the spring' });
  // Tomorrow may fall in next month.
  if (!(await entry.count())) await button('Next month').click();
  await entry.click();
  await page.getByRole('dialog').getByText('Scheduled', { exact: true }).waitFor();
  await page.screenshot({ path: join(shots, 'social-post.png') });
  await button('Cancel post').click();
  await until('the cancellation', () => smartpost.state.posts.size === 0);
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  step('social: video upload, per-network checks, schedule, calendar and cancel');

  // A post made in SmartPost itself shows up, and can be read but not changed.
  const nextDay = new Date(Date.now() + 2 * 24 * 3600_000);
  smartpost.addOutside('Planned over in SmartPost', nextDay.toISOString(), [12], [{ type: 'video/mp4', extension: 'mp4', bytes: sampleMp4() }]);
  // The list was already read once; the button reads it again after a short pause.
  const store = openDb(dir);
  store.prepare("DELETE FROM social WHERE key = 'outsideTried'").run();
  store.close();
  await Promise.all([page.waitForResponse((r) => r.url().includes('/api/social/outside?refresh=1')), button('Check SmartPost now').click()]);
  const theirs = page.locator('.cal-post.from-smartpost').filter({ hasText: 'Planned over in SmartPost' });
  await page.locator('.outside-note button:enabled').waitFor();
  const shown = new Date();
  if (nextDay.getMonth() !== shown.getMonth() && !(await theirs.count())) await button('Next month').click();
  // The test video has no real picture frames, so Chrome rejects it and the player is swapped for a note. What matters, and is
  // checked, is that the file arrives through the app: so this waits for that answer, not for a player that may already be gone.
  const arrived = page.waitForResponse((r) => /\/api\/social\/outside\/\d+\/media\/0$/.test(new URL(r.url()).pathname) && r.status() < 300, { timeout: 45_000 });
  await theirs.click();
  const source = new URL((await arrived).url()).pathname;
  assert.match(source, /^\/api\/social\/outside\/\d+\/media\/0$/);
  assert.equal(await page.evaluate(async (path) => (await fetch(path)).headers.get('content-type'), source!), 'video/mp4');
  await page.screenshot({ path: join(shots, 'social-from-smartpost.png') });
  await page.getByRole('dialog').getByRole('button', { name: 'Edit post' }).click();
  await page.getByRole('heading', { level: 1, name: 'Edit scheduled post' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save draft' }).count(), 0);
  await page.getByRole('textbox', { name: 'Words' }).fill('Changed from Shoutfetti');
  await button('Review change').click();
  const replace = page.getByRole('dialog').getByRole('button', { name: 'Replace in SmartPost' });
  await replace.waitFor();
  assert.ok(await replace.isDisabled(), 'needs the settings to be confirmed');
  await page.getByLabel('I filled in every setting this post needs').check();
  await page.screenshot({ path: join(shots, 'social-edit.png') });
  await replace.click();
  await until('the change to reach SmartPost', () => [...smartpost.state.posts.values()].some((p) => p.content === 'Changed from Shoutfetti'));
  assert.ok(![...smartpost.state.posts.values()].some((p) => p.content === 'Planned over in SmartPost'));
  step('social: a post made in SmartPost can be previewed and edited here');

  await go('Home');
  await page.getByRole('link', { name: 'New social post' }).click();
  await button('Use a flyer').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Thank you card' }).click();
  await page.getByText('1080×1350').first().waitFor();
  await page.getByRole('textbox', { name: 'Words' }).fill('Thank you, everyone.');
  await button('Save draft').click();
  await button('Saved').waitFor();
  await button('Back to Social').click();
  await button('Pictures and video').click();
  await page.getByRole('button', { name: 'View spring.mp4' }).waitFor();
  await page.getByRole('button', { name: 'View Thank you card.jpg' }).waitFor();
  await page.screenshot({ path: join(shots, 'social-library.png'), fullPage: true });
  assert.equal(smartpost.state.creates, 1, 'a draft is never sent');
  step('social: a flyer becomes a post, saved as a draft from Home');

  // The calendar plans texts and emails too: a day offers all three, and a scheduled send shows on it.
  await go('Social');
  await button('Calendar').click();
  const planDay = page.getByRole('button', { name: /^Plan something on/ }).first();
  await planDay.waitFor();
  await planDay.click();
  await page.getByRole('group', { name: /^Plan something on/ }).getByRole('button', { name: 'Social post' }).waitFor();
  await page.getByRole('group', { name: /^Plan something on/ }).getByRole('button', { name: 'Email' }).waitFor();
  await page.getByRole('group', { name: /^Plan something on/ }).getByRole('button', { name: 'Text message' }).click();
  await page.getByRole('heading', { level: 1, name: 'New text message' }).waitFor();
  assert.match(page.url(), /#\/messages\/text@\d+$/);
  const planned = await page.evaluate(async () => {
    const response = await fetch('/api/campaigns', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      name: 'Spring sale text', parts: [{ type: 'text', text: 'Spring sale this week' }], audience: { tags: [], birthdayMonth: null }, flyerId: null, directNumber: false, channel: 'sms', subject: [],
    }) });
    return (await response.json()).id as number;
  });
  const calendarDb = openDb(dir);
  const sendAt = Date.now() + 2 * 24 * 3600_000;
  calendarDb.prepare("INSERT INTO runs (campaign_id, kind, actor, at, state, next_at) VALUES (?, 'live', 'you', ?, 'scheduled', ?)").run(planned, new Date().toISOString(), sendAt);
  calendarDb.close();
  await go('Social');
  await button('Calendar').click();
  const scheduled = page.locator('.cal-run').filter({ hasText: 'Spring sale text' });
  if (!(await scheduled.count()) && new Date(sendAt).getMonth() !== new Date().getMonth()) await button('Next month').click();
  await scheduled.first().waitFor();
  await page.screenshot({ path: join(shots, 'social-calendar-texts.png') });
  step('calendar: plan a text or email on a day, and scheduled sends show on it');

  // Repeating sends: a message that goes out again by itself, here around Black Friday.
  await go('Repeating sends');
  await page.getByRole('heading', { level: 1, name: 'Repeating sends' }).waitFor();
  await page.getByText(/These send by themselves, with nobody checking first/).waitFor();
  await button('New repeating send').click();
  await page.getByRole('combobox', { name: /^How often/ }).selectOption('holiday');
  await page.getByRole('combobox', { name: /^Holiday/ }).selectOption('black-friday');
  await page.getByRole('combobox', { name: /^Time of day/ }).selectOption('9');
  await page.getByText(/^Next:/).waitFor();
  assert.ok(await button('Start repeating').isDisabled(), 'it asks you to understand that it sends by itself');
  await page.getByLabel('I understand this sends by itself every time, with nobody checking first.').check();
  await button('Start repeating').click();
  await page.getByText(/7 days before Black Friday, every year, at 9 AM/).waitFor();
  await page.screenshot({ path: join(shots, 'repeating-sends.png') });
  // A weekly one is always close enough to show on the calendar. Either can be paused.
  await button('New repeating send').click();
  await page.getByRole('combobox', { name: /^How often/ }).selectOption('weekly');
  await page.getByLabel('I understand this sends by itself every time, with nobody checking first.').check();
  await button('Start repeating').click();
  await page.getByText(/Every Friday at 9 AM/).waitFor();
  await go('Social');
  await button('Calendar').click();
  await page.locator('.cal-run.planned').first().waitFor();
  await go('Repeating sends');
  await button('Pause').first().click();
  await page.getByText('Paused', { exact: true }).waitFor();
  step('repeating sends: plan around a holiday and every week, see it on the calendar, pause it');

  await go('Contacts');
  await page.setViewportSize({ width: 375, height: 812 });
  for (const name of ['Home', 'Social', 'Contacts', 'Messages', 'Repeating sends', 'Flyers', 'Labels', 'Inbox', 'Import', 'History', 'Settings']) {
    await go(name);
    await page.getByRole('heading', { level: 1, name: name === 'Import' ? 'Import and bulk changes' : name }).waitFor();
    await page.waitForLoadState('networkidle');
    // Pictures far down a long list wait until scrolled to; ask for them all.
    await page.evaluate(() => { for (const i of document.images) i.loading = 'eager'; });
    await page.waitForFunction(() => [...document.querySelectorAll('main img')].every((i) => (i as HTMLImageElement).naturalWidth > 0));
    const overflow: number = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${name} scrolls sideways on a phone by ${overflow}px`);
    await page.screenshot({ path: join(shots, `phone-${name.toLowerCase()}.png`) });
  }
  step('phone-sized screens fit');

  // Every screen, in light and dark, readable.
  await page.setViewportSize({ width: 1100, height: 850 });
  const unreadable: string[] = [];
  const audit = async (target: Page, where: string, scheme: string) => {
    for (const found of await lowContrast(target)) unreadable.push(`${scheme} ${where}: ${found}`);
  };
  const background = (target: Page) => target.evaluate(() => getComputedStyle(document.body).backgroundColor);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await visitor.emulateMedia({ colorScheme: scheme });
    for (const name of ['Home', 'Social', 'Contacts', 'Messages', 'Repeating sends', 'Flyers', 'Labels', 'Inbox', 'Import', 'History', 'Settings']) {
      await go(name);
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await page.waitForLoadState('networkidle');
      await audit(page, name, scheme);
      if (scheme === 'dark') await page.screenshot({ path: join(shots, `dark-${name.toLowerCase()}.png`) });
    }
    await go('Social');
    for (const [tab, marker] of [['Pictures and video', 'View spring.mp4'], ['Accounts', 'Connect an account']] as const) {
      await button(tab).click();
      await button(marker).waitFor();
      await audit(page, `social ${tab}`, scheme);
    }
    await page.getByRole('main').getByRole('button', { name: 'New post' }).click();
    await page.getByRole('checkbox', { name: /YouTube/ }).check();
    await page.getByText('YouTube needs a title.').waitFor();
    await audit(page, 'social composer', scheme);
    if (scheme === 'dark') await page.screenshot({ path: join(shots, 'dark-social-composer.png'), fullPage: true });
    await go('Inbox');
    await page.getByRole('link', { name: 'Texting settings' }).click();
    await page.getByRole('heading', { name: 'Twilio account' }).waitFor();
    await audit(page, 'texting setup', scheme);
    await go('Contacts');
    await button(/Robin/).click();
    await page.getByRole('dialog').getByText(/YES received/).waitFor();
    await audit(page, 'contact dialog', scheme);
    await button('Close').click();
    await go('Messages');
    await button(/Holiday hello/).click();
    await page.getByText('Sent as one picture message.').waitFor();
    await audit(page, 'composer', scheme);
    await go('Flyers');
    await button(/^Thank you card$/).click();
    await page.getByText(/Ready for this person|Fix before sending/).first().waitFor();
    await audit(page, 'flyer editor', scheme);
    await page.getByRole('button', { name: /^Words: Thank You/ }).click();
    await audit(page, 'flyer words', scheme);
    if (scheme === 'dark') await page.screenshot({ path: join(shots, 'dark-flyer-editor.png'), fullPage: true });
    await button('← All flyers').click();
    for (const path of ['/join', '/terms', '/privacy']) {
      await visitor.goto(url + path);
      await audit(visitor, path, scheme);
      if (path === '/join') await visitor.screenshot({ path: join(shots, `${scheme}-signup.png`) });
    }
  }
  assert.deepEqual(unreadable, [], `hard-to-read text:\n${unreadable.join('\n')}`);
  step('light and dark: every screen passes the contrast check');

  // The choice under Settings wins over the device, and is remembered.
  await page.emulateMedia({ colorScheme: 'light' });
  await go('Settings');
  const lightColor = await background(page);
  await page.getByLabel('Dark', { exact: true }).check();
  const darkColor = await background(page);
  assert.notEqual(darkColor, lightColor);
  await page.reload();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  assert.equal(await background(page), darkColor, 'remembered after reload');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByLabel('Light', { exact: true }).check();
  assert.equal(await background(page), lightColor, 'light on a dark device');
  await page.getByRole('radio', { name: 'Match this device' }).check();
  assert.equal(await background(page), darkColor);
  await page.emulateMedia({ colorScheme: 'light' });
  step('appearance can follow the device or be set by hand');

  // ---- Posting straight to Facebook, Instagram, X, YouTube and TikTok, short links, the iPhone and Telnyx ----
  // Each log-in is a real round trip: to a pretend sign-in page, and back to this app without a cookie on the way. The person must
  // still be signed in when they arrive.
  await go('Social');
  await button('Accounts').click();
  const card = (name: string) => page!.locator('.card').filter({ has: page!.getByRole('heading', { name, exact: true }) });
  const connectProvider = async (title: string, id: [string, string], secret: [string, string], loginButton: string, connected: string | RegExp) => {
    const c = card(title);
    await c.getByLabel(id[0]).fill(id[1]);
    await c.getByLabel(secret[0]).fill(secret[1]);
    await c.getByRole('button', { name: 'Save app details' }).click();
    await c.getByRole('button', { name: loginButton }).and(page!.locator(':not([disabled])')).waitFor();
    await c.getByRole('button', { name: loginButton }).click();
    // Back from the other site, and still signed in.
    await page!.getByRole('navigation').waitFor();
    await page!.waitForURL(/#\/social\/connection$/);
    await card(title).getByText(connected).waitFor();
  };
  await connectProvider('Facebook and Instagram, directly', ['Meta app ID', FAKE_META.appId], ['Meta app secret', FAKE_META.appSecret], 'Log in with Facebook', '2 accounts connected.');
  await connectProvider('X, directly', ['X client ID', FAKE_X.clientId], ['X client secret', FAKE_X.clientSecret], 'Log in with X', 'Connected as @fernbakery.');
  await connectProvider('YouTube, directly', ['Google client ID', FAKE_YT.clientId], ['Google client secret', FAKE_YT.clientSecret], 'Log in with Google', 'Connected to Fern Bakery.');
  await connectProvider('TikTok, directly', ['TikTok client key', FAKE_TT.clientKey], ['TikTok client secret', FAKE_TT.clientSecret], 'Log in with TikTok', 'Connected as Fern Bakery.');
  await page.getByText('@fernbakery').first().waitFor();
  await page.screenshot({ path: join(shots, 'social-direct-accounts.png'), fullPage: true });
  assert.ok(!serverOutput.includes('PAGE-TOKEN') && !serverOutput.includes('access-'), 'no token in the log');
  step('direct posting: Facebook, Instagram, X, YouTube and TikTok each log in and come back signed in');

  // A post to a direct account: a long link made short, SmartPost's accounts set aside, and Facebook given the post to hold.
  await page.getByRole('main').getByRole('button', { name: 'New post' }).click();
  const longLink = 'https://www.example.com/products/spring-collection/very-long-name-for-a-wreath?utm_source=text&utm_campaign=spring-2027';
  await page.getByRole('textbox', { name: 'Words' }).fill(`Fresh bread today! ${longLink}`);
  await button('Make the links short').click();
  await page.getByText(/1 link\(s\) made shorter, saving \d+ characters\./).waitFor();
  const postWords = await page.getByRole('textbox', { name: 'Words' }).inputValue();
  assert.match(postWords, new RegExp(`^Fresh bread today! ${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/l/[A-Za-z0-9]{6}$`));
  await page.getByRole('checkbox', { name: /Fern Bakery Facebook/ }).check();
  await page.locator('.account input:disabled').first().waitFor();
  assert.ok(await page.getByText('A post uses accounts from one place', { exact: false }).first().isVisible());
  await page.getByRole('checkbox', { name: /@fernbakery X/ }).check();
  await page.getByText(/X bills each post/).waitFor();
  await page.getByText('Ready to schedule').waitFor();
  await page.screenshot({ path: join(shots, 'social-composer-direct.png'), fullPage: true });
  await page.getByRole('checkbox', { name: /@fernbakery X/ }).uncheck();
  await button('Review and schedule').click();
  await button('Schedule post').click();
  await page.getByRole('status').getByText(/^Scheduled for/).waitFor();
  await until('Facebook to be given the post', () => metaApi.calls.some((c) => c.path.endsWith('/feed') && c.fields.published === 'false'));
  const feed = metaApi.calls.find((c) => c.path.endsWith('/feed'))!;
  assert.match(feed.fields.message!, /Fresh bread today! http:\/\/localhost:\d+\/l\/[A-Za-z0-9]{6}$/);
  assert.ok(Number(feed.fields.scheduled_publish_time) * 1000 > Date.now(), 'held by Facebook for its time');
  assert.equal(smartpost.state.creates, 1, 'nothing went to SmartPost');
  step('direct posting: a short link, one place per post, and Facebook holds it for its time');

  // Short links: made by hand, followed by anyone, counted.
  await go('Short links');
  await page.getByLabel('The long link').fill('https://www.example.com/a/long/path/for/a/sale?utm_source=flyer&utm_medium=print');
  await page.getByLabel('A name to remember it by (optional)').fill('Sale flyer');
  await button('Make it and copy it').click();
  await page.getByText('Sale flyer').waitFor();
  const shortCode = (await page.locator('li code').first().textContent())!.match(/\/l\/([A-Za-z0-9]{6})$/)![1]!;
  const followed = await fetch(`${url}/l/${shortCode}`, { redirect: 'manual' });
  assert.equal(followed.status, 302);
  assert.equal(followed.headers.get('location'), 'https://www.example.com/a/long/path/for/a/sale?utm_source=flyer&utm_medium=print');
  assert.equal((await fetch(`${url}/l/zzzzzz`, { redirect: 'manual' })).status, 404);
  await page.reload();
  await page.getByText('1 clicks').waitFor();
  step('short links: made, followed by anyone, and counted');

  // Sending from an iPhone, or through Telnyx: chosen in setup, with the shortcut served to the phone.
  await go('Inbox');
  await page.getByRole('link', { name: 'Texting settings' }).click();
  // How texts are sent cannot change while real texting is on, and the app says so.
  const switchOff = button('Switch real texting off');
  if (await switchOff.isVisible()) {
    await page.getByRole('radio', { name: /From my own iPhone/ }).and(page.locator('[disabled]')).waitFor();
    await page.getByText('Switch real texting off to change this.').waitFor();
    await switchOff.click();
    await page.getByRole('heading', { name: 'Real texting is off' }).waitFor();
  }
  await page.getByRole('radio', { name: /From my own iPhone/ }).check();
  await page.getByRole('heading', { name: 'Your iPhone', exact: true }).waitFor();
  await button('Connect my iPhone').click();
  await page.getByText('Set up your iPhone').waitFor();
  const setupText = (await page.locator('.notice code.secret').textContent())!;
  assert.match(setupText, /^http:\/\/localhost:\d+\|sfp_[A-Za-z0-9_-]{20,}$/);
  const shortcutPage = await fetch(`${url}/shortcut`);
  assert.equal(shortcutPage.status, 200);
  const shortcutFile = Buffer.from(await (await fetch(`${url}/shortcut/Shoutfetti.shortcut`)).arrayBuffer());
  assert.ok(shortcutFile.length > 1000 && !shortcutFile.includes(Buffer.from(setupText.split('|')[1]!)), 'the file holds no key');
  assert.equal((await fetch(`${url}/hooks/phone/next`, { method: 'POST', headers: { authorization: 'Bearer sfp_wrong' }, body: '{}' })).status, 401);
  await page.screenshot({ path: join(shots, 'texting-iphone.png'), fullPage: true });
  await page.getByRole('radio', { name: /Through Telnyx/ }).check();
  await page.getByRole('heading', { name: 'Telnyx account', exact: true }).waitFor();
  await page.getByText(`${url}/hooks/telnyx`).waitFor();
  await page.getByRole('radio', { name: /Through Twilio/ }).check();
  await page.getByRole('heading', { name: 'Twilio account', exact: true }).waitFor();
  step('texting: choose your own iPhone or Telnyx, and the shortcut is served without a key');

  // ---- Moving to another instance: download a file, and put it back through the screens ----
  await go('Settings');
  await page.getByRole('heading', { name: 'Move to another Shoutfetti' }).waitFor();
  const contactsBefore = Number((await (await page.request.get(`${url}/api/migration/summary`)).json() as { counts: { contacts: number } }).counts.contacts);
  assert.ok(contactsBefore > 0, 'there is something to move');
  await page.getByLabel('Choose a passphrase (12 characters or more)').fill('an e2e passphrase here');
  await page.getByLabel('Type it again').fill('a different passphrase');
  await button('Download my data').click();
  await page.getByRole('alert').getByText('not the same', { exact: false }).waitFor();
  await page.getByLabel('Choose a passphrase (12 characters or more)').fill('an e2e passphrase here');
  await page.getByLabel('Type it again').fill('an e2e passphrase here');
  const downloaded = page.waitForEvent('download');
  await button('Download my data').click();
  const moveFile = join(dir, 'e2e-move.sfmove');
  const download = await downloaded;
  assert.match(download.suggestedFilename(), /^shoutfetti-move-\d{4}-\d{2}-\d{2}\.sfmove$/);
  await download.saveAs(moveFile);
  await page.getByText('Your download has started.', { exact: false }).waitFor();
  assert.ok(readFileSync(moveFile).length > 1000);
  assert.ok(!readFileSync(moveFile).includes(Buffer.from('mia@example.com')), 'sealed');
  // Put it back through the screens: a wrong passphrase is explained, the right one shows what is inside, and nothing changes until confirmed.
  await page.getByLabel('Move file').setInputFiles(moveFile);
  await page.getByLabel('Passphrase of the file').fill('the wrong passphrase');
  await button('Open the file').click();
  await page.getByRole('alert').getByText('wrong passphrase', { exact: false }).waitFor();
  // The file is not sent again for a second try.
  await page.getByLabel('Passphrase of the file').fill('an e2e passphrase here');
  await button('Open the file').click();
  await page.getByText(`It has ${contactsBefore} contacts`, { exact: false }).waitFor();
  assert.ok(await button('Replace everything here').isDisabled(), 'not until it is confirmed');
  await page.getByLabel('I understand this replaces everything here.').check();
  await button('Replace everything here').click();
  await page.getByText(`Done: ${contactsBefore} contacts restored.`, { exact: false }).waitFor();
  await page.getByText('Everything is switched off.', { exact: false }).waitFor();
  assert.equal(Number((await (await page.request.get(`${url}/api/migration/summary`)).json() as { counts: { contacts: number } }).counts.contacts), contactsBefore);
  // Nothing unencrypted or half unpacked is left in the data folder.
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('migration-')), []);
  step('move to another instance: download a sealed file, open it, and put it back');

  // ---- Every language, phone sized: translated, nothing left in English, nothing sideways ----
  await page.setViewportSize({ width: 375, height: 812 });
  const leftovers: string[] = [];
  const tooWide: string[] = [];
  for (const code of Object.keys(LANGUAGES)) {
    await page.evaluate((value) => localStorage.setItem('shoutfetti-language', value), code);
    await page.reload();
    await page.getByRole('navigation').waitFor();
    const words: Record<string, string> = code === 'en' ? {} : JSON.parse(readFileSync(join(root, 'i18n', `ui.${code}.json`), 'utf8'));
    const check = async (where: string) => {
      await page!.waitForLoadState('networkidle');
      const overflow: number = await page!.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) tooWide.push(`${code} ${where}: ${overflow}px`);
      // Any visible text that is an English phrase with a different translation was not translated.
      const shown = await page!.evaluate(() => {
        const texts: string[] = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent!.trim();
          const parent = node.parentElement!;
          if (text && parent.getClientRects().length && !parent.closest('.bubble, .editor, iframe, script')) texts.push(text);
        }
        for (const e of document.querySelectorAll('[aria-label], [placeholder]')) texts.push(e.getAttribute('aria-label') ?? e.getAttribute('placeholder')!);
        return texts;
      });
      for (const text of shown) if (Object.hasOwn(words, text) && words[text] !== text && text.includes(' ')) leftovers.push(`${code} ${where}: ${text}`);
    };
    const links = page.locator('nav a');
    assert.equal(await page.evaluate(() => document.documentElement.lang), code);
    for (let i = 0; i < (await links.count()); i++) {
      if (!(await links.nth(i).isVisible())) {
        await page.locator('nav .more').click();
        await check('menu');
        if (code === 'de') await page.screenshot({ path: join(shots, 'phone-de-more.png') });
      }
      const href = await links.nth(i).getAttribute('href');
      await links.nth(i).click();
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await check(href!);
      if (code === 'ja' || code === 'de') await page.screenshot({ path: join(shots, `phone-${code}-${href!.slice(2)}.png`), fullPage: true });
    }
    for (const hash of ['social/new', 'social/library', 'social/connection', 'messages/text']) {
      await page.goto(`${url}/#/${hash}`);
      await page.reload();
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await page.waitForTimeout(500);
      await check(hash);
    }
    for (const hash of ['texting']) {
      await page.goto(`${url}/#/home`);
      await page.goto(`${url}/#/${hash}`);
      for (const tab of [1, 2]) {
        await page.getByRole('main').getByRole('group').first().getByRole('button').nth(tab).click();
        await page.waitForTimeout(250);
        await check(`${hash} tab ${tab}`);
      }
    }
    await visitor.goto(`${url}/join?lang=${code}`);
    assert.ok((await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${code} sign-up page fits`);
    if (code === 'ja') await visitor.screenshot({ path: join(shots, 'ja-signup.png'), fullPage: true });
  }
  assert.deepEqual([...new Set(leftovers)].slice(0, 30), [], `still in English:\n${[...new Set(leftovers)].join('\n')}`);
  assert.deepEqual(tooWide, [], 'sideways scrolling');
  await page.evaluate(() => localStorage.setItem('shoutfetti-language', 'en'));
  await page.reload();
  await page.setViewportSize({ width: 1100, height: 850 });
  step('all nine languages: translated, and every screen fits a phone');

  const key = readFileSync(join(dir, 'backup.key'), 'utf8').trim();
  for (const secret of [FAKE_SMARTPOST_TOKEN, token, key, FAKE.authToken, FAKE_MAIL.password, 'mia@example.com', '555-0101', '+12025550101', '+12025550133', 'party?']) assert.ok(!serverOutput.includes(secret), 'server log leaks data');
  assert.deepEqual(problems, [], `browser console errors. Not found: ${notFound.join(', ')}`);
  step('no console errors, nothing sensitive in the server log');
} catch (error) {
  await page?.screenshot({ path: join(shots, 'failure.png'), fullPage: true }).catch(() => {});
  console.error(serverOutput.replace(/setup code: \S+/, 'setup code: [hidden]'));
  console.error(problems.join('\n'));
  throw error;
} finally {
  await browser.close();
  await carrier.close();
  await mailServer.close();
  await smartpost.close();
  await Promise.all([metaApi.close(), xApi.close(), youtubeApi.close(), tiktokApi.close()]);
  server.kill('SIGTERM');
  await new Promise((done) => server.once('exit', done));
  rmSync(dir, { recursive: true, force: true });
}

function listCount(): number {
  const db = openDb(dir);
  const n = listContacts(db).length;
  db.close();
  return n;
}
