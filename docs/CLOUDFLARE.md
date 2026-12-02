# Public pages on Cloudflare Workers

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers the Cloudflare Worker in plain words, one short step at a time: [this part](guide/03-public-pages-cloudflare.md). This page is the full reference.

> **Never run against a real Cloudflare account.** The Worker is tested against Cloudflare's own
> local runtime (`wrangler dev`, with local copies of its database and storage), and everything
> else against a Node stand-in. The setup steps follow Cloudflare's documentation. Expect to fix
> something on the first real deploy, and tell us what.

The easiest way to run Shoutfetti for real: **nothing to host, no tunnel, no router settings, and
customers' pages stay up when your computer is off.** Shoutfetti itself still runs on your
computer; only the part the public touches lives on Cloudflare's free plan.

## What lives where

| On Cloudflare (the Worker) | On your computer (everything else) |
|---|---|
| Sign-up form, terms, privacy, in nine languages | The app: contacts, flyers, messages, sending |
| Pictures Twilio fetches for picture texts (3 days) | Your database, backups and keys |
| A mailbox that catches sign-ups, incoming texts, delivery reports and email unsubscribes | Every check that matters: Twilio's signature, consent, limits |

Your computer **only ever dials out** to the Worker. Nothing connects in, so no port is open and
no tunnel is needed. Every few seconds it:

1. collects what visitors left in the mailbox, and applies each item exactly as if it had just
   arrived at the app, then clears it from the mailbox;
2. once a minute, hands the Worker the public pages again if anything changed (your business
   name, wording, languages or opened sign-ups);
3. before a text with a picture goes out, hands over the picture.

You open Shoutfetti itself at `http://localhost:8787` (or whichever port you chose). Only you can
reach it. Sign-in passkeys belong to that address.

## Setting it up

```sh
npm run setup
```

Choose **2, Cloudflare Workers**. It asks for a free Cloudflare account (opens your browser to
sign in the first time), a name for the Worker, and whether to use a free `.workers.dev` address
or your own domain. Then it creates a small database and storage, sends the Worker to Cloudflare,
gives it a secret key, and saves the key in your data folder (`edge.key`).

- **A `.workers.dev` address is the easy choice.** For Twilio's carrier review, an address on a
  domain you own looks more established, and costs nothing extra on Cloudflare if the domain is
  already there. You can switch later by running setup again, but any link already texted or
  emailed to a customer, and your Twilio registration, will point at the old address.
- **Run `npm run setup` again after updating Shoutfetti** to update the Worker. The app checks
  that the two agree and says so if they do not.
- Nothing is texted, emailed or posted during setup.

Setup writes `~/.shoutfetti/edge/wrangler.jsonc` (names and IDs, no secrets). To do the steps by
hand, `npx wrangler@4 deploy --config ~/.shoutfetti/edge/wrangler.jsonc` sends the Worker, and
`SHOUTFETTI_EDGE_URL` plus the key file point the app at it ([settings](INSTALL.md#settings)).

## Moving an install you already have

```sh
npm run edge
```

For an install that already runs, with or without a tunnel. It asks only the Worker questions
(Cloudflare sign-in the first time, a name, and the address), deploys, and offers to restart the
background service. **Your data, contacts, sign-in address and passkeys are not touched**: you
keep opening Shoutfetti where you did. Only what customers and Twilio use changes. For another
data folder: `SHOUTFETTI_DATA="$HOME/.shoutfetti-two" npm run edge`.

Afterwards, two things only you can do:

1. In Shoutfetti, **Inbox > Texting setup > Incoming texts**: press **Connect incoming texts**
   again, so Twilio delivers to the Worker. Until you do, Twilio keeps sending to the old address.
2. If you registered with Twilio already, check that the registration lists the new addresses.
   Texts and emails already sent contain the old links; those keep working only while the old
   address (a tunnel) stays up.

To move back, delete `edge` from `config.json` in the data folder and restart.

## Safety

- **The key.** `edge.key` in your data folder, and the Worker's `EDGE_KEY` secret. It only lets
  your computer read the mailbox and publish pages. Without it the Worker refuses everything under
  `/_edge/` and answers "not set up".
- **Sending waits for the mailbox.** Nothing is texted or emailed unless the mailbox was read in
  the last minute and was empty. So a customer who replied STOP, or unsubscribed, while your
  computer was off is applied **before** anything else is sent. If the Worker cannot be reached,
  sending pauses (social posting is not affected) and the log says why.
- **By default the Worker holds no secrets of yours.** Not your Twilio token, not email passwords.
  Twilio's signature is checked on your computer, so a forged request is queued and then dropped
  there. The exception is [sending while your computer is off](#sending-while-your-computer-is-off),
  which you switch on yourself.
- **Limits at the Worker.** Forms are limited to 6 an hour per visitor and 64 KB; the hidden
  trap field catches robots; the mailbox holds at most 2,000 items and refuses more, which
  protects your free plan. Your computer applies its stricter per-number limits as before.
- **Pictures** are kept for three days under unguessable names, only fetchable by someone with
  the link.

## What Cloudflare can see

Cloudflare runs the Worker and its storage, so **sign-ups and incoming texts pass through it**: a
phone number, email address, name, birthday and the words of a text sit in its database until your
computer collects them (usually seconds; at most 14 days if your computer is off). Page visits
appear in Cloudflare's normal request logs. Anything the business text or email sends goes out
through Twilio or your mail provider as before, not through Cloudflare.

Your terms and privacy pages say your texting provider, carriers and email provider receive
numbers; if you use a Worker, consider whether to also name Cloudflare as a service provider
(not legal advice). Editing those pages' wording is not yet possible in the app.

## Limits of the free plan

At the time of writing, Cloudflare's free plan allows 100,000 requests a day for Workers, and its
database allows far more reads and writes a day than a small business needs. Your computer asking
for the mailbox every 5 seconds is about 17,000 requests a day. Check
[Cloudflare's current limits](https://developers.cloudflare.com/workers/platform/limits/) and
[pricing](https://developers.cloudflare.com/workers/platform/pricing/).

## Not covered

- **Email provider callbacks** (SES, SendGrid) are collected and replayed like Twilio's, but
  not tried with either service.
- **Several computers** cannot share one Worker: whichever collects an item takes it.
- If your computer is off for days, sign-up confirmations ("reply YES") are not sent until it is
  back, and the confirmation window is 7 days.

## Sending while your computer is off

Optional, for texts and for email. Without it, nothing is sent unless your computer is awake,
because the computer does the sending. With it, **writing and approving still happen on your
computer**, but once you approve a send the Worker sends it on schedule, so the computer can sleep
or be switched off. Texts and email are switched on separately.

**Turn it on:** run `npm run setup` once to update the Worker (it adds a once-a-minute timer), then
open **Inbox**, then **Texting setup** (for texts) or **Email setup** (for email), find **Send while
this computer is off**, tick the box and save. The page says *Ready* when the Worker has what it
needs.

**What happens to a send**

1. You write it and press **Check and send**, as usual. Consent, opt-outs, the daily limit and the
   wording are all checked on your computer.
2. The computer hands the Worker **only that batch**: each person's number or address and finished
   message, plus the time and the waves (and, for texts, your sending hours). The Worker never
   receives your address book.
3. Once a minute the Worker sends part of the batch through your own Twilio account, inside your
   sending hours, with the same pauses between texts, the same daily limit and the same waves.
4. **STOP works at once.** A STOP Twilio reports (its signature is checked at the Worker) puts that
   number on a stop list, and every waiting message is checked against it right before sending.
   Opting someone out on your computer takes them off a waiting batch too.
5. Pause, resume and cancel on your computer are passed to the Worker.
6. History shows **From Cloudflare**. Results (sent, skipped, failed, delivered) are applied to
   History the next time your computer is on. A number and message are wiped from the Worker as
   soon as that text is sent, skipped or cancelled.

**What the Worker holds, and for how long**

- Your Twilio sign-in (account SID, auth token, sender), in its database, **sealed**: encrypted with
  a key made from the Worker's secret key, so a copy of the database alone shows nothing.
- Each waiting message and number or address, sealed the same way, until it is sent, skipped or
  cancelled. For email, also your mail server's sign-in.
- The stop list, as keyed hashes (no readable numbers).
- It can read all of that while sending, so this is not the same as the encrypted hosted mode
  described in [Hosted mode](HOSTED.md). Anyone who controls your Cloudflare account or can change
  the Worker's code could read what is waiting. Switch the option off and the sign-in is removed.

**Email, specifically**

- The Worker sends through the **same mail server you entered for the computer**, so there is
  nothing new to sign up for. It opens its own connection to that server and signs in the way the
  computer does. Cloudflare allows connections to **ports 465 (TLS) and 587 (STARTTLS)**, not to
  port 25, and Shoutfetti will not hand over a sign-in for an unencrypted connection to a real
  server. If your server uses port 25, the page says to switch.
- Each email is built from what the computer handed over, so it is the same message the computer
  would send: the same words, your postal address, a personal unsubscribe link, the one-click
  unsubscribe headers and, if there is one, the flyer inside the message. A picture used by several
  people is kept once, by its fingerprint.
- **The unsubscribe link in a waiting email works at once**: following it takes that person off the
  batch. What the Worker cannot do alone is hear about **bounces and spam reports** from your
  provider, an unsubscribe sent **by replying**, or a click on the link in an **older** email. Those
  reach your computer, which applies them the next time it is on and before it hands over anything
  new, so the gap is the time the computer is off.
- A message the mail server **took but never confirmed** is never sent again for you, and the batch
  pauses. A server that is busy is tried again later, a little slower each time, and the batch
  pauses after a few tries.

**Limits to know**

- On Cloudflare's **free plan** a run may make about fifty database calls and requests, so the
  Worker sends roughly 10 to 15 texts or emails a minute. A 250-person send takes under half an hour. The
  **Workers Paid** plan (about $5 a month) allows far more; set `SENDER_BUDGET` to raise the number
  the Worker uses per run. Pace is also limited by your **Seconds between texts**.
- A picture text keeps its pictures on the Worker for up to 28 days, so a send with pictures is
  handed over within 24 days of its time. Text-only sends can be planned a year ahead.
- A message that gets **no clear answer** from Twilio is never repeated, and the batch pauses. You
  decide in History whether it went out. It cannot be retried from there; check Twilio first.
- If you cancel while your computer is off, the cancel waits until it is back, unless it is quick
  enough to be applied first. Pause from Twilio's side if you must stop a send immediately.
- Sending hours are checked at the Worker with the same rule your computer uses.
- Switching the option off removes the sign-in, pauses sends still waiting on the Worker, and sends
  any send not yet handed over from your computer instead.
