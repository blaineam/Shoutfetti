# Roadmap

## Before real texting (owner)

- [ ] Send Twilio the question in [Compliance](COMPLIANCE.md) and get a written answer
- [x] [Where it runs](DESIGN.md#where-it-runs): a Mac that can stay on, with a tunnel
- [ ] Choose how the public pages are served: a [Cloudflare Worker](CLOUDFLARE.md) (easiest) or a domain with a tunnel
- [ ] [Prepare the Mac](INSTALL.md#1-prepare-the-mac) and install
- [ ] If you sell for a company, [check its rules](COMPLIANCE.md#4-your-companys-own-rules)
- [ ] Read and adjust expectations of the terms and privacy pages (consider legal advice)
- [ ] A2P 10DLC registration ([answers](TWILIO-FORM.md))
- [ ] Run the [first live test](TEXTING.md#5-first-live-test)
- [ ] Plan how existing contacts will be invited to sign up

## Before real email (owner)

- [ ] A sending domain with SPF, DKIM and DMARC
- [ ] A provider account allowed to send this mail (for SES, production access)
- [ ] A postal address to show (a PO box is fine)
- [ ] The [first live email test](EMAIL.md#first-live-test)
- [ ] Have someone who speaks each customer language read the wording, consent first

## Before real social posting (owner)

- [ ] A SmartPost account with your social accounts connected, and a read and write token entered
  in the app
- [ ] Ask SmartPost what its YouTube and TikTok numbers mean, and its account type names
- [ ] The [first live test](SOCIAL.md#first-live-test), including one video (a video was scheduled and cancelled on 2026-12-01; the rest is still open)

## Publishing the code

- [x] License: AGPL-3.0-or-later
- [x] Put the project under Git
- [x] A private way to [report security problems](../SECURITY.md#reporting-a-problem)
- [ ] Check the name's trademarks

## Documentation

- [x] A step-by-step guide for non-technical owners, in [docs/guide](guide/01-start-here.md), built into a
  static site with `npm run docs` (search, light and dark, link checker). The build runs in CI and
  keeps the site as a downloadable artifact
- [ ] Choose where the site is hosted, then add a deploy step. Not decided; nothing is published
- [ ] The guide's Twilio, Cloudflare, email and SmartPost screens were written from their documentation,
  not from a real account. Walk through each with a real account and fix what differs

## Hosted mode (optional)

- [x] [Let the Worker send approved texts and email](CLOUDFLARE.md#sending-while-your-computer-is-off)
  so the computer can sleep. Built and tested on Cloudflare's local runtime, never on a real account
  (email: never against a real TLS mail server)
- [ ] Let the Worker act on bounce and spam reports and unsubscribe-by-reply itself
- [ ] [Run everything on Cloudflare](HOSTED.md), encrypted so only the owner's passkey opens it, for
  people with no always-on computer. Design written; nothing built yet

## Phases

1. **Desk** — built. Passkeys, contacts, consent, imports, messages, practice sends, backups,
   command line.
2. **Flyer studio** — built.
3. **Texting** — built against a simulator, and tried by the owner with real accounts.
4. **Email** — built against a pretend mail server. **Not tried with a real provider or mailbox.**
   Nine languages were added alongside it. **No native speaker has reviewed them.**
5. **Social** — built against a pretend SmartPost, [video](SOCIAL.md#video) included. **Only a first
   run with the real service: one video scheduled and cancelled (2026-12-01).** A redesign around a Home page came with it.
6. **More** — repeating sends (built: monthly, weekly and holiday sends, birthday months), reorder reminders, extra workspaces, support tickets.

## Not yet tried on real equipment

- Deploying the Worker to a real Cloudflare account (it has run only on `wrangler dev`), and the
  one-line installer's Homebrew path
- The setup command creating a real Cloudflare tunnel and Mac background services, and
  connecting a real Twilio number
- SmartPost: every call, large video uploads, and publishing on each network
- Playing real phone videos in the app's previews, especially MOV files in browsers other than Safari
- Twilio and carrier delivery, including picture messages
- The Mac background service, sleep, power cuts and FileVault restarts
- The Docker setup and Cloudflare Tunnel steps
- Passkeys with Touch ID or Face ID in Safari (tests use Chrome with a simulated passkey)
- Touch editing on a real iPhone and iPad; Safari generally
- The owner's real contact export and photos (HEIC is not accepted directly)

## Known gaps

- Social posts cannot be edited once scheduled: cancel and schedule again. Words or files changed
  inside SmartPost are not shown here.
- Video codec, frame rate and shape are not checked, and video is not converted.
- Comments, replies and results from social networks are not shown.

- Delivery reports that arrive before a send is recorded are missed, so History may show "sent"
  for a message that was delivered or failed.
- Pictures in texts that were missed while offline are not downloaded, only noted.
- Replying to a forwarded text does not reach the customer.

## If Twilio or the carriers say no

Contacts, flyers, practice, bulk tools, email and social still work. For texts, the
fallback to evaluate is hand-sending: the app prepares each message and picture and the owner sends
it from their own phone, one at a time. Filling in both the recipient and picture on iOS needs a
prototype. This is not a way around carrier rules, and consent and opt-outs still apply.

## Managed edition (foundation built 2026-12-10)

Self-hosting stays free and open source. The managed edition is the same app run for someone else: [design and status](MANAGED.md).

- [x] A workspace id on every database handle, every query scoped, guarded by tests ([how](MANAGED.md#what-exists-today))
- [x] A database file and keys for each workspace, held by a key service; a mode flag; texting off by policy
- [x] Route a request to its workspace (control plane, process per workspace); keys are the customer's, not the service's
- [ ] Bind the send queue to the networks' publishers so scheduled posts go out while a workspace is locked; move the send key to a KMS or HSM
- [ ] Back up workspace folders and the control plane database apart from the master key
- [ ] [Credentials and developer apps](MANAGED-CREDENTIALS.md): decide which networks get a shared Shoutfetti app (owner applies, reviews take months)
- [ ] [Texting policy](MANAGED-TEXTING-POLICY.md): carrier registration, abuse handling and the multi-level-marketing gate before any customer texts
- [x] Per-tenant usage meter, hard quotas and plan table with a margin check (no prices set)
- [x] [Control plane](MANAGED-CONTROLPLANE.md): sign-up, sign-in, one process per workspace, routing, lifecycle, operator view, cross-tenant tests (built; passkey sign-in and per-workspace hostnames still to do)
- [ ] [Sign-up and billing](MANAGED-BILLING.md): open, paid from the start, customers bring their own keys; Stripe after the owner confirms prices
- [ ] Terms, privacy and an operator-access policy for the managed edition

