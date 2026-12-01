// Draws every built-in template into test-output/templates.jpg so they can be checked by eye.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { openDb } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { cleanDoc } from '../src/server/flyers.ts';
import { drawFlyer, prepareFlyer } from '../src/server/render.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';

const out = resolve(import.meta.dirname, '../test-output');
mkdirSync(out, { recursive: true });
const db = openDb(':memory:');
const name = process.argv[2] ?? 'Dana';
const tiles = [];
for (const [i, template] of flyerTemplates({ ...DEFAULT_STYLE_KIT, signature: 'Sunny Side Studio' }).entries()) {
  const doc = cleanDoc(db, template.doc);
  const prepared = prepareFlyer(db, doc, { first_name: name });
  const started = Date.now();
  const mms = await drawFlyer(db, doc, prepared, 'mms');
  console.log(template.key, `${Math.round(mms.length / 1000)} KB`, `${Date.now() - started} ms`,
    prepared.problems.map((p) => p.message).join('; '));
  tiles.push({ input: await sharp(mms).resize(432, 540).toBuffer(), left: (i % 5) * 444, top: Math.floor(i / 5) * 552 });
}
writeFileSync(join(out, 'templates.jpg'), await sharp({ create: { width: 2208, height: 1092, channels: 3, background: '#777' } })
  .composite(tiles).jpeg({ quality: 85 }).toBuffer());
