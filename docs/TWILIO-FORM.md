# Filling in Twilio's registration

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers Twilio registration in plain words, one short step at a time: [this part](guide/04-register-twilio.md). This page is the full reference.

> **Texting has been tried with real accounts.** This page follows Twilio's documentation as read on
> 2026-12-01. If a screen differs from what is described here, trust the screen, and tell us.

Texting needs Twilio to approve the business before anything can be sent: a one-time **brand**
registration and a **campaign** (about five business days to review). **Print every answer, already
filled in from your own settings:**

```sh
npm run twilio-answers
```

Set the business name, contact email and Twilio number first, and run setup so the address is a
real https one. The command tells you what is still missing. The rest of this page explains the
choices behind the answers.

## Which path

Twilio asks whether the business has a **tax ID**.

- **No tax ID** (someone who files under their own Social Security number, as many independent
  sellers do): the **Sole Proprietor** path.
  - One campaign, **one phone number**, about 1,000 messages a day to T-Mobile customers and
    about 3,000 across US carriers. That is plenty for a small customer list.
  - The only use case is **Sole Proprietor**. There is no separate "marketing" choice. You tell
    the reviewers the messages are promotions in the description, and that is what the answers
    here do. Twilio's page does not say outright that marketing is approved on this path.
  - The brand needs a **code texted to the owner's own US or Canadian mobile phone**, which cannot
    be a Twilio number. Reply to it within 24 hours or the brand stays unapproved.
- **A tax ID** (EIN): the Standard or Low-Volume Standard path, where Marketing is a use case,
  and the form also asks for the website. Do not use the sole-proprietor path with an EIN.

Costs: Twilio shows the one-time brand fee on screen before you agree, and charges a campaign
review fee. This page could not read Twilio's fee list; check the Console. The number is extra.

## The screens

**Starter profile**: a profile name, first and last name, an email address you read, a phone number
and a US or Canadian address. Use your real details; they are compared with the brand.

**Brand**: brand type Sole Proprietor, a brand name (the business name, or the owner's name), and
the mobile number for the code. The vertical is optional; pick `RETAIL`.

**Campaign**, the part that fails most often:

| Field | What to put | Limits |
|---|---|---|
| Campaign description | Who sends, to whom, and why: marketing texts to your own customers who signed up | 40 to 4,096 characters. One word like "Marketing" is rejected. |
| How do end-users consent? | Both opt-ins (web form, text JOIN), the exact words they agree to, the YES step | 40 to 2,048 |
| Sample messages | Two to five real ones, each with the **business name**, an **opt-out** ("Reply STOP to unsubscribe"), and `[square brackets]` for parts that change | 20 to 1,024 each |
| Links, phone numbers | Tick each one that appears in a sample message | |
| Privacy Policy and Terms URLs | Your `/privacy` and `/terms` addresses | They must open without signing in |
| Opt-in keywords | `JOIN` | |
| Opt-in message | The text sent after someone texts JOIN, with the business name, "recurring", HELP and STOP | 20 to 320 |
| STOP and HELP | Leave Twilio's defaults on | |

Reviewers open your sign-up page. It must be public, work, and show the consent wording, the
STOP/HELP instructions, how often you text, and links to terms and privacy. Shoutfetti's `/join`
page does this. Twilio says your privacy policy must state that mobile numbers are not shared
for marketing, which the generated one does.

## The web form

Twilio's example page for "Web Form" lists nine requirements. The `/join` page meets each:

| Twilio asks for | `/join` |
|---|---|
| Phone number field | "Mobile number" |
| Consent checkbox, **not** pre-ticked | Unticked, and nothing is sent unless it is ticked |
| Clear description of the messages | "promotions, event invitations and birthday greetings" |
| Frequency | "up to N per month", from your Texting setup |
| "Msg & data rates may apply" | In the checkbox wording |
| HELP and STOP | In the checkbox wording |
| Links to Terms and Privacy | Beside the checkbox and in the footer |
| Clear button wording | "Yes, sign me up!" |

Twilio's two "important notes" are about bundling. Shoutfetti texts **marketing only**, so there is
no transactional box to keep apart, and there is no "I agree to the Terms" checkbox mixed in with
the texting consent. Email consent has its own, separate checkbox. Keep it that way if you
change the page.

If the form is not live when you register, Twilio asks for a public screenshot instead. Until
texting is switched on the form shows "not open yet" with a greyed button, so register once the
pages are live, or give Twilio a screenshot after opening sign-ups.

## Keywords are fine, if the flow is right

Twilio's own example page for "Via Text (Keyword Campaign)" asks for the same flow Shoutfetti
uses. Every point is built in:

| Twilio asks for | Shoutfetti |
|---|---|
| A clear keyword and the number to text | `JOIN` and your number, on the sign-up page and in the invitation wording `npm run twilio-answers` prints |
| Welcome message explaining the service | The reply to JOIN: business name, "recurring marketing texts", frequency |
| A request for final confirmation | "Reply YES" (a plain `Y` works too). Nothing marketing is sent before it |
| A confirmation once enrolled | "You're subscribed. Up to N msgs/month. Msg & data rates may apply. Reply STOP to cancel, HELP for help." |
| Frequency, "msg & data rates may apply", HELP, STOP, links to terms and privacy | In both the invitation and the welcome message |

The one thing that is up to you: **put the invitation wording wherever you advertise the
keyword** (a flyer, a post, a sign), not just "Text JOIN".

## QR codes

Twilio treats a QR code as marketing material that leads to one of the two flows above, so it
needs: a short description of what the code does, why to sign up, how often you text, and your
business name, plus either the web form (which must work well on a phone) or, for the text flow,
a code that opens the messages app with your number and `JOIN` **already filled in**.

In **Inbox > Texting setup > Your sign-up page**, Shoutfetti shows both codes and **Make printable
signs** adds two ready flyers to Flyers: one whose code opens the sign-up page, one whose code
starts a text to JOIN. Each says who is sending, what you get, how often, the rates notice, STOP
and HELP, and the terms and privacy addresses, in your customers' language. They are ordinary
flyers, so restyle, resize or print them like any other. Twilio's note applies: **test the codes on
an iPhone and an Android phone before printing.** The text code is `sms:NUMBER?&body=JOIN`; some
older phones ignore the pre-filled word, and the customer then has to type JOIN.

## Be truthful about what you sell

Describe the business as it is, including that you sell for a direct-sales company if you do.
Reviewers decide, and a registration that hides something can be cancelled later, with the number.
Twilio's pages read for this guide say nothing about direct sales either way; some third-party
checklists list multi-level marketing as a reason to reject. The question to ask Twilio first is in
[Compliance](COMPLIANCE.md#1-open-risk-multi-level-marketing). Never use these texts to recruit.

## After approval

Back in Shoutfetti, in **Inbox > Texting setup**, connect the number and switch texting on, then
do the [first live test](TEXTING.md#5-first-live-test).
