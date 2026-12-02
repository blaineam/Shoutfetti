---
title: Add contacts and get consent
description: Share your sign-up page, print QR code signs, let people text JOIN, and import a CSV of existing contacts.
---

# Add contacts and get consent

You may only text people who asked for your texts. This page shows the ways they can ask, and how to bring in the contacts you already have.

The key idea is simple. **Only the customer can say yes to texts.** You cannot tick a box for them. Shoutfetti records when they said yes, how, and the exact words they saw.

## The two ways people say yes

| Way | What the customer does |
|---|---|
| **Sign-up page** | Opens your link or scans your QR code, types their number, ticks the box, presses **Yes, sign me up!**, then replies **YES** to the text they get |
| **Text to join** | Texts the word **JOIN** to your business number, then replies **YES** |

The YES reply proves that the person really holds that phone. Until they send it, nothing marketing is sent.

Anything else a customer texts you goes to your inbox. It never counts as consent.

## Your sign-up page

1. Open **Inbox**, then **Texting setup**.
2. Find **Your sign-up page**.
3. Copy the link and share it. Put it on your website, in your social posts, in your email signature.

![The sign-up page on a phone](../images/signup-light.png)

The page works in nine languages. It shows who is sending, what people get, how often, "Msg & data rates may apply", how to stop and get help, and links to your terms and privacy pages. Texting consent has its own box, separate from email consent, and it is never ticked for them.

Until texting is switched on, the page says "not open yet". See [Register for texting](04-register-twilio.md).

## Printable signs and QR codes

A QR code is a square picture that a phone camera turns into a link. Shoutfetti makes two:

- One opens your **sign-up page**.
- One opens the phone's messages app with your number and **JOIN** already typed in.

To make signs for a table, a window or a party:

1. Open **Inbox**, then **Texting setup**, then **Your sign-up page**.
2. Press **Make printable signs**.
3. Two ready-made flyers appear in **Flyers**. Open them to change the colors, size or words. Print them like any other flyer.

Each sign says who is sending, what people get, how often, the rates notice, STOP and HELP, and the terms and privacy addresses.

> **Careful.** Test both codes on an iPhone **and** an Android phone before you print a hundred copies. The text code looks like `sms:NUMBER?&body=JOIN`. Some older phones ignore the pre-filled word, and the customer then has to type JOIN.

## Text-to-join

The keyword is **JOIN**. Wherever you advertise it, add the full invitation, not just "Text JOIN". Twilio requires it. `npm run twilio-answers` prints the wording, and it is also in [Register for texting](04-register-twilio.md#wherever-you-advertise-join).

When someone texts JOIN, Shoutfetti replies with your business name, that the texts are recurring marketing, how often, the rates notice, and how to stop. It asks them to reply **YES**. A plain **Y** works too.

## Bring in the contacts you already have

You can import a list. Importing **never** opts anyone in. Imported people start as "no consent", and they must still say yes themselves.

1. Open **Import**, then **Import contacts**.
2. Choose your file. A **CSV** (a spreadsheet saved as a plain table) or a **vCard** (`.vcf`) works.
3. Press **Preview**. Nothing changes yet.
4. Read the results.
   - **Needs a look** means someone might already be in your list. Tick **Add as a new person** only if they really are someone else.
5. Press **Apply**.

![Checking an import before applying it](../images/import-light.png)

Importing the same file twice makes no duplicates.

### What the CSV should look like

The first row names the columns. Names are not case sensitive. A file can have up to 5,000 rows and 5 MB.

| Column | Notes |
|---|---|
| `first_name`, `last_name` | |
| `preferred_name` | What messages use, such as "Debbie" for "Deborah" |
| `phone` | A US number is assumed if there is no country code |
| `email` | |
| `birthday` | Like `3/14`, `1980-03-14` or `March 14` |
| `tags` | Separate with a semicolon, like `friends;vip` |
| `language` | `en`, `de`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR` or `zh-Hans` |
| `notes` | Private. Never put in a message |

There are more columns, such as address. See [Command line and CSV](../CLI.md) for the full list. The columns `sms_status` and `email_status` can only opt people **out**. No file can opt anyone in.

To bring in contacts from an iPhone, export them as a vCard file, for example from Contacts at iCloud.com, then import that.

## Inviting people you already know

Shoutfetti never texts an existing contact first. To get them on your texting list:

1. Send them your sign-up link by email, social post or in person.
2. Or tell them to text **JOIN** to your business number.
3. They reply **YES**.

If someone tells you "yes, text me", still send them the link. You cannot flip them to opted in yourself.

You **can** opt someone out at any time, if they ask you in person or by phone. Open their contact and use the opt-out.

## The labels on a contact

| Label | Meaning |
|---|---|
| Text: opted in | They asked for your texts and confirmed |
| Text: no consent | You cannot send them marketing texts yet |
| Text: pending | They asked, but have not replied YES |
| Text: opted out | They said stop. Never text them |
| Text: undeliverable | Their number cannot receive texts |

If you change someone's number, they need to opt in again.

![The contact list](../images/contacts-light.png)

Tap a contact to edit them or to see their consent history.

## Good habits

- Never add people from a list you got from someone else.
- Never use these texts to recruit people to sell for you.
- Text only what people signed up for, and no more often than your sign-up page says.

More in [Rules you must follow](11-rules.md).

Next: [Send your first text](06-first-text.md).
