# Hosted mode (design)

Status: **design only, nothing built yet.** Hosted mode is a fourth way to run
Shoutfetti, for someone with no always-on computer at home. It is optional. The
Mac install, the tunnel and the Worker front desk keep working exactly as they do
today, and stay the default.

In hosted mode the whole app runs in the owner's own Cloudflare account: no
server of ours, no computer at home. It works from any device at any time.

## Stage 0: the Worker sends (the Mac does not have to stay on)

**Status: built, for texts and email** (2026-12-02). How to use it:
[Sending while your computer is off](CLOUDFLARE.md#sending-while-your-computer-is-off). The
design below is what was built, with these differences: the Twilio sign-in (and, for email, the
mail server's) is held sealed on the Worker (needed to send), email goes out over SMTP using
`cloudflare:sockets` on port 465 or 587, bounce and complaint reports and replies still need the
computer, a send with pictures is handed over within 24 days of its time, and on
Cloudflare's free plan it sends roughly 10 to 15 texts a minute.

Most of what an owner needs while her computer sleeps is **sending on schedule**.
Writing, reviewing and approving can wait until she opens the app. So the first
step needs no full port.

How it would work:

1. She opens Shoutfetti on the Mac (or any device that reaches it), writes a
   text or email, and approves it, as today. Consent, opt-outs, limits and the
   preview are all checked on the Mac at that moment.
2. The Mac hands the **approved batch** to the Worker: each recipient's number or
   address, the finished message, the send time, and the wave and quiet-hour
   rules. The Worker does not receive her address book, only what she approved.
3. A Cron Trigger on the Worker sends the batch at its pace and inside sending
   hours, through her own Twilio or email account. The Mac can be asleep or off.
4. **STOP and unsubscribe work in between.** The Worker already receives those
   replies; before each message it checks a stop list it keeps up to date, so a
   person who opts out after approval is never texted.
5. Delivery receipts queue on the Worker, and the Mac collects them the next time
   it connects. History and results update then.
6. A batch is deleted from the Worker when it finishes or is cancelled. The
   protection is not "cannot be read" (the Worker must read it to send) but
   "holds only what she approved, only for as long as it takes to send".

Scheduled social posts already go out without the Mac, because SmartPost holds
them. This step does the same for texts and email.

What the Mac is still needed for: writing and approving, the contact list, flyers,
history, backups. That is the "connects when she wants to use it" case. A later
stage (everything below) removes even that.

Honest limits: Cron runs once a minute at best; the sending rules (hours, limits,
waves) must exist in one shared module used by both the Mac and the Worker so
they cannot drift; a batch approved on the Mac cannot be edited, only cancelled
and sent again; if she cancels while the Mac is off, the cancel waits until it
connects, unless she cancels from the Worker's own small status page.

## The privacy promise

Customer data is encrypted before it is stored, and only decrypted while the
owner is signed in with her passkey (or while she has approved a send).

- Data key: a random 256-bit key, wrapped by a secret the owner's passkey
  produces on her own device (the WebAuthn PRF extension). Cloudflare never holds
  a key that opens the data. Where a device has no PRF support, a passphrase
  does the same job.
- Recovery: setup prints a recovery code. Losing both the passkey and the code
  means the data cannot be opened. Say so plainly in setup.
- Everything sensitive is encrypted as a field or object before it reaches D1 or
  R2: names, numbers, emails, message text, pictures, flyers, settings secrets.
- **Inbound while locked.** Sign-ups, replies and webhooks are encrypted to the
  owner's public key on arrival (a sealed box), so the Worker can store them but
  cannot read them again. STOP, UNSUBSCRIBE and the like are honored at once
  through a keyed hash of the phone number or address (a blind index), so an
  opt-out never waits for a sign-in.
- **Sending: the unlock window.** The owner signs in and approves a send. The
  browser hands the Worker a short-lived key that covers that run only and
  expires when it ends. Scheduled sends are created while signed in, with the
  key sealed to the schedule. Outside a window the Worker cannot read the list.
- What this does not protect: a compromised Worker deployment could read data
  during an unlock window. It also does not hide that the account exists, or
  message counts and times.

## Rolling passkeys

Adding, removing and recovery codes already work on the Mac install. Hosted mode
keeps all of that and adds what encryption needs: every passkey owns its own
**key slot**, a copy of the data key wrapped by that passkey's secret (the way
disk encryption handles several unlock methods). The recovery code and any
passphrase are slots too.

- **Add a passkey** (new phone, new iPad): while signed in, register it. The
  browser holds the data key, wraps a copy for the new passkey and stores that
  slot. Nothing else is re-encrypted.
- **Replace a passkey** (a guided "roll"): add the new one, ask her to sign in
  with it once to prove it opens the data, then offer to remove the old one.
  The old one is never removed first, and the last slot can never be removed.
- **Remove a passkey** (device sold or lost, nothing suspected): delete its
  slot. That device can no longer sign in or unwrap anything.
- **Recovery code sign-in** forces her to add a new passkey straight away and
  issues a fresh recovery code, so a code is not left as the only way in.
- **Rotate the keys** (a passkey or code may have been stolen): removing a slot
  does not help against someone who already unwrapped the data key, so this
  option makes a new data key and a new inbound keypair, re-encrypts everything
  in the background with a visible progress bar, then drops every old slot. The
  old inbound private key stays wrapped under the new data key until the last
  sealed item is re-sealed, so nothing that arrived mid-rotation is lost. It can
  be resumed if it stops partway.
- A passkey whose device cannot do PRF can still sign in to the app but cannot
  hold a slot; setup offers a passphrase slot for it instead.
- Every add, replace, remove and rotation is written to the activity log, and
  other sessions are signed out.

## Every feature, and how it runs

| Feature | Today (Mac) | Hosted |
| --- | --- | --- |
| Database | `node:sqlite`, synchronous | D1 behind an async data layer |
| Files (pictures, flyers, keys, backups) | data folder | R2, encrypted objects |
| Contacts, groups, CSV import | Node + csv-parse | same code (pure JS) |
| Texting (Twilio) | HTTP | same code; Cron Trigger sender |
| Texting webhooks, sign-up pages | Worker front desk | same Worker, now also the app |
| Email sending | nodemailer (SMTP) | SES / SendGrid over HTTP, or SMTP through `cloudflare:sockets` |
| Email reading (bounces, replies) | imapflow (IMAP) | SES / SendGrid inbound webhooks; IMAP through `cloudflare:sockets` as a later option |
| Social posting | HTTP + local media | same code; media from R2 |
| Flyers, labels, signs, previews | sharp (native) | resvg-wasm for SVG to PNG, a WASM codec for resize and JPEG; Cloudflare Images as a fallback |
| Fonts | files on disk | bundled with the Worker, or R2 |
| PDF | local | pure JS; check bundle size |
| Passkey sign-in | SimpleWebAuthn | same library |
| Backups | encrypted file in the data folder | D1 export, encrypted, written to R2 |
| Single-instance lock | exclusive SQLite file | not needed (Durable Object or D1 row) |
| Hourly housekeeping | `setInterval` | Cron Trigger |

## Honest limits

- **Plan.** Image work and big imports need more than the free plan's 10 ms CPU
  per request. Hosted mode will likely need Workers Paid (about $5 a month), and
  long jobs need Queues or Durable Objects. Setup must say so up front.
- **Cron granularity.** A Cron Trigger fires once a minute at best, not every
  few seconds. Sending is paced per minute.
- **Transactions.** D1 has batches, not interactive transactions. The 62 places
  that use transactions or savepoints (bulk import is the heavy one) must be
  redesigned as batches or as an idempotent step list.
- **Restore.** Restoring from a backup becomes "decrypt, then replace the D1
  tables", not "swap the file".

## Build order

0. **Worker sender** (above): a shared sending-rules module, an outbox in D1, a
   Cron Trigger sender, a stop list, receipts back to the Mac, and a cancel
   control. Ships first and stands alone.
1. **Async data layer.** One interface over SQLite and D1. Convert the 338 call
   sites (39 files) area by area, keeping the unit and e2e suites green at every
   step. The Mac keeps SQLite; nothing changes for it.
2. **Hosted storage and jobs.** D1 and R2 backends, a Cron Trigger for the
   sender and housekeeping, bundled fonts.
3. **Images and PDFs.** Replace sharp behind one interface (the Mac keeps
   sharp); WASM in hosted mode. Compare output with the Mac's on the existing
   flyer fixtures.
4. **Email.** HTTP sending, webhook-based inbound; IMAP over sockets later.
5. **Encryption.** Passkey-wrapped data key in key slots, field and object
   encryption, sealed inbound, blind-index opt-outs, unlock windows, recovery
   code, and passkey add, replace, remove and key rotation.
6. **Installer.** A hosted choice in `npm run setup` and `install.sh` that
   deploys the whole app to her Cloudflare account, plus a migration from the
   Mac install (the same shape as the Worker migration).
7. **Tests.** Run the existing suites against both backends, add a hosted e2e on
   local workerd, and a test that the database holds no readable customer data.

Each step ships on its own and leaves the Mac working.
