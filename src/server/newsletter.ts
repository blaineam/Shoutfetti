// Newsletter sign-ups from a website, sent by a program holding a token (see docs/CHAT-API.md).
// This never opts anyone in. It records what the person was shown and agreed to, and sends the usual email with a button to
// confirm. Only when they press it do they become a contact who may be emailed, with this record in their consent history.
import { audit, transaction } from './db.ts';
import { cleanTags } from './contacts.ts';
import type { EmailContext } from './email/context.ts';
import { requestEmailOptIn } from './email/signup.ts';
import { normalizeEmail, UserError } from './normalize.ts';
import { isLanguage, msg } from '../shared/i18n/core.ts';

/** Sign-ups a day through the API, over all addresses. Higher than a public form's, because a program with a token is the owner's own site. */
export const API_SIGNUPS_PER_DAY = 1000;
const MAX_TAGS = 5;

const line = (value: unknown, max: number) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function newsletterSignup(ctx: EmailContext, input: Record<string, unknown>, actor: string): void {
  const { db } = ctx;
  let email: string | null;
  try {
    email = normalizeEmail(String(input.email ?? ''));
  } catch {
    email = null;
  }
  if (!email) throw new UserError(msg('Give a valid email address.'));
  if (input.consent !== true) throw new UserError(msg('Sign-ups need "consent": true, and the "consentText" the person agreed to.'));
  const wording = String(input.consentText ?? '').replace(/\s+/g, ' ').trim();
  if (wording.length < 5 || wording.length > 2000) throw new UserError(msg('Send the exact words the person saw next to the box they ticked, as "consentText".'));
  const source = line(input.source, 200) || actor;
  let askedAt = new Date().toISOString();
  if (input.consentedAt !== undefined && input.consentedAt !== '') {
    const when = Date.parse(String(input.consentedAt));
    if (!Number.isFinite(when) || when > Date.now() + 86_400_000 || when < Date.now() - 7 * 86_400_000) {
      throw new UserError(msg('"consentedAt" must be the time they agreed, as a date and time such as 2027-03-01T12:00:00Z, within the last 7 days.'));
    }
    askedAt = new Date(when).toISOString();
  }
  const rawTags = Array.isArray(input.tags) ? input.tags : String(input.tags ?? '').split(',');
  const tags = cleanTags([input.list, ...rawTags].filter((t) => t !== undefined && t !== null && String(t).trim() !== ''));
  if (tags.length > MAX_TAGS) throw new UserError(msg('Use at most {count} tags.', { count: MAX_TAGS }));
  const language = isLanguage(input.language) ? input.language : '';
  const proof = [input.ip && `IP address ${line(input.ip, 60)}`, input.userAgent && `Browser ${line(input.userAgent, 160)}`].filter(Boolean).join(', ');
  const details: Record<string, string> = {
    source, askedAt, tags: (tags.length ? tags : ['Newsletter']).join('\n'), language,
    firstName: line(input.firstName, 60), lastName: line(input.lastName, 60), proof,
  };
  const result = transaction(db, () => requestEmailOptIn(ctx, email, details, wording, API_SIGNUPS_PER_DAY));
  // Said to the caller as nothing at all, so a form cannot be used to find out who is on the list. The owner can see it here.
  audit(db, actor, 'newsletter.signup', result);
}
