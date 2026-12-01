import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { labelThemes } from '../src/server/flyer-templates.ts';
import { addressLines, buildLabels, cleanJob, getLabelDefaults, saveLabelDefaults, sheetOf } from '../src/server/labels.ts';
import { Pdf } from '../src/server/pdf.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { defaultJob, emptyAddress, SHEETS } from '../src/shared/labels.ts';

const from = { ...emptyAddress(), name: 'Pat Miller', street: '77 Birch Street', city: 'Springfield', region: 'IL', postalCode: '62704' };
const job = (over: Record<string, unknown> = {}) => ({ ...defaultJob(), from, ...over });
const text = (pdf: Buffer) => pdf.toString('latin1');

/** Every picture placed on a page: x and y in points from the top left, and its size. */
function placements(pdf: Buffer, pageHeight = 792) {
  return [...text(pdf).matchAll(/q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm \/Im\d+ Do Q/g)].map((m) => ({
    width: Number(m[1]), height: Number(m[2]), x: Number(m[3]), y: pageHeight - Number(m[4]) - Number(m[2]),
  }));
}

test('the PDF is well formed: every table entry points at its object', () => {
  const pdf = new Pdf();
  const picture = pdf.addPicture(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 1, 1);
  pdf.addPage(612, 792, [{ picture, x: 10, y: 20, width: 30, height: 40 }], [{ x: 1, y: 1, width: 5, height: 5 }]);
  pdf.addPage(612, 792, [{ picture, x: 10, y: 20, width: 30, height: 40 }]);
  const bytes = pdf.build('A title (with) \\ odd chars é');
  const body = text(bytes);
  assert.match(body, /^%PDF-1\.4/);
  assert.match(body, /\/PrintScaling \/None/);
  assert.match(body, /\/Count 2/);
  const table = Number(body.match(/startxref\n(\d+)\n%%EOF\n$/)![1]);
  assert.ok(body.slice(table).startsWith('xref\n0 '));
  const entries = [...body.slice(table).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
  entries.forEach((offset, i) => assert.ok(body.slice(offset).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`));
  assert.ok(!body.includes('odd chars é'), 'the title stays plain ASCII');
  assert.equal([...body.matchAll(/\/Type \/XObject/g)].length, 1, 'a repeated picture is stored once');
});

test('every listed sheet fits its paper, with margins that match how it is cut', () => {
  for (const sheet of SHEETS) {
    sheetOf({ sheet: sheet.key, paper: 'letter' });
    const right = 8.5 - (sheet.left + (sheet.across - 1) * sheet.hPitch + sheet.width);
    const bottom = 11 - (sheet.top + (sheet.down - 1) * sheet.vPitch + sheet.height);
    assert.ok(Math.abs(right - sheet.left) < 0.01, `${sheet.key} side margins`);
    assert.ok(Math.abs(bottom - sheet.top) < 0.01, `${sheet.key} top and bottom`);
  }
});

test('a sheet of return labels fills every slot, in the right places, from the chosen start', async () => {
  const db = openDb(':memory:');
  const whole = (await buildLabels(db, job({ sheet: '5160' }), { pdf: true })) as { pdf: Buffer };
  const all = placements(whole.pdf);
  assert.equal(all.length, 30);
  assert.deepEqual(all[0], { width: 189, height: 72, x: 13.5, y: 36 }, 'first label: 3/16 in from the side, 1/2 in from the top');
  assert.deepEqual(all[1], { width: 189, height: 72, x: 211.5, y: 36 });
  assert.deepEqual(all[3], { width: 189, height: 72, x: 13.5, y: 108 }, 'the next row is 1 inch down');
  assert.equal([...text(whole.pdf).matchAll(/\/Type \/XObject/g)].length, 1, 'one drawing is reused for the whole sheet');

  const partly = (await buildLabels(db, job({ sheet: '5160', startAt: 8 }), { pdf: true })) as { pdf: Buffer };
  const rest = placements(partly.pdf);
  assert.equal(rest.length, 23, 'the used labels are left blank');
  assert.deepEqual(rest[0], { width: 189, height: 72, x: 211.5, y: 36 + 72 * 2 });

  const more = (await buildLabels(db, job({ sheet: '5163', copies: 11 }), { pdf: true })) as { pdf: Buffer; preview: { sheetCount: number } };
  assert.equal(more.preview.sheetCount, 2);
  assert.match(text(more.pdf), /\/Count 2/);
});

test('shipping labels: people without a full address are listed, never guessed at, and nothing is stored', async () => {
  const db = openDb(':memory:');
  const good = createContact(db, { firstName: 'Dana', lastName: 'Whitfield', street: '12 Oak Lane', city: 'Austin', region: 'TX', postalCode: '78701' }, 't');
  const noStreet = createContact(db, { firstName: 'Lee', lastName: 'Chen', city: 'Reno' }, 't');
  const longOne = createContact(db, { firstName: 'Alexandria', lastName: 'Montgomery-Featherstonehaugh', street: '4500 Very Long Boulevard Northwest Suite 1200', city: 'Winston-Salem', region: 'NC', postalCode: '27101' }, 't');
  const built = (await buildLabels(db, job({ kind: 'shipping', copies: 1, sheet: '5163', contactIds: [good.id, noStreet.id, longOne.id], message: 'special' }), { pdf: true })) as { pdf: Buffer; preview: any };
  assert.equal(built.preview.labels, 2);
  assert.deepEqual(built.preview.skipped.map((s: any) => s.label), ['Lee Chen']);
  assert.equal(placements(built.pdf).length, 2);
  assert.equal([...text(built.pdf).matchAll(/\/Type \/XObject/g)].length, 2, 'each person gets their own drawing');
  // Addresses are drawn as pictures and forgotten: they are not in the PDF text or the log.
  assert.ok(!text(built.pdf).includes('Whitfield'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit WHERE detail LIKE '%Whitfield%'").get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM settings WHERE value LIKE '%Whitfield%'").get()?.n, 0);
  await assert.rejects(buildLabels(db, job({ kind: 'shipping', copies: 1, contactIds: [noStreet.id] }), { pdf: false }), /no addresses|no labels/i);
});

test('every design draws on every sheet, with a name that has accents', async () => {
  const db = openDb(':memory:');
  const accent = { ...from, name: 'Zoë Łukasz-Peña', street: '9 Rue de l’Église' };
  for (const sheet of SHEETS) {
    for (const theme of labelThemes()) {
      const built = (await buildLabels(db, job({ sheet: sheet.key, theme: theme.key, from: accent, copies: 1 }), { pdf: false })) as any;
      assert.deepEqual(built.preview.skipped, [], `${theme.key} on ${sheet.key}`);
    }
  }
});

test('the label job is checked: sheet, design, message, paper, and a custom sheet that does not fit', () => {
  const db = openDb(':memory:');
  assert.throws(() => cleanJob(db, job({ sheet: '9999' })), /not valid/);
  assert.throws(() => cleanJob(db, job({ theme: 'no-such' })), /not valid/);
  assert.throws(() => cleanJob(db, job({ message: 'rude' })), /not valid/);
  assert.throws(() => cleanJob(db, job({ kind: 'other' })), /not valid/);
  assert.throws(() => cleanJob(db, job({ sheet: '5160', startAt: 31 })), /not valid/);
  const custom = { across: 3, down: 10, width: 2.625, height: 1, top: 0.5, left: 0.1875, hPitch: 2.75, vPitch: 1 };
  assert.equal(cleanJob(db, job({ sheet: 'custom', custom })).sheet, 'custom');
  assert.throws(() => cleanJob(db, job({ sheet: 'custom', custom: { ...custom, across: 4 } })), /do not fit/);
  assert.throws(() => cleanJob(db, job({ sheet: 'custom', custom: { ...custom, hPitch: 1 } })), /overlap/);
  assert.throws(() => cleanJob(db, job({ sheet: 'custom', custom: { ...custom, width: 'wide' } })), /not valid/);
  assert.equal(cleanJob(db, job({ sheet: 'custom', paper: 'a4', custom: { ...custom, left: 0.1 } })).paper, 'a4');
  const messy = cleanJob(db, job({ from: { ...from, name: '  Pat\n\tMiller  ', street: 'x'.repeat(500) } }));
  assert.equal(messy.from.name, 'Pat Miller');
  assert.equal(messy.from.street.length, 80);
});

test('addresses are written the way an envelope expects', () => {
  assert.deepEqual(addressLines({ ...from, street2: 'Apt 4', country: 'Canada' }), ['Pat Miller', '77 Birch Street', 'Apt 4', 'Springfield, IL 62704', 'CANADA']);
  assert.deepEqual(addressLines({ ...emptyAddress(), street: '1 A St', postalCode: '12345' }), ['1 A St', '12345']);
});

test('the return address and choices are remembered, but only after the job is valid', () => {
  const db = openDb(':memory:');
  assert.equal(getLabelDefaults(db).sheet, '5160');
  saveLabelDefaults(db, { sheet: '5163', theme: 'birthday', from, showFrom: false }, 'test');
  const saved = getLabelDefaults(db);
  assert.equal(saved.sheet, '5163');
  assert.equal(saved.from.street, '77 Birch Street');
  assert.equal(saved.showFrom, false);
  assert.throws(() => saveLabelDefaults(db, { sheet: 'nope', from }, 'test'), /not valid/);
});

test('labels API: reading, printing and saving need the right permissions', async () => {
  const db = openDb(':memory:');
  const app = createApp(db, loadConfig({ SHOUTFETTI_DATA: '/nonexistent' }), new SecretBox(randomBytes(32)));
  const token = (scopes: string[]) => ({ authorization: `Bearer ${createToken(db, { name: 't', scopes }).token}` });
  const reader = token(['read']);
  const editor = token(['read', 'edit']);
  const call = (path: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    app.request(`http://localhost:8787${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { host: 'localhost:8787', 'content-type': 'application/json', ...headers } });
  assert.equal((await call('/api/labels', {})).status, 401);
  const info = await (await call('/api/labels', reader)).json();
  assert.equal(info.sheets.length, SHEETS.length);
  assert.ok(info.themes.length >= 50);
  const pdf = await call('/api/labels/pdf', reader, 'POST', job());
  assert.equal(pdf.status, 200, await pdf.clone().text());
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.headers.get('x-labels'), '30');
  assert.ok((await pdf.text()).startsWith('%PDF-1.4'));
  assert.equal((await call('/api/labels/pdf', reader, 'POST', job({ sheet: 'nope' }))).status, 400);
  assert.equal((await call('/api/labels/preview', reader, 'POST', job())).status, 200);
  assert.equal((await call('/api/labels/settings', reader, 'PUT', { sheet: '5160', from })).status, 403);
  assert.equal((await call('/api/labels/settings', editor, 'PUT', { sheet: '5160', from })).status, 200);
  const sample = await call('/api/labels/themes/birthday/sample.jpg?sheet=5163', reader);
  assert.equal(sample.status, 200);
  const meta = await sharp(new Uint8Array(await sample.arrayBuffer())).metadata();
  assert.deepEqual([meta.width, meta.height], [1200, 600]);
  assert.equal((await call('/api/labels/themes/nope/sample.jpg', reader)).status, 404);
});

test('bulk shipping labels from a typed list', async () => {
  const db = openDb(':memory:');
  const recipients = [
    { ...emptyAddress(), name: 'A One', street: '1 Main St', city: 'Reno', region: 'NV', postalCode: '89501' },
    { ...emptyAddress(), name: 'B Two', street: '', city: 'Reno' },
  ];
  const built = (await buildLabels(db, job({ kind: 'shipping', sheet: '5163', recipients, copies: 2 }), { pdf: true })) as any;
  assert.equal(built.preview.labels, 2, 'two copies of the one good address');
  assert.deepEqual(built.preview.skipped.map((s: any) => s.label), ['B Two']);
});
