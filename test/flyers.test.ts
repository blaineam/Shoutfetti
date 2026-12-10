import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/server/app.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { createToken } from '../src/server/auth.ts';
import { createBackup, restoreBackup } from '../src/server/backup.ts';
import { planSend, practiceSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, listContacts, seedOptIn } from '../src/server/contacts.ts';
import { openDb } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { cleanDoc, deleteFlyer, flyerImage, flyerPng, previewDoc, saveFlyer, saveStyleKit } from '../src/server/flyers.ts';
import { fontChain, listFonts } from '../src/server/fonts.ts';
import { layoutText } from '../src/server/layout.ts';
import { addFont, addPhoto, deleteMedia } from '../src/server/media.ts';
import { MMS_BYTE_LIMIT, prepareFlyer } from '../src/server/render.ts';
import { saveSettings } from '../src/server/settings.ts';
import { applyStyleKit, DEFAULT_STYLE_KIT, type FlyerDoc, type TextElement } from '../src/shared/flyer.ts';

const fresh = () => {
  const db = openDb(':memory:');
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.', picturePrice: '0.02' }, 'test');
  return db;
};
const template = (key: string, signature = '') =>
  structuredClone(flyerTemplates({ ...DEFAULT_STYLE_KIT, signature }).find((t) => t.key === key)!.doc);
const words = (doc: FlyerDoc, id: string) => doc.elements.find((e) => e.id === id) as TextElement;
const noise = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();

test('text shrinks to fit, and says so when it cannot', () => {
  const db = fresh();
  const fonts = fontChain(db, 'montserrat', false)!;
  const box = { w: 600, h: 100 };
  assert.equal(layoutText(fonts, 'Hi', box, 80).size, 80);
  const shrunk = layoutText(fonts, 'A somewhat longer line', box, 80);
  assert.ok(shrunk.fits && shrunk.size < 80, `size ${shrunk.size}`);
  assert.equal(layoutText(fonts, 'word '.repeat(60), box, 80).fits, false);
  assert.equal(layoutText(fonts, 'W'.repeat(60), box, 80).fits, false, 'one huge word');
});

test('accented names draw in every built-in font; emoji are reported', () => {
  const db = fresh();
  for (const font of listFonts(db)) {
    const chain = fontChain(db, font.id, true)!;
    assert.deepEqual(layoutText(chain, 'Zoë Łukasz Peña Nuñez ’“”', { w: 2000, h: 300 }, 60).missing, [], font.name);
  }
  assert.deepEqual(layoutText(fontChain(db, 'pacifico', false)!, 'Party 🎉', { w: 900, h: 200 }, 60).missing, ['🎉']);
});

test('every template is ready for someone with no details and for an ordinary name', () => {
  const db = fresh();
  for (const { key, doc } of flyerTemplates({ ...DEFAULT_STYLE_KIT, signature: 'Pat, 202-555-0100' })) {
    for (const values of [{} as Record<string, string>, { first_name: 'Alexandria' }]) {
      assert.deepEqual(prepareFlyer(db, cleanDoc(db, doc), values).problems, [], key);
    }
    assert.deepEqual(prepareFlyer(db, cleanDoc(db, applyStyleKit(doc, DEFAULT_STYLE_KIT)), {}).problems, [], `${key} restyled`);
  }
  assert.ok(!flyerTemplates(DEFAULT_STYLE_KIT).some((t) => t.doc.elements.some((e) => e.id === 'signature')));
});

test('a flyer cannot carry placeholders or smuggle markup into the drawing', () => {
  const db = fresh();
  const attempt = (change: (doc: any) => void) => {
    const doc = template('party');
    change(doc);
    return () => cleanDoc(db, doc);
  };
  assert.throws(attempt((d) => { d.background.color = '"/><image href="file:///etc/passwd"/>'; }), /not valid/);
  assert.throws(attempt((d) => { d.elements[0].color = 'url(#x)'; }), /not valid/);
  assert.throws(attempt((d) => { d.elements[0].id = '"><x'; }), /not valid/);
  assert.throws(attempt((d) => { d.elements[0].x = '10'; }), /not valid/);
  assert.throws(attempt((d) => { d.elements[0].font = '../../etc'; }), /not valid/);
  assert.throws(attempt((d) => { d.elements[0].parts = [{ type: 'text', text: 'Hi {name}' }]; }), /curly brace/);
  assert.throws(() => saveStyleKit(db, { signature: '[Name]' }, 'test'), /placeholder/);
  const extra = template('party') as any;
  extra.elements[0].onload = 'x';
  assert.ok(!JSON.stringify(cleanDoc(db, extra)).includes('onload'));
});

test('a placeholder hiding in contact data blocks the flyer, and export refuses', async () => {
  const db = fresh();
  const doc = cleanDoc(db, template('birthday'));
  assert.match(prepareFlyer(db, doc, { first_name: '{first}' }).problems[0]!.message, /curly brace/);
  const c = createContact(db, { firstName: 'Bartholomew-Maximilian-Alexander-Montgomery-Featherstonehaugh' }, 'test');
  await assert.rejects(flyerImage(db, doc, c.id, 'share'), /does not fit/);
  assert.ok((await previewDoc(db, doc, c.id)).image.startsWith('data:image/jpeg'), 'preview still draws');
});

test('a busy photo flyer still fits in a picture message', async () => {
  const db = fresh();
  const photo = await addPhoto(db, 'noise.jpg', await noise(1600, 2000), 'test');
  const doc = template('winter-holiday');
  doc.background.mediaId = photo.id;
  doc.background.wash = 0;
  const image = await flyerImage(db, cleanDoc(db, doc), null, 'mms');
  assert.ok(image.length <= MMS_BYTE_LIMIT, `${image.length} bytes`);
  assert.equal((await sharp(await flyerImage(db, cleanDoc(db, doc), null, 'large')).metadata()).width, 2160);
});

test('photos are re-saved without location data; other formats are refused', async () => {
  const db = fresh();
  const tagged = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#c00' } })
    .jpeg().withExif({ IFD0: { Copyright: 'SECRET-LOCATION' } }).toBuffer();
  assert.ok(tagged.includes('SECRET-LOCATION'));
  const item = await addPhoto(db, 'trip.jpg', tagged, 'test');
  assert.deepEqual([item.name, item.width, item.height], ['trip', 2200, 733]);
  const stored = Buffer.from(db.prepare('SELECT data FROM media WHERE id = ?').get(item.id)!.data as Uint8Array);
  assert.ok(!stored.includes('SECRET-LOCATION'));
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  await assert.rejects(addPhoto(db, 'x.svg', svg, 'test'), /could not be read/);
  await assert.rejects(addPhoto(db, 'x.jpg', Buffer.from('not a picture'), 'test'), /could not be read/);
  assert.throws(() => addFont(db, 'x.ttf', Buffer.from('not a font'), 'test'), /font/);
});

test('an uploaded font works, and things in use cannot be deleted', async () => {
  const db = fresh();
  const require = createRequire(import.meta.url);
  const file = join(dirname(require.resolve('@fontsource/caveat/package.json')), 'files/caveat-latin-400-normal.woff');
  const font = addFont(db, 'My Hand.woff', readFileSync(file), 'test');
  const photo = await addPhoto(db, 'p.jpg', await noise(100, 100), 'test');
  const doc = template('party');
  words(doc, 'title').font = `upload:${font.id}`;
  doc.background.mediaId = photo.id;
  const flyer = saveFlyer(db, { name: 'Mine', doc }, 'test');
  assert.deepEqual(prepareFlyer(db, flyer.doc, {}).problems, []);
  assert.throws(() => deleteMedia(db, font.id, 'test'), /Mine/);
  assert.throws(() => deleteMedia(db, photo.id, 'test'), /Mine/);
  const campaign = saveCampaign(db, { name: 'Invite', parts: [{ type: 'text', text: 'Join us' }], flyerId: flyer.id }, 'test');
  assert.throws(() => deleteFlyer(db, flyer.id, 'test'), /Invite/);
  saveCampaign(db, { ...campaign, flyerId: null }, 'test', campaign.id);
  deleteFlyer(db, flyer.id, 'test');
  deleteMedia(db, font.id, 'test');
  deleteMedia(db, photo.id, 'test');
});

test('with a flyer, people it does not fit are skipped, and any flyer edit cancels the plan', () => {
  const db = fresh();
  for (const [firstName, phone] of [['Dana', '2025550101'], ['Wilhelmina-Bartholomea-Featherstonehaugh-Montgomery', '2025550102']]) {
    seedOptIn(db, createContact(db, { firstName, phone }, 'test').id, 'sms');
  }
  const flyer = saveFlyer(db, { name: 'Birthday', doc: template('birthday') }, 'test');
  const campaign = saveCampaign(db, { name: 'B', parts: [{ type: 'text', text: 'Hi!' }], flyerId: flyer.id }, 'test');
  const plan = planSend(db, campaign.id, 'test');
  assert.deepEqual([plan.eligibleCount, plan.pictureMessages, plan.totalSegments, plan.estimatedCost], [1, 1, 0, 0.02]);
  assert.match(plan.recipients.find((r) => !r.eligible)!.reason, /^Flyer: .*does not fit/);
  const doc = structuredClone(flyer.doc);
  doc.background.decoration = 'hearts';
  saveFlyer(db, { name: 'Birthday', doc }, 'test', flyer.id);
  assert.throws(() => practiceSend(db, campaign.id, plan.planId, 'test'), /changed/);
  const again = planSend(db, campaign.id, 'test');
  assert.equal(practiceSend(db, campaign.id, again.planId, 'test').simulated, 1);
});

test('a phase 1 database upgrades without losing anything', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-up-'));
  try {
    const old = openDb(dir, 1);
    old.exec(`INSERT INTO contacts (workspace_id, first_name, sms_status, created_at, updated_at) VALUES (1, 'Kept', 'opted_out', '', '');
      INSERT INTO campaigns (workspace_id, name, parts, audience, created_at, updated_at) VALUES (1, 'Old', '[]', '{"tags":[],"birthdayMonth":null}', '', '');`);
    old.close();
    const db = openDb(dir);
    assert.deepEqual(listContacts(db).map((c) => [c.firstName, c.smsStatus]), [['Kept', 'opted_out']]);
    assert.equal(db.prepare('SELECT flyer_id FROM campaigns').get()!.flyer_id, null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backups carry photos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shoutfetti-media-'));
  try {
    let db = openDb(dir);
    const photo = await addPhoto(db, 'p.jpg', await noise(200, 200), 'test');
    const file = createBackup(db, dir, join(dir, 'backups'));
    deleteMedia(db, photo.id, 'test');
    db.close();
    restoreBackup(file, dir);
    db = openDb(dir);
    assert.equal(db.prepare('SELECT count(*) AS n FROM media').get()!.n, 1);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('flyer API: permissions, upload limits and refusing to export a broken flyer', async () => {
  const db = fresh();
  const app = createApp(db, loadConfig({ SHOUTFETTI_DATA: '/nonexistent' }), new SecretBox(randomBytes(32)));
  const token = (scopes: string[]) => ({ authorization: `Bearer ${createToken(db, { name: 't', scopes }).token}` });
  const reader = token(['read']);
  const editor = token(['read', 'edit']);
  const call = (path: string, headers: Record<string, string>, method = 'GET', body?: BodyInit) =>
    app.request(`http://localhost:8787${path}`, { method, body, headers: { host: 'localhost:8787', ...headers } });
  const photo = new Uint8Array(await noise(300, 300));
  assert.equal((await call('/api/media?kind=photo&name=a', {}, 'POST', photo)).status, 403);
  assert.equal((await call('/api/media?kind=photo&name=a', reader, 'POST', photo)).status, 403);
  assert.equal((await call('/api/media?kind=photo&name=a', editor, 'POST', photo)).status, 201);
  const huge = new Uint8Array(21 * 1024 * 1024);
  assert.equal((await call('/api/media?kind=photo&name=b', editor, 'POST', huge)).status, 413);
  assert.equal((await call('/api/contacts', editor, 'POST', 'x'.repeat(6 * 1024 * 1024))).status, 413, 'other routes keep the small limit');
  const broken = template('party');
  broken.elements.push({ type: 'photo', id: 'empty', x: 0, y: 0, w: 100, h: 100, mediaId: null, radius: 0 });
  const flyer = saveFlyer(db, { name: 'Broken', doc: broken }, 'test');
  assert.equal((await call(`/api/flyers/${flyer.id}/image.jpg?size=share`, reader)).status, 422);
  assert.equal((await call(`/api/flyers/${flyer.id}/image.jpg?size=preview`, reader)).status, 200);
  assert.equal((await call(`/api/flyers/${flyer.id}/image.jpg?size=huge`, reader)).status, 400);
  assert.equal((await call(`/api/flyers/${flyer.id}/image.jpg`, {})).status, 401);
});

test('every decoration draws something, and the same seed draws the same thing', async () => {
  const { DECORATIONS } = await import('../src/shared/flyer.ts');
  const { decorationSvg } = await import('../src/server/decorations.ts');
  const colors = ['#ef4444', '#16a34a', '#2563eb', '#f59e0b'];
  for (const kind of Object.keys(DECORATIONS).filter((k) => k !== 'none') as Array<keyof typeof DECORATIONS>) {
    const art = decorationSvg(kind, colors, 7);
    assert.ok(art.length > 200, `${kind} drew nothing`);
    assert.equal(art, decorationSvg(kind, colors, 7), `${kind} is not repeatable`);
    assert.ok(!/NaN|undefined|Infinity/.test(art), `${kind} has a bad number`);
    // Wide banners and small squares too.
    for (const page of [{ width: 3000, height: 1000 }, { width: 825, height: 1275 }]) {
      assert.ok(!/NaN|undefined|Infinity/.test(decorationSvg(kind, colors, 3, page)), `${kind} on ${page.width}x${page.height}`);
    }
  }
  for (const kind of ['football', 'soccer', 'basketball', 'fireworks', 'palms', 'beach', 'mountains', 'camping'] as const) {
    assert.ok(Object.hasOwn(DECORATIONS, kind), kind);
  }
});

test('text outline and shadow are checked, drawn, and left out when not asked for', async () => {
  const db = fresh();
  const base = template('thank-you');
  const title = base.elements.find((e) => e.type === 'text') as TextElement;
  const plain = await flyerImage(db, base, null, 'preview');
  const styled = structuredClone(base);
  Object.assign(styled.elements.find((e) => e.id === title.id)!, { outline: '#ffffff', outlineWidth: 8, shadow: '#000000', shadowSize: 12 });
  const clean = cleanDoc(db, styled);
  const cleaned = clean.elements.find((e) => e.id === title.id) as TextElement;
  assert.equal(cleaned.outline, '#ffffff');
  assert.equal(cleaned.outlineWidth, 8);
  assert.equal(cleaned.shadow, '#000000');
  assert.equal(cleaned.shadowSize, 12);
  assert.notDeepEqual(await flyerImage(db, clean, null, 'preview'), plain, 'the styled flyer looks different');
  // Nothing extra is stored when they are off.
  Object.assign(styled.elements.find((e) => e.id === title.id)!, { outline: '', shadow: '' });
  const off = cleanDoc(db, styled).elements.find((e) => e.id === title.id) as TextElement;
  assert.ok(!('outline' in off) && !('shadow' in off));
  // Only plain colors, and sensible sizes, are accepted.
  Object.assign(styled.elements.find((e) => e.id === title.id)!, { outline: 'red"/><script>', outlineWidth: 5 });
  assert.throws(() => cleanDoc(db, styled));
  Object.assign(styled.elements.find((e) => e.id === title.id)!, { outline: '#ffffff', outlineWidth: 999 });
  assert.equal((cleanDoc(db, styled).elements.find((e) => e.id === title.id) as TextElement).outlineWidth, 60, 'sizes are kept within range');
});

test('a thicker outline covers more of the page, measured in pixels', async () => {
  const db = fresh();
  const base = template('thank-you');
  const title = base.elements.find((e) => e.type === 'text') as TextElement;
  // Count pixels that are exactly the outline color, so only the outline is measured.
  const covered = async (width: number) => {
    const doc = structuredClone(base);
    Object.assign(doc.elements.find((e) => e.id === title.id)!, { outline: '#00ff00', outlineWidth: width });
    const { data } = await sharp(await flyerPng(db, cleanDoc(db, doc), null, 'share')).raw().toBuffer({ resolveWithObject: true });
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 0 && data[i + 1] === 255 && data[i + 2] === 0) n++;
    return n;
  };
  const thin = await covered(2);
  const thick = await covered(20);
  assert.ok(thin > 0, 'even a thin outline is visible');
  assert.ok(thick > thin * 3, `a thick outline shows much more (${thin} vs ${thick})`);
});

test('a half-page flyer has a two-per-sheet print, and other sizes do not', async () => {
  const { FORMATS, resizeDoc } = await import('../src/shared/flyer.ts');
  assert.deepEqual([FORMATS.half.width, FORMATS.half.height], [825, 1275], '5.5 by 8.5 inches at 150 dots per inch');
  const db = fresh();
  const half = resizeDoc(template('thank-you'), 'half');
  const sheet = await sharp(await flyerImage(db, half, null, 'sheet')).metadata();
  assert.deepEqual([sheet.width, sheet.height], [3300, 2550], 'a landscape letter page at 300 dots per inch');
  await assert.rejects(() => flyerImage(db, template('thank-you'), null, 'sheet'), /half-page/);
});
