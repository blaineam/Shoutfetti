# Design

How Shoutfetti is built and why. For using it, see the [user guide](USER-GUIDE.md).

## Goals

1. A non-technical owner can make a flyer, write a personal message and send it safely.
2. Nobody receives a placeholder, an accidental duplicate, or a campaign after opting out.
3. Runs on a Mac or Linux, with the data staying on that machine.
4. General purpose, with no brand names or artwork.

## Shape

One Node process serves the API, the web app and the public pages, and runs the sender. SQLite
holds everything, including flyer photos and fonts, so one encrypted file backs it all up. The
exception is the [social picture and video library](#video), which is files on disk.

| Part | Choice | Why |
|---|---|---|
| Server | TypeScript on Node 24, run without a build step; Hono | one language; little to maintain |
| Data | Node's built-in SQLite | no database server |
| UI | React web app with an app manifest | one interface for computers and phone browsers; no app store |
| Flyers | JSON, measured with fontkit, drawn as SVG shapes, rendered by sharp | preview and final picture share one renderer; it knows exactly what does not fit |
| Sign-in | passkeys (SimpleWebAuthn) | no passwords |
| Texting | Twilio's REST API, no SDK | few calls, easy to simulate |
| Social | SmartPost's REST API, no SDK | no need to get API access from each network |

There is no offline mode: the app needs to reach the server.

## Where it runs

**Local first** (decided 2026-11-30), for a computer such as a Mac that can stay on. The public
pages come from either a Cloudflare Tunnel on the owner's domain or, preferably, a small
[Cloudflare Worker](CLOUDFLARE.md) (built 2026-12-01):

- The Worker (`edge/worker.ts`, no dependencies) serves pages the app publishes, holds pictures
  for Twilio, and keeps a mailbox (D1) of everything that must not be lost while the computer is
  off: sign-ups, Twilio webhooks and email unsubscribes, stored byte for byte.
- The computer dials out, collects the mailbox and replays each item into the app's own routes,
  so signature checks, consent and limits run in one place. Sending is held until the mailbox has
  been read, so an opt-out is never missed.
- Admin stays on `localhost`; the app's `publicOrigin` (links, webhooks, pictures) is the Worker.

**Everything on Workers** is still not built; it needs more than configuration: the database code
(D1 is asynchronous), flyer rendering, scheduling, backups and admin commands would need Worker
versions.

## Data model

`contacts`, with an append-only `consent_events` history and a `suppressions` stop list that
outlives deleted contacts. `campaigns` (a message, audience and optional flyer) have `runs`.
Practice runs write `messages`; real runs write `outbox` rows. Replies, confirmations, forwards
and tests share the outbox. `inbox`, `signups`, `public_media`, `flyers`, `media`, sign-in tables
and `plans` complete it. Every business table that can be separated carries a workspace ID,
though there is one workspace today and the texting tables do not yet have it.

## Messages are structured, not templated

A message is a list of parts: text, a contact field with a fallback, or a sentence that depends
on a field. There is no placeholder syntax to mistype or leak. Empty results are tidied only where
the gap is. Private notes are not a mergeable field. A final check rejects braces and common
placeholder styles, including ones hidden in contact data, at preview and again at send.

## Preview, then apply

Bulk changes and sends are two steps. A preview saves a **plan** with a digest of what it showed.
Applying recomputes it inside one transaction and refuses if anything differs. Plans work once,
last 30 minutes, and belong to the token or web session type that made them.

## Consent

Text consent is `unknown`, `pending`, `opted in`, `opted out` or `undeliverable`. The only path to
`opted in` is the customer's YES, after the web form or JOIN, within 7 days and after any STOP.
The stored proof is the wording shown, and the message ID, number and time of the YES. A YES
proves control of the phone; the web form alone proves nothing, so it changes no existing details
until then, and only fills blanks. Changing a number resets consent.

Email consent becomes `opted in` through the confirmation link, or when the owner records it
with proof.

## Sending

`texting/sender.ts` sends one message per tick, replies first, then the oldest due campaign.
See [how sending stays safe](TEXTING.md#how-sending-stays-safe). The key points:

- A row becomes `sending` before Twilio is called. A crash leaves evidence, never a blank slate.
- Outcomes are sorted into **rejected** (not sent), **busy** (not sent; wait), **sign-in problem**
  (not sent; pause) and **unknown** (hold). Only the first three are certain.
- Missed incoming messages are read and applied before sending resumes, deduplicated by message ID,
  oldest first. A YES cannot override a later STOP even if it arrives afterwards.
- A partial unique index allows one live copy per campaign and contact.

## Flyers

A 1080 × 1350 page: a background and a stack of word boxes, photos and color boxes. Words reuse
message parts. Text shrinks to no less than about 60% of its chosen size. Overflow, a character
no font can draw, a placeholder or a missing photo blocks that person's copy. Letters are drawn
as outlines. Accented letters fall back to a second font file. Decorations are generated by code.
Picture messages are re-compressed until at most 600 KB, well under the 5 MB in Twilio's
documentation; carrier delivery is untested. A send stores its own copy of the flyer.

## Light and dark

Colors are variables with light and dark values. The app follows the device unless **Settings >
Appearance** says otherwise (remembered per device). Public pages follow the visitor's device.
Flyers keep their own colors. The browser test checks text contrast on every screen in both.

## Email

Built in phase 4. One transport, SMTP, covers Amazon SES, SendGrid and other providers.

- **Opt-in only.** The sign-up form sends a confirmation link; pressing its button opts the person
  in. The owner may also record an opt-in with proof.
- **Unsubscribe links** carry the address encrypted with a key stored in the database, so backups
  include it and old links survive restores, moves and deleted contacts. Opening one changes
  nothing; the button, or an RFC 8058 one-click POST, does.
- A `mailto:` unsubscribe option is added only when a mailbox that receives it is being read.
- **Reports:** signed Amazon SNS messages, signed SendGrid events, and returned mail or spam
  reports read over IMAP. Mailed reports count only when they quote the tracking header of a
  message really sent to that address. SES replaces Message-ID, so a separate header is used.
- The mailbox is opened read-only. When one is configured it must have been read within 10
  minutes before anything is sent.
- SMTP answers are sorted into rejected, busy, sign-in problem and **unknown**. A failure counts as
  "not sent" only when it can only happen before the message is handed over.
- The email sender and text sender keep separate queues and never act on each other's sends.

See [going live with email](EMAIL.md).

## Languages

English, German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified
Chinese.

- The **English sentence is the key**. Changed wording can never keep an old translation, and
  anything missing shows in English. Files are in `i18n/`, laid out for Levi.
- Three groups: `ui` (the app), `public` (what customers read) and `flyers` (design wording).
- The server keeps writing English for errors, reasons and notes, including saved ones; the app
  recognizes and translates them when shown.
- The **app** follows each device unless chosen. **Customers** get automatic messages in their own
  language (set from the sign-up page they used, or on the contact), else the business default.
  Public pages follow the visitor's choice or browser.
- Messages the owner writes are never machine translated. Dates and full names inside them follow
  the recipient's language.
- STOP, HELP, JOIN, START and YES stay as command words everywhere. Common equivalents such as
  "oui" or 配信停止 are also understood, and requests to stop in these languages put a contact on hold.
- Flyers draw Japanese, Korean and Chinese with Noto Sans, and break lines between characters.
- The command line and these documents are in English.

## Social

Posting goes through SmartPost's [public API](https://api.smartpostapp.com/docs/index.html)
([spec](https://api.smartpostapp.com/openapi/public-v1.json), read 2026-11-30, never called). This
avoids applying to each network for its own API access, and one client could serve other apps.
For using it, see [Social posting](SOCIAL.md).

- **Only `social/publisher.ts` creates posts.** A post is `queued`, then `uploading`, then
  `sending`, marked before the create call. A stop while uploading starts over, since no post
  exists yet. A stop while sending leaves it **unknown**.
- The spec documents no idempotency key. After an unclear create, the scheduled list is searched
  for the same words, time and accounts. Otherwise a person decides.
- Posts are handed over soon after approval, so SmartPost publishes even if this computer sleeps.
  A post still waiting less than a minute before its time is held.
- Switching off, disconnecting or changing the token holds everything not yet handed over. A
  restore cancels it.
- A database index allows one waiting or scheduled copy of the same words, minute, files and
  accounts, which makes CSV reruns safe.
- The rules in `social/rules.ts` come from the spec, including limits it says it does not check.
  Account type values are not listed, so networks are recognized loosely and unknown ones get a
  warning. YouTube and TikTok numbers are passed through unexplained.
- Statuses are polled, since the spec shows no webhooks. `429` waits as long as `Retry-After` says.

### Video

- Files are streamed to disk, judged by their contents, and **kept out of the database**: they
  would be copied into every backup.
- `social/probe.ts` reads length and picture size from MP4, MOV and WebM headers, without an
  external tool and without loading the video into memory.
- The upload is streamed to the address SmartPost returns, with its headers and **without** the
  token. A failed precondition means an earlier try stored it.
- In the app, video is served with byte ranges so it can play and seek.

## Still to design

Birthday and reorder automations, separate workspaces for other businesses (consent must never
cross them), and support tickets.
