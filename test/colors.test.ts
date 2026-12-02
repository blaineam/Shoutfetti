import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorName, swatchName, contrast, isReadable, NAMED_COLORS, normalizeHex, PALETTES, readableOn } from '../src/shared/colors.ts';

test('contrast follows WCAG', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
  assert.equal(contrast('#777777', '#777777'), 1);
});

test('every ready-made look is readable on its own background', () => {
  for (const p of PALETTES) {
    assert.ok(contrast(p.ink, p.paper) >= 4.5, `${p.key}: writing needs 4.5:1, has ${contrast(p.ink, p.paper).toFixed(2)}`);
    assert.ok(isReadable(p.primary, p.paper), `${p.key}: main color on background`);
    assert.ok(isReadable(p.accent, p.paper), `${p.key}: second color on background`);
  }
  assert.equal(new Set(PALETTES.map((p) => p.key)).size, PALETTES.length);
});

test('readableOn picks black or white', () => {
  assert.equal(readableOn('#ffffff'), '#111827');
  assert.equal(readableOn('#14182b'), '#ffffff');
  assert.ok(isReadable(readableOn('#6d28d9'), '#6d28d9'));
});

test('swatch names are exact for named colors and carry the code for other shades', () => {
  assert.equal(swatchName('#ffffff'), 'White');
  assert.equal(swatchName('#fff7fb'), 'White #fff7fb');
  assert.notEqual(swatchName('#fff7fb'), swatchName('#fffafc'));
});

test('any color has a name, and typed codes are cleaned up', () => {
  assert.equal(colorName('#ffffff'), 'White');
  assert.equal(colorName('#fe0000'), 'Red');
  assert.ok(NAMED_COLORS.every((c) => /^#[0-9a-f]{6}$/.test(c.hex)));
  assert.equal(normalizeHex('ABC'), '#aabbcc');
  assert.equal(normalizeHex(' #6D28D9 '), '#6d28d9');
  assert.equal(normalizeHex('#12'), null);
  assert.equal(normalizeHex('nope'), null);
});
