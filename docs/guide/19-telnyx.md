---
title: Send through Telnyx
description: A texting service that usually costs less per text than Twilio. Same US registration, set up in Shoutfetti with an API key.
---

# Send through Telnyx

**Telnyx** is a texting service like Twilio. It usually charges a little less for each text, and costs about the same for the number each month. The US registration is the same: a business must be registered before it can text customers.

> **Not tried with a real Telnyx account.** Shoutfetti's side is tested against a stand-in built from Telnyx's documentation. Telnyx's screens and prices change, so if one differs from what is written here, trust the screen, and tell us.

## Is this right for you?

Choose Telnyx if you want a texting service, as with [Twilio](04-register-twilio.md), and a lower price per text matters. At a small list's volume, most of the cost is fixed (the number and registration fees), so the saving may be small. Check Telnyx's current price list before deciding.

Choose [your own iPhone](18-send-from-iphone.md) instead if you have only a few hundred customers and want texts from your real number.

## What is different from Twilio

| | Telnyx | Twilio |
|---|---|---|
| Sending | Through its API, with an API key | Through its API, with an account SID and token |
| Replies | Sent to a webhook address you set in Telnyx | Same, set for you by Shoutfetti |
| Checking a message is genuine | A signed message, checked with Telnyx's public key | A signed message, checked with your token |
| Catching a STOP missed while this computer was off | Cannot look back. Telnyx blocks anyone who texted STOP and sends the message again later | Looks back through recent messages |
| Sending while this computer is off (Worker) | Not available | Available |
| Works while this computer is off | Replies wait in your Cloudflare Worker, if you use one | Same |

The missed-STOP row matters. With Twilio, Shoutfetti can read back recent messages when it starts, so a STOP that arrived while the computer was off is never missed. Telnyx has no such list, so Shoutfetti depends on two things: **Telnyx itself refuses to send to anyone who texted STOP**, and it **retries a message that it could not deliver**. Keep your computer, or your Cloudflare Worker, on during campaigns.

## Step 1: Make an account and buy a number

1. Sign up at Telnyx and finish their identity checks.
2. In the portal, search for and **buy a number** with texting. A local number needs a [10DLC registration](04-register-twilio.md#step-3-make-a-twilio-account-and-buy-a-number); a toll-free number needs toll-free verification instead.
3. Create a **messaging profile** and attach your number to it.

## Step 2: Register your business

Texting customers needs a registered brand and campaign, as with Twilio. Run `npm run twilio-answers` to print a sheet of answers. Telnyx's forms ask for the same things (business details, what you send, how people opt in, and sample messages), so you can copy from it. The review takes days, so start early. Do not switch texting on until it is approved.

## Step 3: Get two things from Telnyx

In the Telnyx portal:

1. Create an **API key**. It starts with `KEY`. Copy it now: Telnyx shows it once.
2. Find your account's **public key**. It is 44 characters and is for checking that messages really come from Telnyx.

## Step 4: Connect it in Shoutfetti

1. Open **Inbox**, then **Texting setup**. Under **How do texts get sent?** choose **Through Telnyx**.
2. Under **Telnyx account**, enter the **API key**, your **Telnyx phone number**, and the **public key**, then press **Save Telnyx details**.
3. Press **Test connection**. It checks the key and that the number is on your account.

The key is stored encrypted and never shown again.

## Step 5: Tell Telnyx where to send replies

Shoutfetti shows an address ending in `/hooks/telnyx`. In the Telnyx portal, open your messaging profile and set its **webhook URL** to that address, with **API version 2**. Telnyx now sends it every reply, and a report on every text you send.

If you use a Cloudflare Worker for your public pages, update it first by running `npm run setup`, so it passes Telnyx's messages on. Shoutfetti warns you if the Worker is too old.

## Step 6: STOP and HELP

Telnyx can answer STOP and HELP itself. Under **Texting setup**, **Who answers STOP and HELP?** should say **Telnyx (usual)**. If you turned Telnyx's own replies off, choose **Shoutfetti**, so people always get one answer, not none or two.

## Step 7: Switch texting on

Tick the box saying Telnyx has approved your campaign and press **Switch real texting on**. Send the first message to **only yourself and one friend**.

## If something does not work

- **"That number is not on this Telnyx account."** The number is typed differently, or belongs to another Telnyx account. Copy it from the portal.
- **Test connection says 401 or 403.** The API key is wrong, or was made for another account. Make a new one.
- **Replies do not appear.** Check the webhook address in your messaging profile, that it uses API version 2, and that the public key was pasted whole. A reply that is not signed by that key is refused.
- **A text shows "undelivered".** Telnyx and the phone company said it could not be delivered. The reason shows next to it, with Telnyx's error code.
- **The message was refused because the person texted STOP.** Shoutfetti adds them to your stop list, and never texts them again.

See also: [Rules](11-rules.md), [Keeping it safe](10-keeping-it-safe.md), [Troubleshooting](12-troubleshooting.md).
