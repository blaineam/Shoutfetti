---
title: Set up the iPhone automations
description: The few automations that make your iPhone run the Shoutfetti shortcut at the right moments, and how to check each one works.
---

# Set up the iPhone automations

The Shoutfetti shortcut only does something when it runs. An iPhone will not run it by itself, and Apple does **not** let a shortcut create its own automations. So you make a few **automations** once, by hand, that say *when* to run it. Each takes about a minute.

You need two kinds:

| Kind | Starts the shortcut when | Needed for |
|---|---|---|
| **Message** (five of them) | someone texts your number one of the words **STOP, JOIN, YES, HELP or START** | STOP and sign-ups working. Required. |
| **Email** (one) | Shoutfetti emails you that texts are waiting | Sending campaign texts without you opening anything. Recommended. |

You will also find a few optional extras at the end.

> **Keep the Shoutfetti shortcut itself first.** Do [Send texts from your iPhone](18-send-from-iphone.md) steps 1 to 3 before this, so the shortcut exists and has run once.

## How to make any automation

These steps are the same each time. Only step 3 changes.

1. Open **Shortcuts**, tap **Automation** at the bottom, then tap **+**.
2. Choose **Message** or **Email**, as below.
3. Fill in the filters (below), then tap **Next**.
4. Tap **New Blank Automation**, then **Add Action**. Search for **Run Shortcut**, tap it, then tap **Shortcut** and choose **Shoutfetti**.
5. Tap **Next**. Choose **Run Immediately**, and turn **Notify When Run** **off**. Tap **Done**.

**Run Immediately** matters. Without it your iPhone asks you to tap a notification every time, and nothing runs on its own. If you do not see the choice, make sure you are on a recent iOS and try again. Wording moves around between iOS versions, so look for the same idea if a label differs.

## The five message automations

Make one for each word: **STOP**, **JOIN**, **YES**, **HELP**, **START**.

At step 3, choose **Message**, leave **Sender** empty, and add a **Message** filter: **contains** the word, for example `STOP`. Then follow steps 4 and 5.

> **Why one for each word?** An automation that runs on every message would start the shortcut for every text you get. Filtering on the five words keeps it to the ones that matter. A friend who texts "yes, see you at five" still starts it, because Messages can only filter on "contains", but Shoutfetti then **throws that text away**. It is not stored, shown or forwarded. See [step 4 of the iPhone guide](18-send-from-iphone.md#step-4-let-it-hear-replies).

The first time one runs, iOS may ask you to allow things the shortcut does, such as sending a message or reaching Shoutfetti's address. Choose **Always Allow**.

## The email automation (the wake-up)

An iPhone cannot run a shortcut "every few minutes". It can run one **when an email arrives**, so Shoutfetti emails you a short note when texts are waiting.

**First, in Shoutfetti**

1. Set up your mail server under **Email**. The buttons **Fill in for Gmail**, **iCloud Mail** and **Fastmail** fill in the server for you.
2. Open **Texting**, find **Wake my iPhone by email**, enter an email address that your iPhone checks, and press **Save**.
3. Press **Send a wake-up now**. This sends a real email so your iPhone has one to learn from.

**Then, on the iPhone**

At step 3 of "How to make any automation", choose **Email**, and set:

- **Sender**: the address Shoutfetti shows on the card, under "the address Shoutfetti sends from".
- **Subject contains**: `Shoutfetti wake`.

Then follow steps 4 and 5. The filters keep it from running for any other email.

With a Cloudflare Worker, the Worker can send this email itself, even while your computer is off: see [Works while your computer is off](18-send-from-iphone.md#works-while-your-computer-is-off).

Shoutfetti sends a wake-up only when a text is waiting, your sending hours are open, and your iPhone has not already been to get it. It never sends more than one every 10 minutes, or six in an hour. The email only says how many texts wait.

> Your iPhone must check that mail account promptly. An account set to fetch only now and then is slow to start the shortcut. Turn on **Push** for it in **Settings, Mail, Accounts, Fetch New Data**, or use an account that supports it, such as iCloud.

## Check that each one works

Open **Texting**, then **Your iPhone**, and look at the **Setup check**. A tick appears **only after Shoutfetti has seen that automation fire**.

| Line | How to get its tick |
|---|---|
| The shortcut has run on your iPhone | Run the shortcut once by hand. |
| Message automation for STOP, JOIN, YES, HELP, START | From **another phone**, text your number that word. (A text you send to your own number does not count: it comes back as Shoutfetti's own words and is ignored.) |
| Wake-up email | Press **Send a wake-up now** and wait a few seconds. The tick appears when your iPhone ran the shortcut within ten minutes. |

A line with no tick tells you what to do next. Shoutfetti will not let you switch texting on until at least one message automation has been seen working.

## If one does not run

- **Nothing happens at all.** Check the automation says **Run Immediately**, not **Ask Before Running**.
- **It ran once, then stopped.** Open the automation and check it is switched on. iOS turns an automation off if you edit the shortcut it runs and the link is lost. Open the automation and pick **Shoutfetti** again.
- **Message automations fire but Shoutfetti shows no tick.** The shortcut needs your setup code. Run it by hand once and check it can reach Shoutfetti (see [Send texts from your iPhone](18-send-from-iphone.md)).
- **The email one is slow.** See the note on **Push** above.
- **It works at home but not out and about.** Your iPhone needs the internet to reach Shoutfetti's address. On mobile data that means the public address must be reachable from outside your home network.
- **Replaced the shortcut with a new copy.** An automation points at one specific shortcut. If you add the Shoutfetti shortcut again, it may be named "Shoutfetti 2". Point each automation at the one you want to keep, or delete the old one first.

## Optional extras

These start the shortcut at other moments. They are not needed if the email one works, but they help while you are moving about:

- **Arrive** or **Leave** a place, such as home or the shop.
- **Wi-Fi**: joining a network, **Bluetooth**, **Charger connected**, **CarPlay**.
- **Open an app** you use every day.
- **Time of Day**, repeated at several times.

Make each the same way. Choose it at step 2, then do steps 4 and 5. Each runs the shortcut only when something happens, so they cannot replace the email one when you are sitting still. And each wake that finds nothing waiting does nothing.

## A Mac that stays on

If you have a Mac that is always on, it can run the shortcut every minute instead. See [A Mac that stays on](18-send-from-iphone.md#a-mac-that-stays-on). Most people do not need this.
