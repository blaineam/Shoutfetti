---
title: Register for texting with Twilio
description: Step by step Twilio registration, with the exact answers for every field, printed for you by one command.
---

# Register for texting with Twilio

Before anyone can be texted, Twilio has to approve your business. That is a one-time job. It sounds scary, but it comes down to filling in three forms. Shoutfetti prints every answer for you, so you copy and paste.

> **Texting has been tried with real accounts.** This page follows Twilio's documentation as read on 2026-12-01. If a screen looks different from what is described here, trust the screen, and tell us.

## The short version

1. Check the [rules](11-rules.md) fit your business.
2. Get your [public pages](03-public-pages-cloudflare.md) live.
3. Make a Twilio account and buy a number.
4. Connect that number to Shoutfetti. Do **not** switch texting on yet.
5. Run `npm run twilio-answers`.
6. Copy the answers into Twilio's three forms: profile, brand, campaign.
7. Wait about five business days.
8. Switch texting on.

## Step 1: Check your business is allowed

Twilio's rules restrict some kinds of businesses. If you sell for a direct-sales company, read [Compliance](../COMPLIANCE.md#1-open-risk-multi-level-marketing) first. It has a question to send Twilio, so you hear their answer before you pay for anything.

Describe your business truthfully. A registration that hides something can be cancelled later, together with your number.

## Step 2: Get your public pages live

Twilio's reviewers will open your sign-up page. It must work, and it must be public. Follow [Public pages on Cloudflare](03-public-pages-cloudflare.md) first.

In Shoutfetti, also fill in:

1. **Settings:** your business name.
2. **Inbox, then Texting setup:** a contact email (it appears on your public pages), your own cell number for forwarded replies, and the most texts per month you will send anyone.

## Step 3: Make a Twilio account and buy a number

Twilio's own screens change often, so we cannot show them here. In their Console:

1. Create an account.
2. Buy a **local** number that can send picture messages.

Do not buy a toll-free number if you sell for a direct-sales company. See [Compliance](../COMPLIANCE.md).

### What it costs

Twilio charges for the number, the registration, each text and carrier fees. Prices change, so look at Twilio's page. Twilio shows its one-time brand fee on screen before you agree. Enter your rates under **Settings** in Shoutfetti to see estimates before each send.

## Step 4: Connect Twilio to Shoutfetti

1. In Twilio's Console, find your **Account SID** and **Auth Token**. If you cannot spot them, search Twilio's help for "Account SID". The Auth Token is like a password, so keep it private.
2. In Shoutfetti, open **Inbox**, then **Texting setup**. Or use the setup guide.
3. Paste the Account SID and Auth Token. Press **Find my numbers** and pick yours.
4. Press **Save**, then **Test connection**.

The token is stored encrypted and never shown again. **Stop here.** Do not tick the approval box or switch real texting on. That is for after Twilio says yes.

## Step 5: Print your answers

In Terminal, in the Shoutfetti folder:

```sh
cd ~/Shoutfetti
npm run twilio-answers
```

It prints every answer, already filled in with your business name, number and addresses. If something is missing, it starts with **FIX THESE FIRST** and tells you what to do. Fix those, then run it again.

Keep the output open in Terminal while you work in Twilio's Console. Copy each answer into the matching field.

## Step 6: Choose your path

Twilio asks if your business has a **tax ID**, also called an [EIN](14-glossary.md#ein).

- **No tax ID.** You file under your own Social Security number, as many independent sellers do. Use the **Sole Proprietor** path. This guide is written for it.
  - You get one campaign and **one phone number**.
  - You can send about 1,000 messages a day to T-Mobile customers, and about 3,000 across US carriers.
  - The brand needs a [code texted](14-glossary.md#one-time-code) to **your own** US or Canadian mobile phone. It cannot be a Twilio number. Reply within 24 hours, or the brand stays unapproved.
- **A tax ID.** Use Twilio's Standard or Low-Volume Standard path instead. Marketing is a choice there, and the form also asks for your website. Do not use the sole proprietor path if you have an EIN.

## Step 7: Fill in the forms

Twilio's path is **Messaging, then Regulatory Compliance, then Onboarding**. There are three parts.

### Part 1: The starter profile

| Field | What to put |
|---|---|
| Profile Name | Your name or your business name |
| First name, Last name | The real name of the owner. Twilio compares it with the brand |
| Email address | An email you actually read. Not a disposable one |
| Phone number | The owner's own number. Any line type |
| Address | A US or Canadian address. A home address is accepted |

### Part 2: The brand

| Field | What to put |
|---|---|
| Brand type | **Sole Proprietor**. Fixed on this path |
| Brand name | Your business name, or your first and last name. A "doing business as" name is fine |
| Vertical (optional) | **RETAIL**. There is no direct-sales choice, and this is the closest fit |
| Mobile number for the code | **Your own** US or Canadian mobile. Twilio texts it a code |

Twilio shows the one-time brand fee here. Read it before you agree.

### Part 3: The campaign

This is the part that fails most often, so it matters that the answers are good. `npm run twilio-answers` writes them for you. Copy them as printed.

| Field | What it wants | Limits |
|---|---|---|
| Use case | **Sole Proprietor**. It is the only choice on this path | |
| Messaging Service | **Create a new one**. Use a new, empty service | One number per campaign |
| Campaign description | Who sends, to whom, and why. Say these are marketing texts to your own customers who signed up. One word like "Marketing" is rejected | 40 to 4,096 characters |
| How do end-users consent? | Both ways people opt in (web form and text JOIN), the exact words they agree to, and the YES step | 40 to 2,048 |
| Sample messages | Two to five real ones. Each has your business name, an opt-out ("Reply STOP to unsubscribe"), and `[square brackets]` for parts that change | 20 to 1,024 each |
| Embedded links | Tick yes if a sample has a link | |
| Phone numbers in messages | Tick it only if a message contains one | |
| Direct lending, age-gated | No, no | |
| Privacy Policy URL | Your `/privacy` address | Must open without signing in |
| Terms and Conditions URL | Your `/terms` address | Must open without signing in |
| Opt-in keywords | `JOIN` | |
| Opt-in message | The text sent after someone texts JOIN. It has your business name, the word "recurring", HELP and STOP | 20 to 320 |
| Opt-out and help | Leave Twilio's defaults on | |

The printout also shows the character count against each limit, so you know before Twilio does.

Twilio reviewers will open your sign-up page. Shoutfetti's `/join` page is built to pass: a mobile number field, an unticked consent box, a plain description, how often you text, "Msg & data rates may apply", HELP and STOP, and links to your terms and privacy. See [Filling in Twilio's registration](../TWILIO-FORM.md#the-web-form) for the nine requirements, checked one by one.

> **Tip.** If your sign-up form is not live when you register, Twilio asks for a public screenshot instead. Until you switch texting on, the form says "not open yet" and its button is greyed out. So register once your pages are live.

## Step 8: Wait

Twilio says review takes up to about five business days. Nothing can be sent until the campaign is approved. Use the time to [add your contacts](05-contacts-and-consent.md) and make some [flyers](09-flyers-and-labels.md).

## Step 9: Switch texting on

Once Twilio approves:

1. Back in Shoutfetti, open **Inbox**, then **Texting setup**.
2. Press **Connect incoming texts**. This changes one setting in Twilio: where your number delivers incoming texts. If the number already sends them somewhere else, you will see where, and must confirm.
3. Tick the approval box and press **Switch real texting on**.
4. Tick **Accept sign-ups on the web form** and save.

Then go to [Send your first text](06-first-text.md).

## Wherever you advertise JOIN

The printout also has a **sign-up invitation**. Use it on every flyer, post or sign that says "Text JOIN". Twilio wants the number to text, how often, the rates notice, HELP, STOP and links to terms and privacy every time, not just "Text JOIN". The [printable signs](05-contacts-and-consent.md#printable-signs-and-qr-codes) in Shoutfetti already have all of it.

## If Twilio says no

Everything else still works: contacts, flyers, email and social. Twilio will say why. Fix it and apply again. If you cannot get approved, see [Roadmap, if Twilio says no](../ROADMAP.md#if-twilio-or-the-carriers-say-no).
