// Made-up people, a flyer, a message and a few replies, for trying things out and for screenshots.
import { randomBytes } from 'node:crypto';
import { saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, seedOptIn, setConsent } from '../src/server/contacts.ts';
import type { DB } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { saveFlyer, saveStyleKit } from '../src/server/flyers.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { getSettings, saveSettings } from '../src/server/settings.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext } from '../src/server/texting/status.ts';

export async function seedDemo(db: DB): Promise<void> {
  saveSettings(db, { businessName: 'Sunny Side Studio', smsFooter: 'Sunny Side Studio. Reply STOP to unsubscribe.' }, 'demo');
  saveStyleKit(db, { signature: 'Sunny Side Studio' }, 'demo');
  saveTextingSettings(db, { contactEmail: 'hello@example.com', forwardTo: '202-555-0150', directNumber: '202-555-0150' }, 'demo');
  // 555-01xx numbers are reserved for fiction.
  const people = [
    { firstName: 'Dana', lastName: 'Reyes', phone: '202-555-0101', birthday: '3/14', tags: ['vip'], favoriteProducts: 'rose lip balm' },
    { firstName: 'Priya', lastName: 'Shah', phone: '202-555-0102', email: 'priya@example.com', birthday: '12/2' },
    { firstName: 'Deborah', preferredName: 'Debbie', lastName: 'Long', phone: '202-555-0103', city: 'Springfield' },
    { phone: '202-555-0104' },
    { firstName: 'Marcus', lastName: 'Bell', phone: '202-555-0105', email: 'marcus@example.com' },
    { firstName: 'Ana', lastName: 'Lopez', email: 'ana@example.com', tags: ['party host'] },
  ];
  people.forEach((person, i) => {
    const { id } = createContact(db, person, 'demo');
    if (i < 4) seedOptIn(db, id, 'sms');
    if (i === 4) setConsent(db, id, { channel: 'sms', status: 'opted_out' }, 'demo');
  });
  const design = flyerTemplates(getSettings(db).styleKit).find((t) => t.key === 'party')!;
  const flyer = saveFlyer(db, { name: 'Spring pamper party', doc: design.doc }, 'demo');
  saveCampaign(db, {
    name: 'Party invitation',
    flyerId: flyer.id,
    parts: [
      { type: 'phrase', needs: 'first_name', before: 'Hi ', showValue: true, after: '!', otherwise: 'Hi there!' },
      { type: 'text', text: ' You are invited to our pamper party.' },
    ],
  }, 'demo');
  // Real texting is off, so these only appear in the inbox.
  const ctx = makeContext(db, loadConfig({ SHOUTFETTI_DATA: '/unused' }), new SecretBox(randomBytes(32)), receive);
  const replies: Array<[string, string, number]> = [
    ['+12025550101', 'Ooh, can I bring a friend?', 50], ['+12025550103', 'Please stop texting me on weekdays', 20],
  ];
  for (const [from, body, minutesAgo] of replies) {
    await receive(ctx, { sid: `demo-${from}`, from, body, at: Date.now() - minutesAgo * 60_000, pictures: 0 });
  }
}
