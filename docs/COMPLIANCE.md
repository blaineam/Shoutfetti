# Compliance and outside rules

Checked 2026-11-30. This is engineering research, not legal advice.
"Not verified" means we did not read a primary source.

## 1. Open risk: multi-level marketing

Twilio's [US SMS guidelines](https://www.twilio.com/en-us/guidelines/us/sms) list
**Multi-Level Marketing** under restricted use cases in the **toll-free** section, with no
qualifier in the text read. The **long code** section's matching list names work-from-home
programs but not MLM. Both point to a "forbidden message categories" article for limits and
exceptions, which could not be fetched. Third-party 10DLC checklists
([Zoho](https://help.zoho.com/portal/en/kb/zoho-voice/10dlc/articles/10dlc-checklist))
list MLM as a rejection reason for 10DLC too.

If you sell for a direct-sales company, find out whether it counts as multi-level marketing. If it
does, or might:

- Do not use a toll-free number for it.
- Get a written answer from Twilio about 10DLC before paying for registration.
- Keep the SMS provider replaceable in code. Switching providers may not help, because
  The Campaign Registry and the carriers apply their own review.
- Never use this number for recruiting or "business opportunity" messages.

Question to send Twilio support:

> I'm registering an A2P 10DLC marketing campaign for an independent consultant of a
> direct-sales company who sells retail products to their own customers. Customers opt in
> themselves, on a web sign-up form or by texting a keyword to the number. Messages are
> promotions, event invitations and birthday greetings. No recruiting, business-opportunity or
> income messages, no purchased or shared lists. Your US guidelines list multi-level marketing
> as restricted for toll-free. Is this use allowed on 10DLC?

## Opt-in: the only two ways in

Opt-in only: customers add themselves. The operator cannot flip a contact to opted in for texts.

**Opt-in does not make a promotion transactional.** Order and appointment notices are
informational. Flyers, sales and event promotions are marketing, so the campaign is registered
and consented as marketing. Twilio has a rejection code for
[bundling the two consents](https://www.twilio.com/docs/api/errors/30913).

1. **Sign-up link or QR code.** You share it; the customer fills in the form. Text consent is its
   own unchecked box, separate from email consent and not a condition of buying. Beside it: who
   is sending, that messages are marketing, how often, that message and data rates may apply,
   STOP and HELP, and links to terms and privacy. A confirmation text asks for **YES**, which
   proves the person holds the number.
2. **Text to join.** The customer texts **JOIN**. Shoutfetti replies with the same disclosures and
   asks for **YES**. Wherever the keyword and number are advertised, the disclosures appear too.

Any other incoming text goes to the inbox and gives **no** marketing consent. Both replies are
recorded with time and exact wording. For existing contacts, share the link or keyword
yourself; Shoutfetti does not text them first.

The form wording and the YES step are our design and common practice. Check the actual wording
on your `/join`, `/terms` and `/privacy` pages against Twilio's current requirements before
registering. Birthday greetings and promotions are all described there as marketing.

## 2. Texting rules

From Twilio's [Messaging Policy](https://www.twilio.com/en-us/legal/messaging-policy)
(last updated April 13, 2026):

- Marketing needs prior express written consent, per sender and per subject.
- The first message must say how to opt out, such as "Reply STOP to unsubscribe".
- Every message must identify the sender.
- After an opt-out, nothing more is sent without new written consent.

So an existing contact list is **not** automatically textable. Each contact starts as
`unknown` and becomes sendable only with a recorded consent: when, how, the wording shown,
and evidence.

From Twilio's documentation, read 2026-11-30:

- Default opt-out words on US long codes include STOP, UNSUBSCRIBE, END, QUIT, STOPALL, REVOKE,
  OPTOUT and CANCEL. With [Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out)
  (off by default), Twilio reports the match and replies itself.
- [Error 21610](https://www.twilio.com/docs/api/errors/21610) means the person has opted out.
- [Picture messages](https://www.twilio.com/docs/messaging/guides/accepted-mime-types): 5 MB, with
  short file names.

Not settled by that reading: whether a default STOP still reaches your app, how YES and START
behave by default, and HELP's default reply. See the [live test](TEXTING.md#5-first-live-test).

**Quiet hours** were not stated in the pages read. Shoutfetti defaults to 10 AM to 7 PM and will
not allow campaigns before 8 AM or after 9 PM in the chosen time zones. Those outer limits are our
understanding of US federal rules, not checked here, and some states are stricter.

## 3. A2P 10DLC (sole proprietor)

Reported fees ([Twilio 10DLC page](https://www.twilio.com/en-us/phone-numbers/a2p-10dlc), via
search summary): brand about $4–4.50 once, campaign vetting $15 once, $2 per month.
One campaign and one number. Sources disagree on throughput limits. A sole proprietor with an
EIN is reported to need Standard or Low Volume registration instead. Check current pricing in
the Console. Number rental and per-message and carrier fees are extra.

A sole proprietor's registration has one use case, "Sole Proprietor", rather than Marketing;
[the answers](TWILIO-FORM.md) describe the marketing in the campaign description. Registration commonly needs a public opt-in page plus privacy policy and terms pages.
Shoutfetti serves `/join`, `/privacy` and `/terms`. They are generated starting points, not legal
advice.

## 4. Your company's own rules

If you sell for a company, as a consultant, distributor or franchisee, its agreement and internet
guidelines may add limits that the law does not. Check them for:

- using its name, trademarks, pictures or text, including in electronic advertising;
- promotional email, texting and social media;
- what you must say about your relationship to the company;
- tools made by others.

Shoutfetti ships original templates only. What you upload is your responsibility.

## 5. Email

Read 2026-11-30. Details and the live test are in [Going live with email](EMAIL.md).

- [CAN-SPAM](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)
  (FTC guide): no false headers or deceptive subjects; identify advertising; a valid postal address;
  a clear opt-out that works at least 30 days, honored within 10 business days, without fees or
  extra information, needing no more than a reply or one web page.
- [One-click unsubscribe](https://www.rfc-editor.org/rfc/rfc8058.txt) (RFC 8058): an https link and
  a `List-Unsubscribe-Post` header, both covered by a DKIM signature; the POST has no cookies or
  sign-in and must not be redirected.
- [Gmail](https://support.google.com/a/answer/81126): all senders need SPF or DKIM and a spam rate
  under 0.3%; those sending over 5,000 a day also need DMARC and one-click unsubscribe.
- Amazon SES starts in a
  [sandbox](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) and asks you
  to confirm you only email people who asked for it.

Not verified: SendGrid pricing, and laws outside the US. Any email rules in your company's own
guidelines (section 4) apply as well.

## 6a. Data at rest

Contacts, consent records and messages are personal data. Encrypting them at rest is a safeguard a regulator or a carrier reviewer will ask about, and it is the first answer to "what happens if the disk is lost or stolen". Shoutfetti encrypts the database, social files and backups with a key that is not kept on the disk ([Encryption and unlocking](guide/30-encryption.md)). It does not make you compliant by itself: it does not protect data in memory while unlocked, data you sent to carriers and providers, or old plaintext copies (snapshots, earlier backups) you still hold. Say that plainly if you are asked. Keep the recovery key somewhere separate: losing the passphrase and the recovery key loses the consent history too, and consent records are what you rely on if a customer disputes a message.

## 6. Translations

Consent, privacy and automatic messages are translated by AI and **have not been reviewed by a
native speaker or a lawyer**. What a person agreed to is saved in the language shown to them.
Texting rules above are about the US whatever the language.
