// Answers for Twilio's A2P 10DLC registration screens, filled in from this installation's own
// settings, so what is told to the reviewers is exactly what the sign-up pages say.
// The screens are in English, so this is English whatever language the app is shown in.
// Field names and limits are from Twilio's documentation, read 2026-12-01; the Console may
// differ ("Messaging > Regulatory Compliance"), so each line says what the field is for.
import type { Config } from '../config.ts';
import type { DB } from '../db.ts';
import { getSettings } from '../settings.ts';
import { confirmationText, disclosure } from './inbound.ts';
import { savedCredentials, textingSettings } from './settings.ts';

export interface Field {
  /** The label on Twilio's screen. */
  label: string;
  answer: string;
  /** Limits and advice. */
  note?: string;
}

export interface Sheet {
  problems: string[];
  profile: Field[];
  brand: Field[];
  campaign: Field[];
  /** Wording for wherever the JOIN keyword is advertised: a flyer, a post, a counter sign. */
  advertise: Field[];
}

const limits = (text: string, min: number, max: number) =>
  text.length < min ? `TOO SHORT (${text.length}, needs ${min}-${max})` : text.length > max ? `TOO LONG (${text.length}, needs ${min}-${max})` : `${text.length} characters, allowed ${min}-${max}`;

export function registrationSheet(db: DB, config: Config): Sheet {
  const settings = textingSettings(db);
  const business = getSettings(db).businessName || '[your business name]';
  const number = savedCredentials(db)?.number ?? '[your Twilio number]';
  const origin = config.publicOrigin;
  const join = `${origin}/join`;
  const terms = `${origin}/terms`;
  const privacy = `${origin}/privacy`;
  const count = settings.messagesPerMonth;
  const problems: string[] = [];
  if (!getSettings(db).businessName) problems.push('Add your business name in Settings first.');
  if (!origin.startsWith('https://')) problems.push('Twilio needs public https addresses for the sign-up, terms and privacy pages. Run "npm run setup" and choose Cloudflare Workers.');
  if (!savedCredentials(db)) problems.push('Enter your Twilio details first, so the number can be shown.');
  if (!settings.contactEmail) problems.push('Add a contact email in Texting setup. The terms page needs it.');

  const description = `${business} is a small independent business. We text our own customers, only people who signed up themselves on our website (${join}) or by texting JOIN to ${number}. The messages are marketing: sales and special offers, new product announcements, event invitations, birthday greetings, and replies to questions customers send us. We send at most ${count} messages a month per person. We do not buy, rent or share contact lists, and we never send recruiting or business-opportunity messages. Every message names the business and tells people they can reply STOP to unsubscribe.`;

  const flow = `Customers opt in themselves in one of two ways. (1) On our public web page ${join} they type their mobile number and tick a box, which is not ticked beforehand, next to this wording: "${disclosure(db, settings)}" The page links to our Terms (${terms}) and Privacy Policy (${privacy}). Right after, we text them once asking them to reply YES to confirm, and nothing else is sent until they do. (2) They text the word JOIN to ${number}. We reply with the same disclosures and ask them to reply YES. Consent is not a condition of any purchase. We keep the date, time, wording and proof of each consent. Anyone can reply STOP at any time to stop all messages.`;

  const confirm = confirmationText(db, settings, origin, 'en');
  const samples = [
    `${business}: Hi [first name]! [Product or offer] is [discount] through [date]. See it here: [link] Reply STOP to unsubscribe.`,
    `Happy birthday, [first name]! ${business} has a little gift for you: [offer] through [date]. Reply STOP to unsubscribe.`,
    `${business}: You're invited to [event] on [date] at [place]. Reply YES and we'll save you a spot. Reply STOP to unsubscribe.`,
  ];
  if (confirm.length > 320) problems.push(`The confirmation text is ${confirm.length} characters; Twilio allows 320 in the opt-in message. Shorten the business name, or use your own address.`);

  const invitation = `Text JOIN to ${number} to receive promotions, event invitations and birthday greetings from ${business}. Up to ${count} msgs/month. Msg & data rates may apply. Reply HELP for help. Reply STOP to cancel. Terms: ${terms} Privacy: ${privacy}`;
  const advertise: Field[] = [
    { label: 'Sign-up invitation (put this wherever you advertise the keyword)', answer: invitation, note: 'Twilio wants a clear keyword, the number to text, how often, the rates notice, HELP and STOP, and links to terms and privacy, on every invitation. The sign-up page already has this.' },
    { label: 'The text flow, as Twilio’s example describes it', answer: `Customer: JOIN  >  ${business} replies with the welcome, frequency, rates, HELP, STOP, terms and privacy, and asks them to reply YES (or Y)  >  Customer: YES  >  ${business} confirms they are subscribed.`, note: 'Welcome with a request to confirm, then a confirmation once enrolled. Shoutfetti does exactly this, and sends nothing marketing before the YES.' },
  ];
  return {
    problems, advertise,
    profile: [
      { label: 'Profile Name', answer: business, note: 'Your name or your business name.' },
      { label: 'First name / Last name', answer: '[the person who owns the business]', note: 'Real name. Twilio checks it against the brand.' },
      { label: 'Email address', answer: settings.contactEmail || '[an email you read]', note: 'Real, not disposable. Allowed on at most 10 registrations.' },
      { label: 'Phone number', answer: '[the owner’s own phone number]', note: 'Any line type.' },
      { label: 'Address', answer: '[street, city, state, ZIP]', note: 'A US or Canadian address. A home address is accepted.' },
    ],
    brand: [
      { label: 'Does the business have a tax ID (EIN)?', answer: '[answer truthfully]', note: 'No EIN (you file with a Social Security number): use the Sole Proprietor path below. With an EIN: choose the Standard or Low-Volume Standard path instead; its form also asks for the website, which is ' + join + '.' },
      { label: 'Brand type', answer: 'Sole Proprietor', note: 'Fixed on that path.' },
      { label: 'Brand name', answer: business, note: 'Your business name, or your first and last name. A "doing business as" name is accepted.' },
      { label: 'Vertical (optional)', answer: 'RETAIL', note: 'The closest fit. There is no direct-sales choice.' },
      { label: 'Mobile number for the one-time code', answer: '[the owner’s own US or Canadian mobile]', note: 'Must be a real mobile, not a Twilio number. A code is texted to it: reply within 24 hours or the brand is not approved. Usable for 3 sole-proprietor brands in all.' },
    ],
    campaign: [
      { label: 'Use case', answer: 'Sole Proprietor', note: 'The only choice on this path. The marketing is described in the description below.' },
      { label: 'Messaging Service', answer: 'Create a new one', note: 'Use a new, empty service. This path allows ONE number per campaign.' },
      { label: 'Campaign description', answer: description, note: limits(description, 40, 4096) },
      { label: 'How do end-users consent to receive messages? (message flow)', answer: flow, note: limits(flow, 40, 2048) },
      { label: 'Sample message 1', answer: samples[0]!, note: limits(samples[0]!, 20, 1024) },
      { label: 'Sample message 2', answer: samples[1]!, note: limits(samples[1]!, 20, 1024) },
      { label: 'Sample message 3 (optional)', answer: samples[2]!, note: limits(samples[2]!, 20, 1024) },
      { label: 'Message contents: embedded links', answer: 'Yes (tick it)', note: 'Sample 1 has a link.' },
      { label: 'Message contents: phone numbers', answer: 'No', note: 'Tick it only if a message contains a phone number.' },
      { label: 'Message contents: direct lending, age-gated', answer: 'No, No' },
      { label: 'Privacy Policy URL', answer: privacy, note: 'Must open without signing in, on the same site as the sign-up page.' },
      { label: 'Terms and Conditions URL', answer: terms, note: 'Same.' },
      { label: 'Opt-in keywords', answer: 'JOIN', note: 'Because customers can text JOIN. Leave empty if you turn that off.' },
      { label: 'Opt-in message', answer: confirm, note: limits(confirm, 20, 320) },
      { label: 'Opt-out and help', answer: 'Leave Twilio’s defaults on', note: 'Twilio answers STOP and HELP itself, which Shoutfetti expects (Texting setup, "Who answers STOP and HELP?"). Only if you turn that off do you need your own keywords and replies.' },
    ],
  };
}

export function formatSheet(sheet: Sheet): string {
  const out: string[] = [];
  if (sheet.problems.length) out.push('FIX THESE FIRST', ...sheet.problems.map((p) => `  - ${p}`), '');
  const part = (title: string, fields: Field[]) => {
    out.push(`=== ${title} ===`, '');
    for (const f of fields) out.push(f.label, `  ${f.answer}`, ...(f.note ? [`  (${f.note})`] : []), '');
  };
  part('1. Starter profile (Messaging > Regulatory Compliance > Onboarding)', sheet.profile);
  part('2. Brand', sheet.brand);
  part('3. Campaign', sheet.campaign);
  part('4. Wherever you advertise the JOIN keyword', sheet.advertise);
  out.push('Review takes up to 5 business days. Nothing can be sent until the campaign is approved.');
  return out.join('\n');
}
