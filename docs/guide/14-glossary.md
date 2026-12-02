---
title: Glossary
description: Plain-language meanings for the words used in this guide.
---

# Glossary

Words in this guide, in alphabetical order.

## A2P 10DLC

The system US carriers use to approve businesses that text customers from an ordinary local phone number. "A2P" means app to person. "10DLC" means 10-digit long code, a normal-looking phone number. Registering with it is what [Register for texting](04-register-twilio.md) is about.

## Account SID

A long ID for your Twilio account. You paste it into Shoutfetti along with the [Auth Token](#auth-token).

## Auth Token

Twilio's secret password for your account. Shoutfetti stores it encrypted and never shows it again. Treat it like a password.

## Backup key

The file `backup.key` in your [data folder](#data-folder). It opens your encrypted backups. Without it, backups are useless. See [Keeping it safe](10-keeping-it-safe.md#the-backup-key).

## Brand

The part of Twilio's registration that says who you are. See [Register for texting](04-register-twilio.md).

## Campaign

The part of Twilio's registration that says what you will text, to whom, and how they agreed.

## Cloudflare

A company that offers free tools for websites. Shoutfetti uses its Workers and, optionally, its tunnels. See [Public pages on Cloudflare](03-public-pages-cloudflare.md).

## Consent

A person's clear yes to receiving your marketing. Shoutfetti keeps when, how, and the words they saw. See [Rules you must follow](11-rules.md).

## CSV

A spreadsheet saved as a plain table of text. The first row names the columns. Most spreadsheet programs can save one.

## Data folder

Where Shoutfetti keeps your database, keys and backups. It is `~/.shoutfetti` unless you chose another.

## Domain name

A web address you own, such as `yourbusiness.com`.

## EIN

An Employer Identification Number, the US tax ID for a business. If you file under your own Social Security number, you probably do not have one.

## Email authentication

Records on your domain name, called SPF, DKIM and DMARC, that prove your email really comes from you. Without them, email often lands in spam. Your email service tells you what to add. See [Email](07-email.md).

## Flyer

A picture you design in Shoutfetti and use in texts, emails, posts or print. See [Flyers and labels](09-flyers-and-labels.md).

## HELP

A word a customer can text to get help. Twilio replies by default.

## Hosted mode

A planned way to run all of Shoutfetti inside your own Cloudflare account. Design only. See [Planned: hosted mode](16-hosted-mode.md).

## JOIN

The word a customer texts to your number to ask to join your list. They then reply [YES](#yes).

## Mailbox

Two things. On a Cloudflare Worker, the mailbox is where sign-ups and replies wait for your computer to collect them. For email, it can be an inbox Shoutfetti reads for unsubscribes and bounces.

## Node.js

The program that runs Shoutfetti. The installer gets it for you.

## One-time code

A short code Twilio texts to the owner's mobile phone to prove the brand is real. Reply within 24 hours.

## Opt-in

When a customer says yes to your messages. Only the customer can do it.

## Opt-out

When a customer says stop. Shoutfetti never contacts them again on that channel unless they opt in again.

## Passkey

A way to sign in with Face ID, Touch ID or your computer's password, instead of a password you type. A passkey belongs to one device and one address. See [Keeping it safe](10-keeping-it-safe.md#passkeys).

## Practice mode

The default. Nothing is texted, emailed or posted. The top bar says so.

## Quiet hours

The hours when Shoutfetti does not send campaign texts, such as the middle of the night. See [Rules you must follow](11-rules.md#quiet-hours).

## QR code

A square picture that a phone camera turns into a link or a ready-typed text.

## Recovery code

A one-time code that lets you in if you lose your passkey. See [Keeping it safe](10-keeping-it-safe.md#recovery-codes).

## Setup code

A code that lets you register your first passkey. Setup fills it in for you.

## SMTP

The standard way email is handed to a sending service. Your email service gives you the server details.

## SmartPost

A service that publishes social posts to your accounts. Shoutfetti hands your posts to it. See [Social posts and the calendar](08-social-and-calendar.md).

## Sole Proprietor

Twilio's registration path for a business without a tax ID. See [Register for texting](04-register-twilio.md#step-6-choose-your-path).

## STOP

A word a customer can text to end your messages. Shoutfetti acts on it at once.

## Tag

A label you put on contacts, like `friends`, so you can send a message to just that group.

## Terminal

The app on a Mac where you type commands. Open it with Command and Space, then type Terminal.

## Tunnel

A Cloudflare Tunnel connects your computer to a web address you own, so the public can reach your sign-up page. The other choice is a [Worker](#worker).

## Twilio

The company that carries your text messages. See [Register for texting](04-register-twilio.md).

## Unclear send

A text, email or post that Shoutfetti cannot tell went out. It never retries one by itself. You check first, then choose.

## Webhook

A message one service sends to another when something happens, such as Twilio telling Shoutfetti that someone replied.

## Worker

A small program that runs on Cloudflare's free plan. Shoutfetti uses one to host your public pages. See [Public pages on Cloudflare](03-public-pages-cloudflare.md).

## YES

What a customer replies to confirm they want your texts. A plain Y works too.
