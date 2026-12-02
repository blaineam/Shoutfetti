# Hosted mode (design)

Status: **design only, nothing built yet.** Hosted mode is a fourth way to run
Shoutfetti, for someone with no always-on computer at home. It is optional. The
Mac install, the tunnel and the Worker front desk keep working exactly as they do
today, and stay the default.

In hosted mode the whole app runs in the owner's own Cloudflare account: no
server of ours, no computer at home. It works from any device at any time.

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

1. **Async data layer.** One interface over SQLite and D1. Convert the 338 call
   sites (39 files) area by area, keeping the unit and e2e suites green at every
   step. The Mac keeps SQLite; nothing changes for it.
2. **Hosted storage and jobs.** D1 and R2 backends, a Cron Trigger for the
   sender and housekeeping, bundled fonts.
3. **Images and PDFs.** Replace sharp behind one interface (the Mac keeps
   sharp); WASM in hosted mode. Compare output with the Mac's on the existing
   flyer fixtures.
4. **Email.** HTTP sending, webhook-based inbound; IMAP over sockets later.
5. **Encryption.** Passkey-wrapped data key, field and object encryption, sealed
   inbound, blind-index opt-outs, unlock windows, recovery code.
6. **Installer.** A hosted choice in `npm run setup` and `install.sh` that
   deploys the whole app to her Cloudflare account, plus a migration from the
   Mac install (the same shape as the Worker migration).
7. **Tests.** Run the existing suites against both backends, add a hosted e2e on
   local workerd, and a test that the database holds no readable customer data.

Each step ships on its own and leaves the Mac working.
