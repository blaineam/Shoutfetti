---
title: Start here
description: What Shoutfetti is, what you need, how long it takes, and which setup to pick.
---

# Start here

Shoutfetti is a marketing desk that runs on your own computer. You use it to plan social posts, make flyers, keep a list of your customers, and send them texts and emails. It is made for one person running a small business.

This guide takes you from nothing to your first text. Every page uses short steps. If a word is new, it links to the [glossary](14-glossary.md).

![The Home page: shortcuts, counts, upcoming posts and birthdays](../images/home-light.png)

> **Heads up.** Shoutfetti is version 1.0.0. Its texting, email and posting to Facebook, Instagram, X, YouTube and SmartPost have been tried with real accounts. TikTok, Bluesky, LinkedIn, Pinterest and Threads are beta: not yet tried on a real account. Each page tells you what to watch for, and your first real send should go to your own phone.

## What you can do with it

- **Make flyers and labels.** More than fifty designs, in every size you need.
- **Plan social posts** on a calendar, with pictures and video.
- **Keep your contacts** and a record of who said yes to what.
- **Send texts and emails** that fit each person, such as "Hi Debbie!" instead of "Hi Deborah!".
- **Stay out of trouble.** Shoutfetti handles STOP, quiet hours and proof of consent for you.

Nothing is texted, emailed or posted until you switch it on. Until then you are in [practice mode](14-glossary.md#practice-mode), and you can click around freely.

## What you need

| Thing | Why | Cost |
|---|---|---|
| A Mac that can stay on and plugged in (Linux also works, see [Install](02-install.md#other-computers)) | Shoutfetti runs there. It can sleep once you let a Cloudflare Worker send your approved texts and email | Free |
| A free Cloudflare account | Hosts your public sign-up page, so customers can reach it even when your computer is off | Free plan |
| A Twilio account and one phone number | Carries your texts | Twilio charges. See [Register for texting](04-register-twilio.md#what-it-costs) |
| An email service, for email | Sends your email | Depends on the service |
| A SmartPost account, for social posts | Publishes your posts | Depends on your plan |

You do not need all of these on day one. Pick what you want to use. You can skip the rest.

## How long it takes

These are rough guesses. We have not timed them with real accounts.

| Step | Roughly |
|---|---|
| [Install](02-install.md) and [public pages](03-public-pages-cloudflare.md) | Under an hour |
| [Twilio registration](04-register-twilio.md) form | An evening |
| Twilio's review | About five business days. Twilio's own estimate |
| [Contacts](05-contacts-and-consent.md), [first text](06-first-text.md) | An afternoon |

The slow part is Twilio's review. You can do everything else while you wait.

## Which setup should I pick?

When you run setup, it asks one question with three answers. Here is how to choose.

| If you want to... | Pick | Notes |
|---|---|---|
| Look around and try it | **1. This computer only** | Only you can open it. Nothing public. No real texting |
| Use it for real | **2. Cloudflare Workers** | **The easy choice, and the one we recommend.** Nothing for you to host |
| Use it for real, with your own web address like `desk.yourbusiness.com` | **3. Your own address (tunnel)** | Needs a domain name that already uses Cloudflare |

If you are not sure, pick 1 now. You can move to 2 later with one command. See [Moving to a Cloudflare Worker](15-move-to-worker.md).

## The path, in order

1. [Install](02-install.md). One line in Terminal.
2. [Public pages on Cloudflare](03-public-pages-cloudflare.md). Setup does most of it for you.
3. [Register for texting with Twilio](04-register-twilio.md). Start early, because of the wait.
4. [Add contacts and get consent](05-contacts-and-consent.md).
5. [Send your first text](06-first-text.md).
6. Then, whenever you like: [email](07-email.md), [social posts](08-social-and-calendar.md), [flyers and labels](09-flyers-and-labels.md).

Read [Keeping it safe](10-keeping-it-safe.md) and [Rules you must follow](11-rules.md) before you send to real people. They are short.

## What if I get stuck?

Try [Troubleshooting](12-troubleshooting.md), then the [FAQ](13-faq.md). If something on a screen does not match this guide, trust the screen. The services this guide describes change their screens now and then.

## A word about hosted mode

A future option would run the whole app inside your own Cloudflare account, so you would not need a computer at home. It is a design on paper only. Nothing is built. See [Planned: hosted mode](16-hosted-mode.md).
