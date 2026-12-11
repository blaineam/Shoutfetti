// A brand-new user, start to finish: the real "npm run setup" command, then the whole setup
// guide in headless Chrome against the pretend services. Uses throwaway folders, and a PATH
// without "open", so no real browser window or background service is ever started.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { answersOk, copyApp } from '../src/setup/host.ts';
import { LANGUAGES } from '../src/shared/i18n/core.ts';
import { stepsFor } from '../src/shared/wizard.ts';
import { lowContrast } from './contrast.ts';
import { FAKE_SMARTPOST_TOKEN, startFakeSmartPost } from './fake-smartpost.ts';
import { FAKE_MAIL, startFakeSmtp } from './fake-smtp.ts';
import { FAKE, startFakeTwilio } from './fake-twilio.ts';

const root = resolve(import.meta.dirname, '..');
const shots = join(root, 'test-output/setup');
mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-setup-'));
const home = join(dir, 'home');
const data = join(dir, 'data');
mkdirSync(home);
mkdirSync(data);
const port = await new Promise<number>((done) => {
  const probe = createServer().listen(0, () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});
writeFileSync(join(data, 'config.json'), JSON.stringify({ port }));
const url = `http://localhost:${port}`;
const carrier = await startFakeTwilio();
const mail = await startFakeSmtp();
const smartpost = await startFakeSmartPost();
const env: NodeJS.ProcessEnv = {
  HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: `${dirname(process.execPath)}:/bin`,
  SHOUTFETTI_DATA: data, SHOUTFETTI_ENCRYPTION: 'off', SHOUTFETTI_TWILIO_API: carrier.origin, SHOUTFETTI_SMARTPOST_API: smartpost.url,
};

// The background service runs a copy of the app, so prove a copy has everything it needs.
{
  const copy = join(dir, 'copy');
  copyApp(root, copy);
  const alone = join(dir, 'copy-data');
  const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(copy, 'src/server/index.ts')],
    { cwd: copy, env: { ...env, SHOUTFETTI_DATA: alone, SHOUTFETTI_ENCRYPTION: 'off', SHOUTFETTI_PORT: String(port) } });
  try {
    assert.ok(await answersOk(`${url}/healthz`, 30), 'the copy starts');
    const html = await (await fetch(url)).text();
    const script = html.match(/src="([^"]+\.js)"/)![1]!;
    assert.equal((await fetch(url + script)).status, 200);
  } finally {
    const gone = new Promise((done) => server.once('exit', done));
    server.kill();
    await gone;
  }
  console.log('✔ the copy that runs in the background starts on its own');
}

const setup = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/setup.ts'], { cwd: root, env, detached: true });
let output = '';
const answered = new Set<string>();
const code = await new Promise<string>((done, fail) => {
  const timer = setTimeout(() => fail(new Error(`Setup did not finish.\n${output}`)), 90_000);
  for (const stream of [setup.stdout, setup.stderr]) {
    stream.on('data', (chunk) => {
      output += chunk;
      for (const [question, answer] of [['Type 1, 2 or 3:', '1']] as const) {
        if (output.includes(question) && !answered.has(question)) {
          answered.add(question);
          setup.stdin.write(`${answer}\n`);
        }
      }
      const found = output.match(/go to \S+ and enter:\s+([A-Z0-9-]+)/);
      if (found) {
        clearTimeout(timer);
        done(found[1]!);
      }
    });
  }
  setup.on('exit', (status) => fail(new Error(`Setup stopped (${status}).\n${output}`)));
});
console.log('✔ npm run setup: asked, built and started on this computer only');
assert.equal(JSON.parse(readFileSync(join(data, 'config.json'), 'utf8')).origin, url);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const problems: string[] = [];
const step = (name: string) => console.log(`✔ ${name}`);
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  // 409 is how the app says "not yet", which this test causes on purpose.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[139]/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  let asked = '';
  page.on('dialog', (d) => { asked = d.message(); void d.accept(); });
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const button = (name: string | RegExp) => page!.getByRole('button', { name });
  const title = (name: string) => page!.getByRole('heading', { level: 1, name }).waitFor();
  const unreadable: string[] = [];
  const look = async (name: string) => {
    await page!.waitForLoadState('networkidle');
    const sideways: number = await page!.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(sideways <= 0, `${name} scrolls sideways by ${sideways}px`);
    for (const scheme of ['dark', 'light'] as const) {
      await page!.emulateMedia({ colorScheme: scheme });
      for (const found of await lowContrast(page!)) unreadable.push(`${scheme} ${name}: ${found}`);
      await page!.screenshot({ path: join(shots, `${name}-${scheme}.png`), fullPage: true });
    }
  };

  // The address setup puts in the browser: the code is filled in, then removed from the bar.
  await page.goto(`${url}/#setup=${code}`);
  await page.getByLabel('Setup code').waitFor();
  assert.equal(await page.getByLabel('Setup code').inputValue(), code);
  assert.ok(!page.url().includes(code));
  await button('Create passkey').click();
  await page.getByLabel('I saved these codes').check();
  await button('Continue').click();
  await title('Welcome');
  await page.getByText('Practice mode: nothing is texted, emailed or posted.').waitFor();
  await look('1-welcome');
  await button('Start').click();
  step('the code arrives filled in, and a new installation opens the guide');

  await title('Your business');
  await page.getByLabel('Business name, as customers know it').fill('Sunny Side Studio');
  await look('2-business');
  await button('Save and continue').click();

  await title('Your contacts');
  await page.getByLabel('CSV or vCard file').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('first_name,phone\nDana,202-555-0101\n') });
  await button('Preview').click();
  await button('Apply 1 changes').click();
  await page.getByText('Contacts so far: 1').waitFor();
  await look('3-contacts');
  await button('Continue').click();
  step('business name, footer and a contact import');

  await title('Social accounts');
  await button('Connect an account').click();
  await button(/SmartPost/).click();
  await page.getByLabel('SmartPost API token').fill(FAKE_SMARTPOST_TOKEN);
  await button(/^Connect$/).click();
  await button('Switch posting on').click();
  await page.getByRole('heading', { name: 'Social posting is ON' }).waitFor();
  await look('4-social');
  // Leaving and coming back keeps the place.
  await page.getByRole('link', { name: 'Finish later' }).click();
  await title('Home');
  await page.goto(`${url}/#/setup`);
  await title('Social accounts');
  await button('Continue').click();
  step('social connected and switched on; "Finish later" keeps the place');

  await title('Email');
  await page.getByText('Customers cannot reach this installation yet.').waitFor();
  await page.getByLabel('Who sends your email?').selectOption('gmail');
  assert.equal(await page.getByLabel('SMTP server').count(), 0, 'a known provider needs no server details');
  await page.getByText('app password', { exact: false }).first().waitFor();
  await page.getByLabel('Who sends your email?').selectOption('other');
  await page.getByLabel('From name').fill('Sunny Side Studio');
  await page.getByLabel('From address (on your own domain)').fill('news@sunny.example');
  await page.getByLabel('Postal address', { exact: false }).fill('PO Box 12, Springfield');
  await page.getByLabel('SMTP server').fill('localhost');
  await page.getByLabel('SMTP port').fill(String(mail.port));
  await page.getByLabel('Sending security').selectOption('none');
  await page.getByLabel('SMTP user name').fill(FAKE_MAIL.username);
  await page.getByLabel('SMTP password').fill('wrong-password');
  await button('Save and test').click();
  await page.getByRole('alert').waitFor();
  await page.getByLabel('SMTP password').fill(FAKE_MAIL.password);
  await button('Save and test').click();
  await page.getByRole('status').getByText('The mail connection works.').waitFor();
  assert.ok(await button('Switch real email on').isDisabled(), 'switching on needs the confirmation');
  await look('5-email');
  await button('Continue').click();
  assert.equal(mail.received.length, 0, 'testing a connection sends nothing');
  step('email: a wrong password is explained; the connection is tested and left off');

  await title('Texting');
  await page.getByLabel('Contact email (shown on your terms pages)').fill('owner@example.com');
  await page.getByLabel('Your cell: replies are forwarded here').fill('202-555-0150');
  await page.getByLabel('Account SID').fill(FAKE.accountSid);
  await page.getByLabel('Auth Token').fill(FAKE.authToken);
  await button('Find my numbers').click();
  await page.getByRole('radio', { name: /\+12025550198/ }).check();
  await button('Use this number').click();
  await page.getByText('https://other.example/incoming').waitFor();
  assert.equal(carrier.state.webhookChanges.length, 0, 'nothing in Twilio changes without a click');
  await look('6-texting-replace');
  await button('Replace it with Shoutfetti').click();
  await page.getByText('Incoming texts to this number come to Shoutfetti.').waitFor();
  assert.match(asked, /Replace it\?/);
  assert.equal(carrier.state.webhookChanges.length, 1);
  assert.equal(carrier.state.webhookChanges[0]!.form.SmsUrl, `${url}/hooks/twilio/inbound`);
  await page.getByLabel('Twilio has approved my texting campaign', { exact: false }).waitFor();
  assert.ok(await button('Switch real texting on').isDisabled());
  assert.equal(carrier.sends.length, 0);
  await look('7-texting-connected');
  await button('Continue').click();
  step('texting: numbers found, another app’s connection shown before replacing, nothing sent');

  await title('Ready');
  await page.getByText('Connected, switched off').first().waitFor();
  await look('8-ready');
  await button('Write my first post').click();
  await title('New post');
  step('summary, then straight into a first post');
  assert.deepEqual(unreadable, [], `hard-to-read text:\n${unreadable.join('\n')}`);

  // Every step in every language, phone sized.
  const leftovers: string[] = [];
  await page.emulateMedia({ colorScheme: 'light' });
  for (const language of Object.keys(LANGUAGES)) {
    const words: Record<string, string> = language === 'en' ? {} : JSON.parse(readFileSync(join(root, 'i18n', `ui.${language}.json`), 'utf8'));
    await page.evaluate((value) => localStorage.setItem('shoutfetti-language', value), language);
    for (const name of stepsFor(['social', 'email', 'texting'])) {
      await page.evaluate((to) => fetch('/api/wizard', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step: to }) }).then((r) => r.status), name);
      await page.goto(`${url}/#/setup`);
      await page.reload();
      await page.locator('.wizard h1').waitFor();
      await page.waitForLoadState('networkidle');
      const sideways: number = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(sideways <= 0, `${language} ${name} scrolls sideways by ${sideways}px`);
      const shown = await page.evaluate(() => {
        const texts: string[] = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent!.trim();
          if (text && node.parentElement!.getClientRects().length && !node.parentElement!.closest('script')) texts.push(text);
        }
        return texts;
      });
      for (const text of shown) if (Object.hasOwn(words, text) && words[text] !== text && text.includes(' ')) leftovers.push(`${language} ${name}: ${text}`);
      if (language === 'de' || language === 'ja') await page.screenshot({ path: join(shots, `${language}-${name}.png`), fullPage: true });
    }
  }
  assert.deepEqual([...new Set(leftovers)], [], 'still in English');
  step('every step fits a phone and is translated in all nine languages');

  for (const secret of [FAKE.authToken, FAKE_MAIL.password, FAKE_SMARTPOST_TOKEN]) assert.ok(!output.includes(secret), 'setup output leaks a secret');
  assert.deepEqual(problems, [], 'browser console errors');
  step('no console errors, no secrets in the output');
} catch (error) {
  await page?.screenshot({ path: join(shots, 'failure.png'), fullPage: true }).catch(() => {});
  console.error(problems.join('\n'));
  throw error;
} finally {
  await browser.close();
  // The whole group, so the server that setup started stops too.
  process.kill(-setup.pid!, 'SIGTERM');
  await new Promise((done) => setTimeout(done, 800));
  await Promise.all([carrier.close(), mail.close(), smartpost.close()]);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
