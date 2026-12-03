---
title: Send from your own iPhone
description: Text customers from your real phone number, with no texting service to pay or register with. Best for a small list.
---

# Send from your own iPhone

Instead of a texting service, Shoutfetti can send from **your own iPhone**. Customers see your real number, there is **nothing to register and no per-text fee**, and their replies land in your Messages as usual.

## Is this right for you?

It is a good fit if you have a **few hundred customers**, you would rather not deal with registration, and the texts come from a number people already know.

It is **not** a good fit for thousands of people. Phone companies may slow or block a personal line that sends many marketing texts, and no service stands behind it to sort that out. If that worries you, use [Twilio](04-register-twilio.md) or [Telnyx](19-telnyx.md).

> **Only briefly tried on a real iPhone.** The part on the computer is tested. A first try on a real iPhone showed that the shortcut imports, but that an earlier version's loop was not understood by iOS, so it is now one plain loop with nothing nested. If a step still shows "Variable not available", use the [hand-built version](../PHONE.md#building-the-shortcut-by-hand) and tell us which step. Treat your first send as a test, to your own number.

## How it works, in plain words

Apple does not let any app send a text for you. Its **Shortcuts** app can, once you have run a shortcut. So:

1. You write and approve a message in Shoutfetti, as always.
2. When you run the **Shoutfetti shortcut** on your iPhone, it asks Shoutfetti what is ready, sends each text itself, and reports how each one went.
3. A second setting makes the shortcut run **whenever a text arrives**, so Shoutfetti hears replies and **STOP** straight away.

All the usual rules still apply: only people who opted in, your sending hours, the daily limit, the stop list, and the monthly promise on your sign-up page. Each text is checked again at the moment the phone is given it.

## What you need

- An iPhone with the **Shortcuts** app (it comes with iOS).
- Shoutfetti running with a **public https address**, so your phone can reach it. See [Public pages on Cloudflare](03-public-pages-cloudflare.md).
- A **contact email** and your business name, saved under **Inbox, then Texting setup**.

## Step 1: Choose your iPhone

Open **Inbox**, then **Texting setup**. Under **How do texts get sent?** choose **From my own iPhone**.

## Step 2: Connect it

Under **Your iPhone**, press **Connect my iPhone**. Shoutfetti shows a **setup code** that looks like an address, a line and a long key. It is shown **once**. Only a fingerprint is kept, so nobody can read it back, including you. If you lose it, make a new one.

## Step 3: Install the shortcut

1. On your iPhone, open the page Shoutfetti shows (it ends in `/shortcut`), and tap **Get Shortcut**.
2. Tap **Add Shortcut**. When it asks for the **setup code**, paste the one from Step 2.
3. Run the shortcut once. iOS asks to let it **send messages**. Allow it.

Back in Shoutfetti, the card now says your iPhone has checked in.

## Step 4: Let it hear replies

> There is a step-by-step guide for every automation, with how to check each one: [Set up the iPhone automations](27-iphone-automations.md).

This is the step that keeps STOP working. Do not skip it.

1. In **Shortcuts**, open **Automation** and tap **New Automation**.
2. Choose **Message**. Leave the sender empty and add a **Message** filter: **contains** `STOP`.
3. Choose **Run Immediately**, then pick the **Shoutfetti** shortcut.
4. Make the same automation again for **JOIN**, **YES**, **HELP** and **START**.
5. Ask a friend to text your number the word `HELP`. Check it appears in Shoutfetti's **Inbox**.

Why one word each? An automation that runs on every message would start the shortcut for every text you get. Filtering on the words keeps it to the few that matter.

**A friend's text that happens to contain one of those words** (such as "yes, see you at five") still starts the shortcut, because Messages can only filter on "contains". Shoutfetti then **throws it away**: a message from someone who is not a customer, and is not just a keyword on its own, is not kept, shown or forwarded. A customer's own words are kept, and so is a bare JOIN, YES, STOP or HELP from anyone. A text you send to your own number comes back as an arrival, and Shoutfetti recognises it as its own words and ignores it too.

Shoutfetti will not let you switch texting on until it has heard a message this way.

**Apple does not let a shortcut make its own automations.** Importing the shortcut gives you the steps, not the triggers that start it, so each automation here (and the email one below) is made by hand in Shortcuts. To save you guessing, the **Setup check** on the **Your iPhone** card shows a tick for each one **only after Shoutfetti has seen it fire**: one for each of STOP, JOIN, YES, HELP and START, and one for the wake-up email. A missing tick says what to do.

## Step 5 (optional): Run it by itself

You can tap the shortcut whenever you send. To have it run at set times, make an automation in Shortcuts with **Time of Day**, for example 10:00 and 15:00, that runs the Shoutfetti shortcut. Texts and sign-up confirmations wait until the shortcut next runs, so a few set times keep waits short.

### Better: have Shoutfetti wake your iPhone by email

Nothing outside your iPhone can start a shortcut, and an iPhone offers no "every few minutes". But it can start one **when an email arrives**. So Shoutfetti can send you a short email when texts are waiting, and your iPhone can run the shortcut the moment it lands. This needs no Mac and nothing at home.

1. Set up your mail server under **Email**, the same one Shoutfetti uses for email. The wake-up goes through it. **Fill in for Gmail**, **iCloud Mail** and **Fastmail** buttons fill in the server, port and security for you. You add the password: an app password for Gmail (needs 2-Step Verification) or an app-specific password for iCloud.
2. In **Texting**, under **Your iPhone**, enter an email address your iPhone checks (your own, not a customer's) and press **Save**. Press **Send a wake-up now** to send one, so you have a real email to build the automation from.
3. On your iPhone, open **Shortcuts, Automation, New Automation, Email**. Choose the **sender** (the address Shoutfetti shows on the card) and put **Shoutfetti wake** in the subject. Choose **Run Immediately**, then pick the Shoutfetti shortcut.

Shoutfetti sends a wake-up only when a text is waiting, your sending hours are open, and your iPhone has not been to get it for 45 seconds. It never sends more than one every 10 minutes or six in an hour. The email says only how many texts wait: never who, or what.

**Not tried on a real iPhone yet.** Shoutfetti's side is tested against a stand-in mail server. How quickly your phone gets the email, and whether it runs the shortcut with the screen locked, depends on your mail account and iOS. Test it with **Send a wake-up now** before you rely on it.

### More ways to start it

Add any of these as an automation that runs the Shoutfetti shortcut. They start it on their own, more often than a daily time:

- **Arrive** or **Leave** a place, such as home or the shop.
- **Wi-Fi** (joining a network), **Bluetooth**, **Charger connected**, or **CarPlay**.
- **Open an app** you use every day.
- **Time of Day**, repeated at several times.

Each wakes the phone only when something happens. They help when the phone is moving about, but only the email wake-up runs when you are sitting still, so use it with them.

### A Mac that stays on

If you have a Mac that is always on, it can run the shortcut every minute and send from the same number, but your phone does not need one:

1. On the Mac, sign in to **Messages** with the same Apple ID, and add the Shoutfetti shortcut to the Mac's **Shortcuts** app (it syncs, or open the same `.shortcut` file there).
2. On your iPhone, turn on **Settings, Apps, Messages, Text Message Forwarding** for that Mac. Without it, texts to people who do not use iMessage cannot go from the Mac.
3. On the Mac, in the Shoutfetti folder, run `npm run phone-runner -- --shortcut "Shoutfetti"` to see what it would set up, then add `--install`. It runs the shortcut every 60 seconds, and again when you sign in. `npm run phone-runner -- --remove` undoes it.

The Mac must be on, awake and signed in. The iPhone's message automations from Step 4 still hear replies, JOIN, YES and STOP. If both run the shortcut, no text is sent twice: each text is handed to one of them only.

## Works while your computer is off

If your public pages are on a **Cloudflare Worker** ([Public pages on Cloudflare](03-public-pages-cloudflare.md)), your iPhone talks to the Worker instead of to your computer, so sending keeps going when the computer is asleep or off. This turns on by itself when you choose **Send from my iPhone** and your Worker is up to date. Run `npm run setup` again after updating Shoutfetti, so the Worker has it.

**What the Worker does without your computer**

- Gives your iPhone the texts you already approved, inside your sending hours and under your daily limit, in waves if you asked for them, and takes its report of how each went.
- Honors a **STOP** at once and sends the one confirmation, and answers **HELP** once a day.
- Takes in every message your iPhone passes on, and keeps it until your computer next connects.
- **Wakes your iPhone by email** when texts are due and it has not come for them (see below), so nothing needs you to open anything.

**What still needs your computer**, at least now and then

- **Writing and approving** a send, and your contacts, consent records and inbox. The Worker only holds what you have approved.
- **Sign-ups by text**: when someone texts JOIN, their confirmation ("reply YES") is made when your computer next connects, so it can be hours late.
- **Replies and holds**: a message that sounds like "please stop texting me" is held for you when the computer reads it.

**Letting the Worker send the wake-up email.** Under **Your iPhone**, enter the address your iPhone watches, as in [the automations guide](27-iphone-automations.md). Then, under **Email**, switch on **Let the Cloudflare Worker send my approved email**. The Worker is given your mail login, sealed, and sends only that short note, at most one every 10 minutes and six an hour. Until you do, the wake-up is sent by your computer, which only works while it is on. The **Setup check** says which is doing it.

> **Not tried on a real Cloudflare account yet.** This is tested against stand-ins for the Worker's database and mail server, and against the real Worker code. If something differs on Cloudflare, tell us.

### With no computer at home at all

Shoutfetti itself can run on any small always-on computer instead of a Mac that sleeps: a Raspberry Pi, a NAS, or a small rented server, with the Worker in front of it. See [Install](../INSTALL.md) (the Docker steps). Then the "computer" that is sometimes off is one that is always on, and your iPhone and the Worker do the rest.

## Step 6: Switch texting on

Back under **Texting setup**, tick the box that says you understand the texts come from your own number, and press **Switch real texting on**.

Send your first message to **only yourself and one friend**.

## What is different from Twilio

| | Your iPhone | Twilio |
|---|---|---|
| Cost | None beyond your phone plan | A little per text, plus registration fees |
| Registration | None | Required, takes days |
| Number customers see | Your own | A new number |
| Speed | A text every few seconds, up to thirty each time it runs | Fast |
| Delivery reports | Only whether the shortcut sent it | Per text |
| Pictures | Sent as a link, shown as the picture | Real picture messages |
| Replies | In your Messages, also in Inbox | Forwarded to your cell |
| Works when the phone is off | No: texts wait | Yes |

## If something does not work

- **"Your iPhone has not checked in yet."** Run the shortcut by hand. If it shows an error about the address, the setup code was pasted wrongly or Shoutfetti's public address is not reachable from the phone's network. Open the address in Safari to test.
- **The shortcut will not install.** Open the page in **Safari** itself, not inside another app. If iOS still refuses it, tell us which iOS version you have, and use the hand-built version in [the reference](../PHONE.md).
- **Texts are "unknown".** The phone took them and never said how they went, for example because the shortcut was stopped part way. Shoutfetti never sends an unknown text again by itself. Check your Messages to see whether it was sent, then mark it in **History**.
- **A text did not leave.** Open Shortcuts, run it, and watch for a permission question on the first run.
- **Replies do not appear.** Open the Message automation in Shortcuts and check it is set to **Run Immediately** and is switched on.

## Keeping it safe

- The setup code is a key to your texting. Treat it like a password and never share it. **Disconnect** under **Your iPhone** stops it at once.
- Only the Shoutfetti shortcut should use it. The shortcut file itself holds no key.
- Shoutfetti only gives the phone texts for people who opted in, and never repeats a text it cannot confirm.

See also: [Rules](11-rules.md), [Keeping it safe](10-keeping-it-safe.md), [Troubleshooting](12-troubleshooting.md).
