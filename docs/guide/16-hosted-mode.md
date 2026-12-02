---
title: "Planned: hosted mode"
description: A future way to run all of Shoutfetti in your own Cloudflare account. Status is design only. Nothing is built.
---

# Planned: hosted mode

> **Status: design only. Nothing is built yet.** You cannot use hosted mode today. This page describes an idea we are thinking about, so you can see where Shoutfetti might go. Everything else in this guide is how Shoutfetti works **now**.

## What it would be

Today, Shoutfetti runs on a computer at home, and a Cloudflare Worker holds your public pages. Hosted mode would be a fourth way to run it, for someone with no computer that can stay on. The whole app would run in **your own** Cloudflare account. There would be no server of ours and no computer at home. It would work from any device at any time.

It would be optional. The Mac install, the tunnel and the Worker would keep working exactly as they do now, and stay the default.

## The privacy idea

Customer data would be encrypted before it is stored. It would be opened only while you are signed in with your passkey, or while you have approved a send. Cloudflare would never hold a key that opens it.

What this would mean for you:

- **If you lose your passkey and your recovery code, your data could not be opened.** Setup would say so plainly.
- Sign-ups and replies that arrive while you are signed out would be sealed, so Cloudflare could store them but not read them.
- STOP would still be honored at once, even while locked.
- Sending would happen in a short "unlock window" that you approve.
- It would not hide that your account exists, or how many messages you send and when.

## More than one passkey

Today you can already [add, replace and remove passkeys](10-keeping-it-safe.md#passkeys), and use recovery codes. Hosted mode would keep all of that. It would also give each passkey its own copy of the key to your data, so adding a phone or replacing an iPad would be as simple as it is now.

## Honest limits

- **It would probably cost money.** Image work and big imports need more than Cloudflare's free plan allows, so you would likely need Workers Paid, about $5 a month. Setup would say so up front.
- **Sending would be paced per minute**, not every few seconds.
- **It would be a lot of work to build.** The design lists seven steps, each shipping on its own, and the Mac version keeps working throughout.

## Where this stands

The full design, including every feature and the build order, is in [Hosted mode (design)](../HOSTED.md). It is also on the [roadmap](../ROADMAP.md#hosted-mode-optional) as not started.

If you want to use Shoutfetti without a computer that stays on, there is a first step today: a [Cloudflare Worker](03-public-pages-cloudflare.md) can hold your public pages **and send your approved texts** while the computer sleeps ([how](03-public-pages-cloudflare.md#send-while-this-computer-is-off)). You still write and approve on the computer, and email still sends from it. Running the whole of Shoutfetti in the cloud is the part that is not built.
