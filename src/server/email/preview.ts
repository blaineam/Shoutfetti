import type { Campaign } from '../../shared/types.ts';
import { type Draft, previewCampaign, valuesOf } from '../campaigns.ts';
import type { Config } from '../config.ts';
import { getContact } from '../contacts.ts';
import type { DB } from '../db.ts';
import { getFlyer } from '../flyers.ts';
import { UserError } from '../normalize.ts';
import { drawFlyer, prepareFlyer } from '../render.ts';
import { languageFor } from '../settings.ts';
import { composeCampaign } from './compose.ts';
import { msg } from '../../shared/i18n/core.ts';

export async function previewEmail(
  db: DB, config: Config, draft: Draft | Campaign, contactId: number, scheme?: 'light' | 'dark',
) {
  const recipient = previewCampaign(db, { ...draft, audience: { tags: [], birthdayMonth: null } } as Draft)
    .recipients.find((r) => r.contactId === contactId);
  if (!recipient) throw new UserError(msg('Choose a contact to preview as.'), 404);
  let picture: { src: string; alt: string } | undefined;
  if (draft.flyerId) {
    const { doc } = getFlyer(db, draft.flyerId);
    const prepared = prepareFlyer(db, doc, valuesOf(db, getContact(db, contactId)), languageFor(db, getContact(db, contactId).language));
    const image = await drawFlyer(db, doc, prepared, 'preview');
    picture = { src: `data:image/jpeg;base64,${image.toString('base64')}`, alt: prepared.wording.filter(Boolean).join('. ') || 'Flyer' };
  }
  // A placeholder link: a preview must not contain a working unsubscribe address.
  const composed = composeCampaign(db, { subject: recipient.subject!, body: recipient.body }, `${config.publicOrigin}/u/preview`, picture, scheme,
    languageFor(db, getContact(db, contactId).language));
  return { subject: composed.subject, html: composed.html, text: composed.text };
}
