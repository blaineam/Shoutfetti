// Takes the pictures used in the documentation, from the real app with made-up data, in light and
// dark. Run "npm run build" first.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { openDb } from '../src/server/db.ts';
import { seedDemo } from './demo-data.ts';
import { seedSocial } from './demo-social.ts';
import { startFakeSmartPost } from './fake-smartpost.ts';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'docs/images');
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-shots-'));
const smartpost = await startFakeSmartPost();
const db = openDb(dir);
await seedDemo(db);
await seedSocial(db, dir, smartpost.url);
db.close();

const port = await new Promise<number>((done) => {
  const probe = createServer().listen(0, () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});
const url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], {
  cwd: root, env: { ...process.env, SHOUTFETTI_SMARTPOST_API: smartpost.url, SHOUTFETTI_DATA: dir, SHOUTFETTI_ENCRYPTION: 'off', SHOUTFETTI_PORT: String(port), SHOUTFETTI_ORIGIN: url },
});
const code = await new Promise<string>((done, fail) => {
  let text = '';
  setTimeout(() => fail(new Error(`The server did not start:\n${text}`)), 15000).unref();
  server.stdout.on('data', (chunk) => {
    text += chunk;
    const found = text.match(/setup code: (\S+)/);
    if (found) done(found[1]!);
  });
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 780 } })).newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto(url);
  await page.getByLabel('Setup code').fill(code);
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await page.getByLabel('I saved these codes').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { level: 1, name: 'Welcome' }).waitFor();
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2 })).newPage();

  const settle = async (target: Page) => {
    await target.waitForLoadState('networkidle');
    // Pictures that are off screen or hidden would otherwise never load.
    await target.evaluate(() => { for (const i of document.images) i.loading = 'eager'; });
    await target.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0)).catch(async (error: Error) => {
      const broken = await target.evaluate(() => [...document.images].filter((i) => !i.complete || !i.naturalWidth).map((i) => `${i.src} ${i.complete}`));
      throw new Error(`${error.message} on ${target.url()}: ${broken.join(', ')}`);
    });
    await target.waitForTimeout(600);
  };
  const go = async (name: string) => {
    await page.goto(`${url}/#/${name}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await settle(page);
  };
  /** Extra pictures at phone, tablet and computer widths, for checking layout by eye. Not for the documentation. */
  const look = async (target: Page, scheme: string) => {
    const folder = join(root, 'test-output/look');
    mkdirSync(folder, { recursive: true });
    const sizes = [['phone', 390, 844], ['tablet', 834, 1112], ['wide', 1440, 900]] as const;
    for (const [name, width, height] of sizes) {
      await target.setViewportSize({ width, height });
      for (const route of ['home', 'social', 'social/new', 'messages/text', 'contacts', 'texting', 'social/connection', 'social/library', 'settings', 'history']) {
        await target.goto(`${url}/#/${route}`);
        await target.reload();
        await target.getByRole('heading', { level: 1 }).waitFor();
        await settle(target);
        const over = await target.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (over > 0) console.log(`SIDEWAYS ${name} ${route} by ${over}px`);
        await target.screenshot({ path: join(folder, `${name}-${route.replace('/', '-')}-${scheme}.png`), fullPage: name !== 'wide' });
      }
      if (name === 'phone') {
        await target.getByRole('button', { name: 'More' }).click();
        await target.screenshot({ path: join(folder, `phone-more-${scheme}.png`) });
      }
    }
    await target.setViewportSize({ width: 1100, height: 780 });
  };
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await phone.emulateMedia({ colorScheme: scheme });
    const shoot = async (name: string) => {
      await settle(page);
      await page.screenshot({ path: join(out, `${name}-${scheme}.png`) });
    };
    await go('home');
    await shoot('home');
    await go('social');
    await page.getByRole('heading', { name: 'Posts that need you' }).waitFor();
    // Show the month with the most planned, so the picture is not an empty calendar at a month's end.
    const planned = await page.locator('.cal-post').count();
    await page.getByRole('button', { name: 'Next month' }).click();
    if ((await page.locator('.cal-post').count()) <= planned) await page.getByRole('button', { name: 'Previous month' }).click();
    await page.locator('.calendar').evaluate((e) => e.scrollIntoView());
    await shoot('social');
    await go('social/new');
    await page.getByRole('textbox', { name: 'Words' }).fill('Pamper party this weekend! Come try the new spring colors.');
    await page.getByRole('checkbox', { name: /Instagram/ }).check();
    await page.getByRole('checkbox', { name: /Facebook/ }).check();
    await page.getByRole('button', { name: 'From my library' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /pamper-party/ }).click();
    await page.getByText('Ready to schedule').waitFor();
    await shoot('social-composer');
    page.once('dialog', (d) => void d.accept());
    await phone.goto(url);
    await go('contacts');
    await shoot('contacts');
    await go('messages');
    await page.getByRole('button', { name: /Party invitation/ }).click();
    await page.getByText('Sent as one picture message.').waitFor();
    await shoot('composer');
    await page.getByRole('heading', { name: 'Preview' }).evaluate((e) => e.scrollIntoView());
    await shoot('preview');
    await go('flyers');
    await page.getByRole('button', { name: 'New flyer' }).click();
    await page.getByRole('dialog').getByRole('button').nth(3).waitFor();
    await shoot('designs');
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: /^Spring pamper party$/ }).click();
    await page.getByText('Ready for this person').waitFor();
    await page.getByRole('button', { name: /^Words: Pamper Party/ }).click();
    await shoot('flyer-editor');
    await page.getByRole('button', { name: '← All flyers' }).click();
    await page.getByRole('button', { name: 'New flyer' }).click();
    const picker = page.getByRole('dialog');
    await picker.getByLabel('Size').selectOption({ label: 'Facebook cover' });
    await picker.getByRole('button', { name: /^Spring$/ }).waitFor();
    await settle(page);
    await shoot('designs-covers');
    await picker.getByLabel('Size').selectOption({ label: 'Profile picture' });
    await picker.getByLabel(/Frame only/).check();
    await picker.getByRole('button', { name: /^Spring$/ }).waitFor();
    await settle(page);
    await shoot('designs-frames');
    await page.getByRole('button', { name: 'Close' }).click();
    await go('labels');
    await page.getByLabel('Your name or business').fill('Pat Miller');
    await page.getByLabel('Street').first().fill('77 Birch Street');
    await page.getByLabel('City').first().fill('Springfield');
    await page.getByLabel('State or region').first().fill('IL');
    await page.getByLabel('Postal code').first().fill('62704');
    await page.getByRole('img', { name: 'Sheet 1 of 1' }).waitFor();
    await settle(page);
    await shoot('labels');
    await go('texting');
    await page.getByText('can I bring a friend?').waitFor();
    await shoot('inbox');
    await go('bulk');
    await page.getByLabel('CSV or vCard file').setInputFiles({
      name: 'new.csv', mimeType: 'text/csv',
      buffer: Buffer.from('first_name,last_name,phone,birthday\nNia,Okafor,202-555-0120,6/9\nDana,Reyes,202-555-0199,\nBad,Row,12,\n'),
    });
    await page.getByRole('button', { name: 'Preview' }).click();
    await page.getByText('Preview: nothing has changed yet').waitFor();
    await shoot('import');
    if (process.env.SHOUTFETTI_LOOK) await look(page, scheme);
    await phone.goto(`${url}/join`);
    await phone.screenshot({ path: join(out, `signup-${scheme}.png`) });
  }
  console.log(`Saved screenshots to ${out}`);
} finally {
  await browser.close();
  server.kill('SIGTERM');
  await new Promise((done) => server.once('exit', done));
  rmSync(dir, { recursive: true, force: true });
  await smartpost.close();
}

// The sheet of built-in designs.
const sheet = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/contact-sheet.ts'], { cwd: root, stdio: 'ignore' });
await new Promise((done) => sheet.once('exit', done));
copyFileSync(join(root, 'test-output/templates.jpg'), join(out, 'designs-sheet.jpg'));
