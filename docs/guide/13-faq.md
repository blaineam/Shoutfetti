---
title: FAQ
description: Quick answers to the questions people ask most.
---

# FAQ

## Getting started

### Do I need to be technical?

No. You paste one line into Terminal, answer a few questions, and use a web page after that. If a word is new, look it up in the [glossary](14-glossary.md).

### Does it cost anything?

Shoutfetti is free and open source (AGPL-3.0). The services you connect have their own prices: Twilio for texts, your email service, SmartPost for social posts. Cloudflare's free plan is enough for the public pages. See [What it costs](04-register-twilio.md#what-it-costs).

### Where is my data?

On your computer, in your [data folder](14-glossary.md#data-folder). There is no tracking. If you use a Cloudflare Worker, sign-ups and replies pass through Cloudflare for a few seconds until your computer collects them. See [What Cloudflare can see](03-public-pages-cloudflare.md#what-cloudflare-can-see).

### Can it send by itself every month, or around a holiday?

Yes. A [repeating send](17-repeating-sends.md) goes out again on its own: every month or week, or a set number of days before a holiday such as Valentine's Day or Black Friday, or before a date of your own. A birthday message to people whose birthday is that month works the same way. They send without asking, so each one can have an end date, can be paused or skipped, and a time that was missed is skipped rather than sent late.

### Does my computer have to stay on?

To **write and approve** a send and to look at History, the computer has to be on (or reachable). To **send**, it does not have to stay on if you use a Cloudflare Worker and switch on [Send while this computer is off](03-public-pages-cloudflare.md#send-while-this-computer-is-off), for texts, for email or both: once you approve a send, the Worker sends it on schedule. Without that option nothing is sent until the computer is back. The Worker also keeps your sign-up page up and catches STOP replies while the computer is off. Bounce and spam reports, and unsubscribes sent by replying, wait for the computer to be on. Posts already **Scheduled** in SmartPost publish with the computer off, too.

### Can I use it on my phone?

You can open Shoutfetti in a phone's browser, on the same address you use on the computer. The layout is made for phones, with a bar along the bottom. It has been checked in Chrome at phone widths, not yet on a real iPhone or iPad. Your computer still has to be running it.

### Which computers work?

A Mac is the tested choice. Linux has a service but has never run on a real Linux computer. Windows is untested. See [Other computers](02-install.md#other-computers).

## Texting

### Why is registering with Twilio needed?

US carriers require businesses to register before they send marketing texts. Twilio collects it for them. It is a one-time job. See [Register for texting](04-register-twilio.md).

### How long does approval take?

Twilio says up to about five business days.

### Can I just text my existing customers?

Not until they opt in. Send them your sign-up link or ask them to text JOIN. See [Add contacts and get consent](05-contacts-and-consent.md).

### Can I mark someone as opted in myself?

No. Only the customer can. You can opt someone **out** at any time.

### What happens when someone texts STOP?

They are opted out at once, and Shoutfetti will not text them again. Twilio sends the confirmation by default.

### What if my Mac was off when someone texted STOP?

Before it sends anything, and every 10 minutes, Shoutfetti reads recent incoming texts from Twilio. If it cannot, it sends nothing.

### Can I reply to a customer from Shoutfetti?

Replies are forwarded to your own cell. Tap their number and text them from your phone. Replying to the forwarded text itself does not reach them.

### I sell for a direct-sales company. Is this allowed?

It might not be. Read [Compliance](../COMPLIANCE.md#1-open-risk-multi-level-marketing) and ask Twilio before you pay for registration. Never use these texts to recruit.

## Email

### Can I use my Gmail address?

Gmail works as a sending server, but it limits how much you can send. A free webmail From address does not work well through a sending service like SES or SendGrid. A domain of your own is better. See [Email](07-email.md).

### Does email have quiet hours?

No. It does have a daily limit.

## Social posts

### Does Shoutfetti post to my accounts directly?

No. It hands each post to SmartPost, which publishes it. You need a SmartPost account. See [Social posts and the calendar](08-social-and-calendar.md).

### Can I edit a post after scheduling it?

Yes. Open it and press **Edit post**. Fill in its settings again, because some come back empty.

### Why does a post say Unclear?

Shoutfetti cannot tell whether SmartPost got it. Look in SmartPost, then choose. It never sends it again by itself.

## Safety

### What if I lose my passkey?

Use a recovery code. See [Keeping it safe](10-keeping-it-safe.md#recovery-codes).

### What if I lose the backup key?

Your backups become useless. Keep a copy somewhere that is not this Mac. See [The backup key](10-keeping-it-safe.md#the-backup-key).

### Can I try it without risk?

Yes. Run `npm run demo` for made-up people, and use the pretend services: `npm run fake-twilio`, `npm run fake-email` and `npm run fake-smartpost`. The top bar says **SIMULATED** whenever you use one.

### Is it translated?

The app, customer pages, automatic messages and flyer designs come in nine languages: English, German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified Chinese. The translations were made by AI and no native speaker has checked them. What you type is never translated.

### Is there a hosted version?

Not yet. It is a [design on paper](16-hosted-mode.md).
