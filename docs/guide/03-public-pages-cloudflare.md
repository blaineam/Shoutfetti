---
title: Public pages on Cloudflare
description: Put your sign-up page on a free Cloudflare Worker, so customers can reach it even when your computer is off.
---

# Public pages on Cloudflare

Texting needs a public web address. Twilio, and your customers, have to be able to open your sign-up page, your terms and your privacy page. The easiest way to get one is a [Cloudflare Worker](14-glossary.md#worker). It is free, and you have nothing to host.

> **Not tried on a real account.** The Worker is tested on Cloudflare's local test runtime, not on a real Cloudflare account. The setup steps follow Cloudflare's documentation. Expect to fix something on the first real deploy, and tell us what.

## What lives where

Shoutfetti itself stays on your computer. Only the part the public touches goes to Cloudflare.

| On Cloudflare (the Worker) | On your computer |
|---|---|
| Sign-up form, terms and privacy pages, in nine languages | The app: contacts, flyers, messages, sending |
| Pictures that Twilio fetches for picture texts (kept 3 days) | Your database, backups and keys |
| A mailbox that catches sign-ups, replies, delivery reports and email unsubscribes | Every check that matters: Twilio's signature, consent, limits |

Your computer only ever **dials out** to the Worker. Nothing connects in. So you open no ports and change no router settings.

You open Shoutfetti itself at `http://localhost:8787`. Only you can reach that address.

## Set it up

You need a free Cloudflare account. If you do not have one yet, make one at [cloudflare.com](https://www.cloudflare.com). Setup will open the sign-in page for you.

1. In Terminal, go to the Shoutfetti folder and run setup:

   ```sh
   cd ~/Shoutfetti
   npm run setup
   ```

2. When it asks how you will use Shoutfetti, type **2** and press Return.
3. Sign in to Cloudflare when your browser opens. Allow what it asks. This happens the first time only.
4. Give the Worker a name, such as `my-shop`. Setup suggests one.
5. Choose the address style:
   - **A `.workers.dev` address** is the easy choice.
   - **Your own domain** looks more established to Twilio's reviewers. It costs nothing extra if the domain is already on Cloudflare.
6. Wait. Setup makes a small database and storage, sends the Worker to Cloudflare, gives it a secret key, and saves the key on your computer.
7. Setup finishes the same way as before: it builds the app, offers the background service, and opens your browser.

Nothing is texted, emailed or posted during setup.

> **Tip.** Choose the address you will keep. If you switch later, every link you already texted or emailed points at the old address, and your Twilio registration does too.

## After you update Shoutfetti

Run `npm run setup` again. It updates the Worker too. The app checks that the two match and tells you if they do not.

## Two things only you can do later

When you get to [texting](04-register-twilio.md), you will need to:

1. Tell Twilio to deliver replies to your Worker. In Shoutfetti, open **Inbox**, then **Texting setup**, then **Incoming texts**, and press **Connect incoming texts**.
2. Check that your Twilio registration lists your Worker's addresses (your sign-up, terms and privacy pages).

## Is it safe?

- **The key.** A secret key on your computer lets it read the mailbox and publish pages. Without the key, the Worker refuses everything private.
- **Sending waits for the mailbox.** Nothing is texted or emailed unless the mailbox was read in the last minute. So if someone replied STOP while your computer was off, that is applied **before** anything else goes out. If the Worker cannot be reached, sending pauses. Social posting is not affected.
- **By default the Worker holds none of your passwords.** Not your Twilio token, not your email passwords. The one exception is the optional [Send while this computer is off](#send-while-this-computer-is-off) below, which you switch on yourself.
- **Limits.** The form allows 6 tries an hour per visitor, and a hidden trap catches robots.

## What Cloudflare can see

Sign-ups and incoming texts pass through Cloudflare. A phone number, email, name, birthday or the words of a text sit in its database until your computer collects them. That is usually a few seconds, and at most 14 days if your computer is off. Page visits show up in Cloudflare's normal logs.

Your terms and privacy pages say your texting provider, carriers and email provider receive phone numbers. If you use a Worker, consider naming Cloudflare too. This is not legal advice. Changing the wording of those pages is not yet possible in the app.

## The other choice: your own address with a tunnel

Choice 3 in setup serves the public pages from your own computer, through a Cloudflare Tunnel, on a web address you own. It needs a domain already on Cloudflare, and your computer must be on for customers to reach your sign-up page. Most people should choose the Worker instead. The steps and the dashboard clicks are in [Installing, the public address](../INSTALL.md#the-public-address).

Do not put a Cloudflare Access login in front of the whole address. Twilio and your customers need to reach the sign-up pages.

## Free plan limits

Cloudflare's free plan allows 100,000 Worker requests a day. Your computer asks the mailbox about every 5 seconds, which is about 17,000 a day. Check [Cloudflare's current limits](https://developers.cloudflare.com/workers/platform/limits/) in case they changed.

More detail is in [Public pages on Cloudflare Workers](../CLOUDFLARE.md).

Next: [Register for texting with Twilio](04-register-twilio.md).

## Send while this computer is off

Optional, for texts and for email. Once you approve a send, the Worker can send it on schedule, so your computer can sleep. You still write and approve on the computer.

1. Run `npm run setup` once to update your Worker. It adds a once-a-minute timer.
2. In Shoutfetti, open **Inbox**, then **Texting setup** (for texts) or **Email setup** (for email), then find **Send while this computer is off**.
3. Tick **Let the Cloudflare Worker send my approved texts** (or **email**) and press **Save settings**. The page says **Ready** when it is set. You can switch texts and email on separately.

If you send from your own iPhone instead of Twilio, the Worker gives the texts to your iPhone, and this is on by itself: see [Send texts from your iPhone](18-send-from-iphone.md#works-while-your-computer-is-off).

From then on, **Check and send** says *It will be sent from Cloudflare, so this computer may go to sleep*. History shows **From Cloudflare** next to those sends.

**What the Worker keeps.** Your Twilio sign-in (or your mail server's) and only the people in each approved batch, both sealed, and it clears each message as soon as it is sent. It does not get your contact list. **STOP still works at once**, even with the computer off. For email, the unsubscribe link in a waiting message works at once too.

**Honest limits.** On Cloudflare's free plan it sends about 10 to 15 messages a minute. A send that gets no clear answer pauses and is never repeated for you. Email needs a mail server on port 587 or 465 (Cloudflare does not allow port 25). Bounce and spam reports, and unsubscribes sent by replying, wait for your computer to be on. Anyone who controls your Cloudflare account could read what is waiting. More in [Cloudflare Worker notes](../CLOUDFLARE.md#sending-while-your-computer-is-off).
