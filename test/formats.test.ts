import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/server/app.ts';
import { createToken } from '../src/server/auth.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDb } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { cleanDoc, flyerImage, flyerPng, previewDoc, saveFlyer } from '../src/server/flyers.ts';
import { prepareFlyer } from '../src/server/render.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { DEFAULT_STYLE_KIT, FORMATS, type FlyerDoc, type FormatKey, outputScale, pageOf, resizeDoc } from '../src/shared/flyer.ts';

const kit = { ...DEFAULT_STYLE_KIT, signature: 'Pat, 202-555-0100' };
const formats = Object.keys(FORMATS) as FormatKey[];
const design = (key: string, format: FormatKey = 'portrait', frame = false) =>
  structuredClone(flyerTemplates(kit, 'en', { format, frame }).find((t) => t.key === key)!.doc);

test('every design fits in every size, for an ordinary name and for no details', () => {
  const db = openDb(':memory:');
  let checked = 0;
  for (const format of formats) {
    for (const frame of [false, true]) {
      for (const { key, doc } of flyerTemplates(kit, 'en', { format, frame })) {
        for (const values of [{}, { first_name: 'Alexandria' }] as Array<Record<string, string>>) {
          // A profile picture has an empty photo box until a photo is chosen; that is the one expected note.
          const problems = prepareFlyer(db, cleanDoc(db, doc), values).problems.filter((p) => !/photo box is empty/.test(p.message));
          assert.deepEqual(problems, [], `${key} as ${format}${frame ? ' frame' : ''}`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 1000);
});

test('there are plenty of designs, in four kinds, each with its own name', () => {
  const all = flyerTemplates(kit);
  assert.ok(all.length >= 50, `${all.length} designs`);
  assert.equal(new Set(all.map((t) => t.key)).size, all.length);
  assert.equal(new Set(all.map((t) => t.name)).size, all.length);
  assert.deepEqual([...new Set(all.map((t) => t.category))].sort(), ['business', 'celebrate', 'look', 'season']);
});

test('the same design is drawn at the size each place needs', async () => {
  const db = openDb(':memory:');
  const size = async (format: FormatKey, name: 'share' | 'large' | 'mms' | 'preview') => {
    const doc = cleanDoc(db, design('thank-you', format));
    const meta = await sharp(await flyerImage(db, doc, null, name)).metadata();
    return [meta.width, meta.height];
  };
  assert.deepEqual(await size('portrait', 'share'), [1080, 1350], 'flyers made before there were sizes are unchanged');
  assert.deepEqual(await size('portrait', 'large'), [2160, 2700]);
  assert.deepEqual(await size('portrait', 'preview'), [540, 675]);
  assert.deepEqual(await size('square', 'share'), [1080, 1080]);
  assert.deepEqual(await size('story', 'share'), [1080, 1920]);
  assert.deepEqual(await size('cover-x', 'share'), [1500, 500]);
  assert.deepEqual(await size('cover-linkedin', 'share'), [1584, 396]);
  assert.deepEqual(await size('cover-youtube', 'share'), [2560, 1440]);
  assert.deepEqual(await size('cover-facebook', 'share'), [1640, 624]);
  assert.deepEqual(await size('cover-bluesky', 'mms'), [1350, 450], 'a text message never gets more than 1350 px');
  assert.ok((await size('cover-youtube', 'large'))[0]! <= 4096, 'very large pictures are capped');
  assert.equal(outputScale('share', pageOf({ format: 'profile' })), 1);
  const bytes = await flyerImage(db, cleanDoc(db, design('thank-you', 'story')), null, 'mms');
  assert.ok(bytes.length < 600_000);
});

test('a frame keeps its see-through middle and a normal picture has none', async () => {
  const db = openDb(':memory:');
  const frame = cleanDoc(db, design('spring-bloom', 'profile', true));
  assert.equal(frame.background.transparent, true);
  const png = await flyerPng(db, frame, null, 'share');
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 4);
  const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]!;
  assert.equal(at(540, 540), 0, 'the middle is clear');
  assert.equal(at(540, 20), 255, 'the ring is solid');
  const preview = await previewDoc(db, frame, null);
  assert.match(preview.image, /^data:image\/png/);
  assert.equal(preview.transparent, true);
  const flat = await sharp(await flyerImage(db, frame, null, 'share')).metadata();
  assert.equal(flat.channels, 3, 'a jpeg of a frame is flattened onto white instead of failing');
  const normal = await previewDoc(db, cleanDoc(db, design('spring-bloom', 'profile')), null);
  assert.match(normal.image, /^data:image\/jpeg/);
});

test('shapes, rings and turned items are checked and kept', async () => {
  const db = openDb(':memory:');
  const doc = design('party');
  doc.elements.push({ type: 'shape', id: 'dot', x: 100, y: 100, w: 300, h: 300, color: '#ff0000', radius: 0, opacity: 1, kind: 'ellipse', border: 40, filled: false, rotate: 30 });
  const clean = cleanDoc(db, doc);
  const dot = clean.elements.find((e) => e.id === 'dot')!;
  assert.deepEqual([dot.rotate, (dot as any).kind, (dot as any).border, (dot as any).filled], [30, 'ellipse', 40, false]);
  assert.equal((cleanDoc(db, design('party')).elements.find((e) => e.id === 'card') as any)?.kind ?? 'rect', 'rect');
  const turned = structuredClone(doc);
  (turned.elements.at(-1) as any).rotate = 400;
  assert.equal((cleanDoc(db, turned).elements.at(-1) as any).rotate, 180, 'a turn is limited to half a circle either way');
  const evil = structuredClone(doc);
  (evil.elements.at(-1) as any).kind = '"/><script/>';
  assert.equal((cleanDoc(db, evil).elements.at(-1) as any).kind, 'rect');
  assert.throws(() => cleanDoc(db, { ...doc, format: 'huge' as FormatKey }), /not valid/);
  const empty = structuredClone(doc);
  empty.background.transparent = true;
  assert.equal(cleanDoc(db, empty).background.transparent, true);
  // Drawing with a ring and a turn works.
  assert.ok((await flyerImage(db, clean, null, 'preview')).length > 1000);
});

test('moving a design to another size keeps everything and stays on the page', () => {
  const db = openDb(':memory:');
  for (const to of formats) {
    const moved = resizeDoc(design('big-sale'), to);
    assert.equal(moved.format, to);
    assert.equal(moved.elements.length, design('big-sale').elements.length);
    const page = pageOf(moved);
    for (const e of moved.elements) {
      assert.ok(e.x >= -1 && e.y >= -1 && e.x + e.w <= page.width + 1 && e.y + e.h <= page.height + 1, `${e.id} in ${to}`);
    }
    cleanDoc(db, moved);
  }
  const there = resizeDoc(design('big-sale'), 'cover-x');
  const back = resizeDoc(there, 'portrait');
  assert.equal(back.format, 'portrait');
});

test('flyer API: sizes, designs for each size, and PNG downloads', async () => {
  const db = openDb(':memory:');
  const app = createApp(db, loadConfig({ SHOUTFETTI_DATA: '/nonexistent' }), new SecretBox(randomBytes(32)));
  const reader = { authorization: `Bearer ${createToken(db, { name: 't', scopes: ['read'] }).token}` };
  const call = (path: string, headers: Record<string, string> = reader) => app.request(`http://localhost:8787${path}`, { headers: { host: 'localhost:8787', ...headers } });
  const list = await (await call('/api/flyer-templates?format=cover-x')).json();
  assert.ok(list.length >= 50);
  assert.equal(list[0].doc.format, 'cover-x');
  assert.equal((await call('/api/flyer-templates?format=nonsense')).status, 400);
  const frames = await (await call('/api/flyer-templates?format=profile&frame=1')).json();
  assert.equal(frames[0].doc.background.transparent, true);
  const ignored = await (await call('/api/flyer-templates?format=square&frame=1')).json();
  assert.equal(ignored[0].doc.background.transparent, undefined, 'only profile pictures have frames');
  const image = await call('/api/flyer-templates/thank-you/image.jpg?format=cover-x');
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal((await sharp(new Uint8Array(await image.arrayBuffer())).metadata()).width, 675);
  const frameImage = await call('/api/flyer-templates/thank-you/image.jpg?format=profile&frame=1');
  assert.equal(frameImage.headers.get('content-type'), 'image/png');
  const flyer = saveFlyer(db, { name: 'Frame', doc: design('thank-you', 'profile', true) as FlyerDoc }, 'test');
  const png = await call(`/api/flyers/${flyer.id}/image.png?size=share&download=1`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.match(png.headers.get('content-disposition') ?? '', /\.png"/);
  assert.equal((await call(`/api/flyers/${flyer.id}/image.png`, {})).status, 401);
  assert.equal((await call(`/api/flyers/${flyer.id}/image.png?size=huge`)).status, 400);
});
