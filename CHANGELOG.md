# Changelog

## Unreleased (0.1.0)

Built 2026-11-30. Not yet released, and never run against the real Twilio, SmartPost or an email
provider.

### Setup
- `npm run setup` (or `setup.command` on a Mac): choose this computer or your own web address,
  create a Cloudflare Tunnel, build, start, and open the first sign-in with its code filled in.
- A setup guide in the app for business, contacts, social, email (with provider presets) and
  texting, which can be skipped and resumed.
- Finding your Twilio numbers and connecting incoming texts, without replacing another address
  unseen.

### Flyers
- **More than fifty designs** (was ten) in four kinds, searchable: seasons and holidays, celebrations,
  things for your business, and plain looks.
- **Every design in every size:** tall, square and wide posts, stories, a profile picture, a frame
  with a see-through middle (PNG), covers for Facebook, X, LinkedIn, YouTube, Bluesky and Pinterest,
  and letter paper. A guide shows what phones cut off.
- Change a flyer's size, make a matching set in other sizes, duplicate, rename, search and filter.
- New: rings and ovals, outlines, turning any item, duplicating an item, three new decorations
  (stars, flowers, bubbles) and fifteen more fonts.
- Flyers made before sizes existed are unchanged.

### Address labels
- Themed return address and shipping labels for Avery 5160, 5161, 5162, 5163 and 5164 sheets (and
  those with other box numbers but the same layout), or any sheet you measure, as a PDF at actual
  size, with a partly used sheet, outlines for a test print, a message, and your return address on
  each shipping label. From contacts, a typed address or a CSV file. Addresses are never stored.

### Fixed
- About one preview in 64 had an ID that the command line rejected after `--plan`.

### Running it
- **`npm start` runs Shoutfetti in the background:** it starts at sign-in and restarts if it stops,
  with no window to keep open. `npm run status`, `npm run stop`, and `npm run serve` for a window.
  This replaces `install-mac`. On a Mac it now holds off sleep only while plugged in.

### Social posting
- Scheduling through SmartPost, off until connected and switched on: calendar, drafts, per-account
  words, Stories, preview, and each network's rules checked before scheduling.
- **Video**: MP4, M4V, MOV and WebM up to 500 MB, kept as files on this computer; length and size
  read from the file to apply the limits SmartPost does not check.
- Picture and video library, flyers as posts, status tracking, change time and cancel.
- A post with an unclear outcome is never sent again automatically.
- Posts made in SmartPost itself appear on the calendar and Home, with their pictures and video.
- **Edit post:** change the words, files, accounts, settings or time of a scheduled post, including
  one made in SmartPost, by replacing it. Posts from SmartPost can also be cancelled.
- Bulk scheduling from CSV on the command line; running a file again does not repeat posts.
- A pretend SmartPost for practice and tests.
- **Room in SmartPost:** enter your plan's limit and posts wait for room instead of all being sent
  at once, earliest first.
- Bulk drafts from CSV (`social drafts`), and scheduling every upcoming draft at once
  (`social schedule --drafts`). A draft edited after the preview is not scheduled.
- A **Made for kids?** answer for YouTube, sent only when answered.

### Redesign
- A Home page, with Social as a main section.
- A sidebar on computers, a rail on tablets and a bottom bar on phones; new headings, cards,
  initials for contacts and a two-column writing view on wide screens.

### Email (2026-11-30)
- SMTP sending for Amazon SES, SendGrid and others, off until switched on; waves, scheduling, daily
  limit, pause and cancel; uncertain sends held for a decision.
- One-click and link unsubscribe; email sign-up with a confirmation button.
- Bounce, spam and unsubscribe reports from Amazon SNS, SendGrid, or a read-only IMAP mailbox.
- Email composer with subject, exact preview in light or dark, test sends; pretend mail server.

### Languages
- Nine languages for the app, public pages, automatic messages and flyer designs; per-contact and
  per-device language; Japanese, Korean and Chinese flyer text.

### Texting
- Twilio sending with waves, scheduling, quiet hours, a daily limit, pause and cancel, and
  automatic pauses. Off until switched on.
- STOP, HELP, JOIN then YES; a hold for plain-language requests to stop.
- Inbox, forwarding to the owner's cell, an occasional automatic reply, and test texts.
- Public sign-up page with QR code, terms and privacy pages.
- Missed-message catch-up before sending; uncertain sends are held for a decision.
- A Twilio simulator for practice and tests.
- Mac background installer; Docker files (not yet built or tested).

### Flyers
- Studio with ten designs, ten bundled fonts and uploads, photos, decorations, a style kit, undo,
  per-contact preview, and downloads for social, print and picture messages.

### Foundations
- Passkey sign-in, contacts with consent history, CSV and vCard bulk actions, message editor with
  fallbacks, practice sends, command line, encrypted backups.

### Appearance and docs
- Light and dark mode: follow the device or choose. Contrast checked on every screen.
- User, install, texting, command line, care, security and contributor guides with screenshots.

### Fixed during development
- Some labels on the Email and Texting setup screens, and the detail column after an import, stayed
  in English.
- A failed mail or Twilio connection test answered with a gateway error, which a tunnel could have
  replaced with its own error page.
- Switching posting off during an upload that then failed, or replacing the SmartPost token, could
  leave a post waiting to go out.
- Some notes in History, and several joined or filled-in messages, stayed in English or came out in
  the wrong order in other languages.
- File inputs that should be hidden were visible.
- The texting sender could have closed or held email sends.
- Automatic texts used a curly apostrophe in one reply, which would have doubled its cost.
- Two import rows for one contact could undo each other.
- Restore on a new computer did not keep the saved backup key, and failed over a damaged database.
- The app could refuse to start after a power cut or inside Docker.
- Deleting a contact left behind messages filed only under their number.
- Settings and the flyer editor were hard to use on a phone-sized screen.
