// Printable signs for the sign-up page and for texting JOIN, made as ordinary flyers so they can
// be restyled, resized and exported like any other. Twilio's reviewers want marketing material
// that says what the code does, why to sign up, how often, and who is sending.
import QRCode from 'qrcode';
import { type FlyerDoc, type FlyerElement, type Flyer, PAGE } from '../../shared/flyer.ts';
import { msg } from '../../shared/i18n/core.ts';
import type { Config } from '../config.ts';
import type { DB } from '../db.ts';
import { saveFlyer } from '../flyers.ts';
import { tr } from '../i18n.ts';
import { addPhoto } from '../media.ts';
import { UserError } from '../normalize.ts';
import { getSettings, languageFor } from '../settings.ts';
import { savedCredentials, textingSettings } from './settings.ts';

/** Opens the phone's messages with the number and the word already filled in. */
export const joinTextLink = (number: string): string => `sms:${number}?&body=JOIN`;

export const joinQrSvg = (data: string): Promise<string> => QRCode.toString(data, { type: 'svg', margin: 2 });

export async function makeSignupSigns(db: DB, config: Config, actor: string): Promise<Flyer[]> {
  const settings = getSettings(db);
  const business = settings.businessName;
  if (!business) throw new UserError(msg('Add your business name in Settings.'));
  const number = savedCredentials(db)?.number ?? '';
  const count = textingSettings(db).messagesPerMonth;
  const language = languageFor(db);
  const kit = settings.styleKit;
  const terms = `${config.publicOrigin}/terms`;
  const privacy = `${config.publicOrigin}/privacy`;

  const qr = async (data: string, name: string) => {
    // Plain black on white, with a clear margin, so every phone camera reads it.
    const png = await QRCode.toBuffer(data, { type: 'png', width: 900, margin: 2, errorCorrectionLevel: 'M' });
    return (await addPhoto(db, name, png, actor)).id;
  };

  const sign = (id: string, kind: 'text' | 'heading' | 'body', y: number, h: number, size: number, say: string, more: { bold?: boolean; color?: string } = {}): FlyerElement => ({
    type: 'text', id, role: kind === 'heading' ? 'heading' : 'body', x: 70, y, w: PAGE.width - 140, h,
    parts: [{ type: 'text', text: say }], font: kind === 'heading' ? kit.headingFont : kit.bodyFont, bold: more.bold ?? kind === 'heading',
    size, color: more.color ?? kit.ink, align: 'center', uppercase: false, panel: '',
  });
  const doc = (mediaId: number, lines: { value: string; invite: string; extra?: string }): FlyerDoc => ({
    background: { color: '#ffffff', color2: '', mediaId: null, wash: 0, decoration: 'none', decorationColors: [], seed: 1 },
    elements: [
      sign('title', 'heading', 70, 230, 84, lines.value, { color: kit.primary }),
      sign('invite', 'body', 300, 130, 40, lines.invite),
      { type: 'photo', id: 'code', x: 270, y: 450, w: 540, h: 540, mediaId, radius: 20 },
      ...(lines.extra ? [sign('extra', 'body', 1010, 70, 46, lines.extra, { bold: true, color: kit.primary })] : []),
      sign('rules', 'body', 1100, 150, 30, tr(language, 'Up to {count} messages per month. Msg & data rates may apply. Reply STOP to cancel, HELP for help.', { count })),
      sign('links', 'body', 1260, 70, 24, `${tr(language, 'Terms')}: ${terms}   ${tr(language, 'Privacy Policy')}: ${privacy}`),
    ],
  });

  const made: Flyer[] = [];
  const value = tr(language, 'Get news and offers from {business}', { business });
  const web = await qr(`${config.publicOrigin}/join`, msg('Sign-up page code'));
  made.push(saveFlyer(db, {
    name: msg('Sign-up sign: scan to open the page'),
    doc: doc(web, {
      value, invite: tr(language, 'Scan to join our text list: promotions, event invitations and birthday greetings.'),
      extra: number ? tr(language, 'Or text JOIN to {number}', { number }) : undefined,
    }),
  }, actor));
  if (number) {
    const text = await qr(joinTextLink(number), msg('Text JOIN code'));
    made.push(saveFlyer(db, {
      name: msg('Sign-up sign: scan to text JOIN'),
      doc: doc(text, { value, invite: tr(language, 'Scan to text JOIN to {number}. You will get promotions, event invitations and birthday greetings.', { number }) }),
    }, actor));
  }
  return made;
}
