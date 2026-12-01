import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collect, PAGES, ROOT } from '../scripts/i18n-keys.ts';
import { createApp } from '../src/server/app.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { composeCampaign, composeConfirmation } from '../src/server/email/compose.ts';
import { saveEmailSettings } from '../src/server/email/settings.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { cleanDoc, valuesFor } from '../src/server/flyers.ts';
import { catalog } from '../src/server/i18n.ts';
import { breakUnits } from '../src/server/layout.ts';
import { prepareFlyer } from '../src/server/render.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { footerProblem, getSettings, saveSettings } from '../src/server/settings.ts';
import { confirmationText, disclosure } from '../src/server/texting/inbound.ts';
import { keywordOf, soundsLikeStop } from '../src/server/texting/keywords.ts';
import { saveTextingSettings, textingSettings } from '../src/server/texting/settings.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';
import { fromAcceptHeader, type Language, LANGUAGES, pickLanguage, translateText } from '../src/shared/i18n/core.ts';
import { mergeValues } from '../src/shared/template.ts';

const read = (page: string, language: string): Record<string, string> =>
  JSON.parse(readFileSync(join(ROOT, 'i18n', `${page}.${language}.json`), 'utf8'));
const others = (Object.keys(LANGUAGES) as Language[]).filter((l) => l !== 'en');
const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join(' ');
const COMMANDS = ['STOP', 'HELP', 'YES', 'JOIN', 'START'];
const hasWord = (text: string, word: string) => new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`).test(text);

test('the nine languages the owner ships elsewhere are all here', () => {
  assert.deepEqual(Object.keys(LANGUAGES).sort(), ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans']);
});

test('the English lists match the code (run "npm run i18n" after changing wording)', () => {
  const keys = collect();
  for (const page of PAGES) assert.deepEqual(Object.keys(read(page, 'en')), keys[page], page);
});

test('every phrase is translated, with the same placeholders and command words', () => {
  const problems: string[] = [];
  for (const page of PAGES) {
    const keys = Object.keys(read(page, 'en'));
    for (const language of others) {
      const words = read(page, language);
      for (const key of keys) {
        const value = words[key];
        const where = `${page}.${language}: ${JSON.stringify(key.slice(0, 60))}`;
        if (typeof value !== 'string' || !value.trim()) problems.push(`${where} is missing`);
        else if (placeholders(value) !== placeholders(key)) problems.push(`${where} placeholders differ: ${value.slice(0, 80)}`);
        else {
          for (const word of COMMANDS) if (hasWord(key, word) && !hasWord(value, word)) problems.push(`${where} lost ${word}`);
          if (/[{}]/.test(value.replace(/\{\w+\}/g, ''))) problems.push(`${where} has a stray brace`);
        }
      }
      for (const key of Object.keys(words)) if (!keys.includes(key)) problems.push(`${page}.${language} has an unknown key: ${key.slice(0, 60)}`);
    }
  }
  assert.deepEqual(problems.slice(0, 40), [], `${problems.length} problems`);
});

test('translations are really translated, not English copied across', () => {
  for (const page of PAGES) {
    for (const language of others) {
      const words = read(page, language);
      const sentences = Object.entries(words).filter(([key]) => key.split(' ').length >= 3);
      const same = sentences.filter(([key, value]) => key === value).map(([key]) => key);
      assert.ok(same.length <= Math.max(2, sentences.length * 0.03), `${page}.${language} left in English: ${same.slice(0, 8).join(' | ')}`);
    }
  }
});

test('automatic texts use plain apostrophes, which keeps them cheap where the language allows', () => {
  for (const language of others) {
    for (const [key, value] of Object.entries(read('public', language))) {
      if (key.startsWith('{business}:') || key.startsWith('{business}.')) assert.ok(!/[‘’“”]/.test(value), `${language}: ${value}`);
    }
  }
});

test('every flyer design fits and can be drawn in every language', () => {
  const db = openDb(':memory:');
  const names: Record<Language, string> = { en: 'Alexandria', de: 'Annemarie', es: 'María José', fr: 'Marie-Hélène', it: 'Giuseppina', ja: '佐々木美咲', ko: '김서연', 'pt-BR': 'Conceição', 'zh-Hans': '欧阳晓梅' };
  const failures: string[] = [];
  for (const language of Object.keys(LANGUAGES) as Language[]) {
    saveSettings(db, { customerLanguage: language }, 'test');
    const person = createContact(db, { firstName: names[language], language }, 'test');
    for (const design of flyerTemplates({ ...DEFAULT_STYLE_KIT, signature: 'Sunny Side Studio' }, language)) {
      for (const values of [{} as Record<string, string>, valuesFor(db, person.id)]) {
        for (const problem of prepareFlyer(db, cleanDoc(db, design.doc), values, language).problems) {
          failures.push(`${language} ${design.key}: ${problem.message}`);
        }
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('Chinese and Japanese lines break between characters, never before punctuation', () => {
  assert.deepEqual(breakUnits('新品到货，快来看看。').map((u) => u.text), ['新', '品', '到', '货，', '快', '来', '看', '看。']);
  assert.deepEqual(breakUnits('「春」の新作 Sale!').map((u) => u.text), ['「春」', 'の', '新', '作', 'Sale!']);
  assert.deepEqual(breakUnits('새로운 상품이 왔어요').map((u) => u.text), ['새로운', '상품이', '왔어요'], 'Korean breaks at spaces');
});

test('dates and names read naturally in each language', () => {
  const person = { firstName: '美咲', lastName: '佐藤', preferredName: '', birthMonth: 3, birthDay: 4, city: '', skinType: '', shade: '', favoriteProducts: '', lastOrder: '', reorderDate: '', custom: {} };
  assert.equal(mergeValues(person, 'ja').birthday, '3月4日');
  assert.equal(mergeValues(person, 'ja').full_name, '佐藤 美咲');
  assert.equal(mergeValues(person, 'zh-Hans').full_name, '佐藤美咲');
  assert.equal(mergeValues({ ...person, firstName: 'Ana', lastName: 'Lee' }, 'es').birthday, '4 de marzo');
  assert.equal(mergeValues({ ...person, firstName: 'Ana', lastName: 'Lee' }, 'ja').full_name, 'Ana Lee');
});

test('the visitor’s language is chosen sensibly', () => {
  assert.equal(pickLanguage(['zh-TW']), 'zh-Hans');
  assert.equal(pickLanguage(['pt-PT', 'en']), 'pt-BR');
  assert.equal(pickLanguage(['nl', 'de-AT']), 'de');
  assert.equal(pickLanguage(['sv']), 'en');
  assert.equal(fromAcceptHeader('en;q=0.5, fr-CA;q=0.9'), 'fr');
});

test('saved English notes and errors can be translated later, including filled-in parts', () => {
  const words = { 'Flyer: {reason}': 'Volante: {reason}', '{quoted} does not fit its box': '{quoted} no cabe', 'Opted out': 'Dado de baja', 'No {value} to opt out': 'Sin {value}', 'phone number': 'teléfono' };
  assert.equal(translateText(words, 'Opted out'), 'Dado de baja');
  assert.equal(translateText(words, 'Flyer: “Hola” does not fit its box'), 'Volante: “Hola” no cabe');
  assert.equal(translateText(words, 'No phone number to opt out'), 'Sin teléfono');
  assert.equal(translateText(words, 'Something a customer wrote'), 'Something a customer wrote');
});

test('real server messages translate in every language', () => {
  const samples = ['Opted out', 'Has not opted in to texts', 'Waiting for sending hours.', '"12" is not a phone number.', 'Same person as row 4', 'Still attached to: News. Remove it from those messages first.'];
  for (const language of others) {
    const words = catalog('ui', language);
    for (const sample of samples) assert.notEqual(translateText(words, sample), sample, `${language}: ${sample}`);
  }
});

test('customers are written to in their language, with the command words intact', async () => {
  const db = openDb(':memory:');
  saveSettings(db, { businessName: 'Test Co' }, 'test');
  saveTextingSettings(db, { contactEmail: 'o@example.com' }, 'test');
  saveEmailSettings(db, { fromName: 'T', fromAddress: 'a@t.example', postalAddress: 'PO Box 1' }, 'test');
  const app = createApp(db, loadConfig({ SHOUTFETTI_DATA: '/nonexistent' }), new SecretBox(randomBytes(32)));
  const get = (path: string, accept = '') => app.request(`http://localhost:8787${path}`, { headers: { host: 'localhost:8787', ...(accept ? { 'accept-language': accept } : {}) } });
  const english = disclosure(db, textingSettings(db), 'en');
  for (const language of others) {
    saveSettings(db, { customerLanguage: language }, 'test');
    const consent = disclosure(db, textingSettings(db), language);
    assert.notEqual(consent, english, language);
    assert.ok(consent.includes('Test Co') && consent.includes('STOP') && consent.includes('HELP'), `${language}: ${consent}`);
    const confirm = confirmationText(db, textingSettings(db), 'https://x.example', language);
    assert.ok(confirm.includes('YES') && confirm.includes(`/privacy?lang=${language}`), confirm);
    saveSettings(db, { smsFooter: getSettings(db).suggestedFooter }, 'test');
    assert.equal(footerProblem(getSettings(db)), null, `${language}: the suggested footer is acceptable`);
    for (const path of ['/join', '/terms', '/privacy']) {
      const response = await get(`${path}?lang=${language}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-language'), language);
      assert.match(await response.text(), new RegExp(`<html lang="${language}">`));
    }
    assert.match(composeCampaign(db, { subject: 's', body: 'b' }, 'https://x.example/u/1', undefined, undefined, language).html, new RegExp(`<html lang="${language}">`));
    assert.ok(composeConfirmation(db, 'https://x.example/c/1', language).text.includes('Test Co'));
  }
  saveSettings(db, { customerLanguage: 'de' }, 'test');
  assert.equal((await get('/join', 'ko-KR,ko;q=0.9')).headers.get('content-language'), 'ko', 'the browser’s language');
  assert.equal((await get('/join', 'sv')).headers.get('content-language'), 'de', 'otherwise the business default');
  assert.equal((await get('/join', 'en-US')).headers.get('content-language'), 'en');
  assert.equal((await get('/join')).headers.get('content-language'), 'de');
});

test('people can answer in their own language; stopping errs on the side of stopping', () => {
  for (const [body, meaning] of [['Sí', 'yes'], ['oui!', 'yes'], ['はい', 'yes'], ['네', 'yes'], ['是', 'yes'], ['Alto', 'stop'], ['配信停止', 'stop'], ['退订', 'stop'], ['수신거부', 'stop'], ['arrêt', 'stop']] as const) {
    assert.equal(keywordOf(body), meaning, body);
  }
  for (const body of ['no me manden más mensajes', 'merci de me désinscrire', 'bitte keine Nachrichten mehr', 'もう送らないでください', '请不要再发了，别再发']) {
    assert.ok(soundsLikeStop(body), body);
  }
});

test('several reasons joined together are each translated, in order', async () => {
  const { translateText } = await import('../src/shared/i18n/core.ts');
  const { readFileSync: read } = await import('node:fs');
  const german = JSON.parse(read(new URL('../i18n/ui.de.json', import.meta.url), 'utf8'));
  const english = ['Choose at least one account.', 'YouTube needs a title.', 'Facebook (Shop) does not take GIFs.'];
  const expected = [german[english[0]!], german[english[1]!], german['{account} does not take GIFs.'].replace('{account}', 'Facebook (Shop)')];
  assert.equal(translateText(german, english.join('; ')), expected.join('; '));
  // A name that itself holds a semicolon stays in one piece.
  assert.equal(translateText(german, 'Ana; Bo does not take GIFs.'), german['{account} does not take GIFs.'].replace('{account}', 'Ana; Bo'));
});
