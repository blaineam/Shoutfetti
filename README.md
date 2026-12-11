# Shoutfetti

A self-hosted marketing desk for one-person businesses. Plan social posts with pictures and
video, make flyers, keep your contacts and their consent, and send texts and emails that fit each
person, from your own computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png">
  <img alt="The Home page: shortcuts, counts, upcoming posts and birthdays" src="docs/images/home-light.png">
</picture>

> **Status: 1.1.1.** Texting, email and posting to Facebook, Instagram, X, YouTube and SmartPost have been
> tried by the owner with real accounts (see [what was tried](docs/SOCIAL.md#first-live-test)). TikTok,
> Bluesky, LinkedIn, Pinterest and Threads are **beta**: built from each network's documentation and a
> pretend server, not yet tried on a real account. Everything is off until you switch it on. Read the
> first live test for [social](docs/SOCIAL.md#first-live-test),
> [texting](docs/TEXTING.md) or [email](docs/EMAIL.md) first. Some businesses
> may not be allowed to send these texts at all: see [Compliance](docs/COMPLIANCE.md).

## What it does

- **Easy setup.** One command sets up the computer and your web address; a guide in the app
  connects your accounts.
- **Social posts, including video.** A calendar, drafts, a library of pictures and video, a
  preview, and each network's rules checked before you schedule. Posts go through your
  [SmartPost](docs/SOCIAL.md) account, one at a time or from a CSV file.
- **Home.** What is coming up, what needs you, birthdays, replies and shortcuts.
- **Contacts and consent.** Names, birthdays, favorites, tags and your own fields. Only the
  customer can opt in to texts. Every change of consent is kept as history.
- **Messages that never look broken.** Tap to insert a detail and say what to use when someone
  does not have it. A final check blocks anything that still looks like a placeholder.
- **Short links.** Make long links short on your own address, with click counts. They work while your computer is off.
  [Guide](docs/guide/24-short-links.md).
- **Live chat on your website.** One script from your own address, in nine languages. Answer in real time, or take a message
  when you are away. A public API sends newsletter sign-ups here with proof of consent. [Guide](docs/guide/25-live-chat.md).
- **TikTok, directly.** Send videos to your TikTok drafts, or post directly, with a TikTok developer app of your own.
  [Guide](docs/guide/23-tiktok.md).
- **Move to another computer, in the app.** Download everything as one passphrase-sealed file and restore it on another Shoutfetti: a new computer, a NAS, a server.
  [Guide](docs/guide/28-move-to-another-instance.md).
- **Haven circles, on a schedule.** Post words to several circles, or a picture or video to one, through a Haven agent that runs as one of your own devices.
  [Guide](docs/guide/26-haven.md). It needs the Haven agent, which runs as one of your own Haven devices ([contract](docs/HAVEN-AGENT.md)).
- **YouTube and Shorts, directly.** Upload to your channel without SmartPost, with a Google Cloud app of your own.
  Google keeps videos private until it audits the app. [Guide](docs/guide/22-youtube.md).
- **LinkedIn, Pinterest and Threads, directly (beta).** Built from each network's published documentation and a pretend server, not yet tried on a real account.
  Guides: [LinkedIn](docs/guide/29-linkedin.md), [Pinterest](docs/guide/30-pinterest.md), [Threads](docs/guide/31-threads.md).
- **X, directly.** Post to X without SmartPost, with an X developer app of your own. X bills each post.
  [Guide](docs/guide/21-x.md).
- **Facebook and Instagram, directly.** Post to your Page and Instagram without SmartPost, with a free Meta app of
  your own. [Guide](docs/guide/20-facebook-instagram.md).
- **Send through Telnyx.** A texting service that usually costs less per text than Twilio, chosen in setup.
  [Guide](docs/guide/19-telnyx.md).
- **Send from your own iPhone.** Texts from your real number through the Shortcuts app, with no texting
  service to register with or pay. Best for a small list. [Guide](docs/guide/18-send-from-iphone.md), and how to [set up its automations](docs/guide/27-iphone-automations.md).
- **Repeating sends.** A message that goes out again by itself every month or week, or around a
  holiday (Valentine's Day, Black Friday and the like) or a date of your own. Birthday-month messages
  work the same way. Each time is a normal send with the same checks; a missed time is skipped, not
  sent late, and it can have an end date.
- **Flyer studio.** More than fifty original designs in every size you need: posts, stories,
  profile pictures and frames, covers for Facebook, X, LinkedIn, YouTube, Bluesky and Pinterest, and
  print. Twenty-five fonts plus your own, photos, shapes and decorations, with a preview for each
  person. Keep, copy and rework any flyer, or make a matching set in other sizes.
- **Address labels.** Themed return address and shipping labels for Avery-style sheets, as a PDF to
  print at actual size. [Labels](docs/LABELS.md).
- **Careful sending.** Preview, confirm, then send now, later or in waves, only during the hours
  you allow. An unclear send is never repeated automatically.
- **Email.** Through Amazon SES, SendGrid or any SMTP server, with one-click unsubscribe, bounce and
  spam handling, and a preview in light and dark.
- **Replies.** STOP works at once. Other text replies appear in an inbox and are forwarded to your cell.
- **Sign-ups.** One web form with a QR code for texts and email, or text JOIN. Texts need a YES from
  the customer's phone; email needs a confirmation button.
- **Nine languages** for the app, customer pages, automatic messages and flyer designs: English,
  German, Spanish, French, Italian, Japanese, Korean, Brazilian Portuguese and Simplified Chinese.
- **Bulk tools.** CSV and vCard import, and a command line. Changes are previewed first.
- **Yours.** Data stays on your computer. Passkey sign-in, encrypted daily backups, no tracking.
- **Light and dark**, following your device or your choice. The layout has a sidebar on a
  computer, a narrow rail on a tablet and a bottom bar on a phone. Checked in Chrome at those
  widths; not yet on a real iPhone or iPad.

Not built yet: support tickets and automatic birthday or reorder messages. See the
[roadmap](docs/ROADMAP.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/flyer-editor-dark.png">
  <img alt="The flyer studio" src="docs/images/flyer-editor-light.png">
</picture>

## Install the desktop app

**This is the main way to use Shoutfetti.** Download the installer for your computer from the
[latest release](https://github.com/blaineam/Shoutfetti/releases/latest), open it, and sign in:

- **Mac** (Apple silicon): `Shoutfetti_<version>_aarch64.dmg`. Drag Shoutfetti to Applications.
- **Windows** (64-bit): `Shoutfetti_<version>_x64-setup.exe`, or the `.msi`.
- **Linux** (64-bit Intel/AMD or ARM): the `.AppImage` (any distribution), the `.deb` or the `.rpm`.

No Terminal, no Docker, no Node. The first time it opens it walks you through creating your
passkey and then through logging in to each of your services. It keeps running in the menu bar
(Mac) or tray (Windows) when you close the window, can start when you sign in to your computer, and
updates itself. Your data stays in your computer's own app-data folder. Nothing is sent anywhere
for statistics. A post that comes due while the computer is off or asleep shows as **Missed**, and
one press moves it to the next open time. **Used the Terminal install before?** The app moves it in by itself the first time it opens.

All about it, including which sign-in return address to register at each network, what is
signed and what is not, and how it is kept safe: **[Desktop app](docs/DESKTOP.md)**.

## Set it up on a server or NAS (advanced)

The rest of this section is for an always-on server, a NAS or Docker. It is the same Shoutfetti,
run another way, and the desktop app does not change it.

Copy this one line into Terminal (Mac or Linux) and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/blaineam/Shoutfetti/main/install.sh | sh
```

It gets Node.js if needed, downloads Shoutfetti and starts the setup. Or, with
[Node.js](https://nodejs.org) 24 or newer and this code, in its folder: `npm install`, then
`npm run setup` (on a Mac, `setup.command` does both).

**`npm run setup` asks how you will use it.** Choose **this computer only** to try it, or use it for
real with the public pages (sign-up form, terms, unsubscribe links, picture hosting, a mailbox
for replies) on **[Cloudflare Workers](docs/CLOUDFLARE.md)**: free, nothing for you to host, and
up even when your computer is off. The Worker can also **send your approved texts while the computer
sleeps**. Or serve the pages from your own web address through a tunnel. It
then builds the app, starts it and opens your browser at the first sign-in.

**A setup guide in the app** then walks you through your business, contacts, social accounts,
email and texting. Every step can be skipped. Nothing is texted, emailed or posted until you
switch it on yourself. You still create the accounts with SmartPost, your email provider and
Twilio, and texting needs carrier approval: `npm run twilio-answers` prints what to type into
[Twilio's registration](docs/TWILIO-FORM.md).

**No window to keep open.** To start it, or after an update, run `npm start`. It runs in the
background, starts when you sign in and restarts if it stops. `npm run stop` turns that off.

Details, and doing it by hand: [Installing](docs/INSTALL.md#running-in-the-background).

### Try it with made-up data

```sh
npm install
npm run build
npm run demo
```

`npm run demo` makes a separate folder of made-up people and prints the command that starts it.
Run that command, open <http://localhost:8787> (use `localhost`, not `127.0.0.1`), and enter the
setup code shown in the terminal. The demo's sign-up page is at <http://localhost:8787/join>.

To try sending and posting safely, see [the Twilio simulator](docs/TEXTING.md#practice-with-the-simulator),
[the pretend mail server](docs/EMAIL.md#practice-with-the-pretend-mail-server) and
[the pretend SmartPost](docs/SOCIAL.md#practice-with-the-pretend-smartpost).

## Documentation

**New here? Start with the [step-by-step guide](docs/guide/01-start-here.md).** It takes you from
install to your first text in plain words: [install](docs/guide/02-install.md),
[public pages on Cloudflare](docs/guide/03-public-pages-cloudflare.md),
[Twilio registration](docs/guide/04-register-twilio.md),
[contacts and consent](docs/guide/05-contacts-and-consent.md) and more, with a
[glossary](docs/guide/14-glossary.md), an [FAQ](docs/guide/13-faq.md) and
[troubleshooting](docs/guide/12-troubleshooting.md). To read it as a website with search, run
`npm run docs` (it writes `dist-docs/`) or `npm run docs:serve` (shows it at
<http://localhost:8788>). Hosting for the site is not decided yet.

The reference pages, for when you want every detail:

| If you want to | Read |
|---|---|
| use it day to day, with no technical background | [User guide](docs/USER-GUIDE.md) |
| set it up, with the wizard or by hand | [Installing](docs/INSTALL.md) |
| post to social media, including video | [Social posting](docs/SOCIAL.md) |
| turn on real texting | [Going live with texting](docs/TEXTING.md) |
| turn on real email | [Going live with email](docs/EMAIL.md) |
| know the rules before you text anyone | [Compliance](docs/COMPLIANCE.md) |
| add live chat or a sign-up form to a website | [Live chat and sign-up API](docs/CHAT-API.md) |
| import in bulk or write scripts | [Command line and CSV](docs/CLI.md) |
| back up, restore, update or fix a problem | [Care and troubleshooting](docs/OPERATIONS.md) |
| understand how your data is protected | [Security](SECURITY.md) |
| understand or change the code | [Design](docs/DESIGN.md) and [Contributing](CONTRIBUTING.md) |
| see what is next | [Roadmap](docs/ROADMAP.md) and [Changelog](CHANGELOG.md) |

## License and name

Shoutfetti is free software under the [GNU Affero General Public License](LICENSE), version 3 or
any later version. You may use, change and share it. If you change it and let other people use your
version over a network, you must offer them your source code. It comes with no warranty.

The name was checked on 2026-11-30: unused on npm, no other GitHub repository found by name, and
a quick web search showed no product with the name. Trademarks have not been checked.

Shoutfetti ships no company logos, brand names or brand artwork. Bundled fonts come from
[Fontsource](https://fontsource.org) under the SIL Open Font License, including Noto Sans for
Japanese, Korean and Chinese. Other libraries keep their own licenses.
