import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countSegments } from '../src/shared/segments.ts';
import { findLeftover, mergeValues, type MergeSource, type Part, render, validateParts } from '../src/shared/template.ts';

const person = (over: Partial<MergeSource> = {}): MergeSource => ({
  firstName: '', lastName: '', preferredName: '', birthMonth: null, birthDay: null, city: '', skinType: '',
  shade: '', favoriteProducts: '', lastOrder: '', reorderDate: '', custom: {}, ...over,
});
const text = (value: string): Part => ({ type: 'text', text: value });
const first = (fallback: string): Part => ({ type: 'field', field: 'first_name', fallback });

test('uses the value, preferring the preferred name', () => {
  const parts = [text('Hi '), first('friend'), text('!')];
  assert.equal(render(parts, mergeValues(person({ firstName: 'Dana' }))).text, 'Hi Dana!');
  assert.equal(render(parts, mergeValues(person({ firstName: 'Deborah', preferredName: 'Debbie' }))).text, 'Hi Debbie!');
  assert.equal(render(parts, mergeValues(person())).text, 'Hi friend!');
});

test('an empty fallback leaves no stray spaces or commas', () => {
  const none = mergeValues(person());
  assert.equal(render([text('Hi '), first(''), text(', big news')], none).text, 'Hi, big news');
  assert.equal(render([text('Hello '), first(''), text(' and welcome')], none).text, 'Hello and welcome');
  assert.equal(render([first(''), text(', we miss you')], none).text, 'we miss you');
  assert.equal(render([text('See you soon, '), first(''), text('!')], none).text, 'See you soon!');
});

test('text away from an empty value is left exactly as typed', () => {
  assert.equal(render([text('Sale :)  Two  spaces '), first('pal')], mergeValues(person())).text, 'Sale :)  Two  spaces pal');
});

test('phrases switch or disappear', () => {
  const greeting: Part = { type: 'phrase', needs: 'first_name', before: 'Hi ', showValue: true, after: ',', otherwise: 'Hi there,' };
  const birthday: Part = { type: 'phrase', needs: 'birthday', before: 'Your birthday is coming up!', showValue: false, after: '', otherwise: '' };
  const parts = [greeting, text(' '), birthday, text(' Come see us.')];
  assert.equal(render(parts, mergeValues(person())).text, 'Hi there, Come see us.');
  assert.equal(
    render(parts, mergeValues(person({ firstName: 'Ana', birthMonth: 3, birthDay: 4 }))).text,
    'Hi Ana, Your birthday is coming up! Come see us.',
  );
});

test('junk values from spreadsheets count as missing', () => {
  for (const junk of ['N/A', 'null', 'undefined', '#N/A', '-']) {
    assert.equal(render([text('Hi '), first('friend')], mergeValues(person({ firstName: junk }))).text, 'Hi friend');
  }
});

test('nothing that looks like a placeholder can pass', () => {
  for (const bad of ['{first}', 'Hi {{name}}', 'x }', '<<NAME>>', '%FIRSTNAME%', '[First Name]', '[name]']) {
    assert.ok(findLeftover(bad), bad);
    assert.ok(render([text(bad)], {}).blocked, bad);
    assert.ok(validateParts([text(bad)], []).length, bad);
  }
  // Even when it arrives inside a contact's own data or a fallback.
  assert.ok(render([text('Hi '), first('friend')], mergeValues(person({ firstName: '{first_name}' }))).blocked);
  assert.ok(render([first('{x}')], mergeValues(person())).blocked);
  assert.equal(render([text('50% off [today only] 100% fun')], {}).blocked, null);
});

test('private notes and unknown details cannot be merged', () => {
  assert.ok(validateParts([{ type: 'field', field: 'notes', fallback: '' }], []).length);
  assert.ok(validateParts([{ type: 'field', field: 'custom:Hobby', fallback: '' }], []).length);
  assert.deepEqual(validateParts([{ type: 'field', field: 'custom:Hobby', fallback: '' }], ['Hobby']), []);
  assert.ok(validateParts([{ type: 'field', field: 'first_name' }], []).length, 'a fallback is required');
  assert.equal(render([{ type: 'field', field: 'constructor', fallback: 'safe' }], {}).text, 'safe');
});

test('counts text segments', () => {
  assert.deepEqual(countSegments('a'.repeat(160)), { encoding: 'GSM-7', segments: 1 });
  assert.deepEqual(countSegments('a'.repeat(161)), { encoding: 'GSM-7', segments: 2 });
  assert.deepEqual(countSegments('€'.repeat(80)), { encoding: 'GSM-7', segments: 1 });
  assert.deepEqual(countSegments('é'.repeat(100) + '🎉'), { encoding: 'UCS-2', segments: 2 });
  assert.equal(countSegments('x'.repeat(66) + '🎉' + 'x'.repeat(3)).segments, 2);
});
