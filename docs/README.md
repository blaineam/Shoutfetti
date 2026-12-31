# The Shoutfetti library

Pick the question you have, and skip the rest.

**New here? Start with the [step-by-step guide](guide/01-start-here.md).** It takes you from
install to your first text in plain words: [install](guide/02-install.md),
[public pages on Cloudflare](guide/03-public-pages-cloudflare.md),
[Twilio registration](guide/04-register-twilio.md),
[contacts and consent](guide/05-contacts-and-consent.md) and more, with a
[glossary](guide/14-glossary.md), an [FAQ](guide/13-faq.md) and
[troubleshooting](guide/12-troubleshooting.md). It's also
[a website with search](https://wemiller.com/tools/shoutfetti/docs/). To make your own copy of that, run
`npm run docs` (it writes `dist-docs/`) or `npm run docs:serve` (shows it at <http://localhost:8788>).

The reference pages, for when you want every detail:

| If you want to | Read |
|---|---|
| see the whole list of what it does | [Everything Shoutfetti does](FEATURES.md) |
| install the app on your computer | [Desktop app](DESKTOP.md) |
| run it on a server or a NAS | [Shoutfetti on a server](SERVER.md) |
| use it day to day, with no technical background | [User guide](USER-GUIDE.md) |
| set it up, with the wizard or by hand | [Installing](INSTALL.md) |
| post to social media, including video | [Social posting](SOCIAL.md) |
| turn on real texting | [Going live with texting](TEXTING.md) |
| turn on real email | [Going live with email](EMAIL.md) |
| know the rules before you text anyone | [Compliance](COMPLIANCE.md) |
| add live chat or a sign-up form to a website | [Live chat and sign-up API](CHAT-API.md) |
| import in bulk or write scripts | [Command line and CSV](CLI.md) |
| back up, restore, update or fix a problem | [Care and troubleshooting](OPERATIONS.md) |
| understand how your data is protected | [Security](../SECURITY.md) |
| understand or change the code | [Design](DESIGN.md) and [Contributing](../CONTRIBUTING.md) |
| see what is next | [Roadmap](ROADMAP.md) and [Changelog](../CHANGELOG.md) |

## Installing the desktop app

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
signed and what is not, and how it is kept safe: **[Desktop app](DESKTOP.md)**.

## The name, the fonts and the logos

The name was checked on 2026-11-30: unused on npm, no other GitHub repository found by name, and
a quick web search showed no product with the name. Trademarks have not been checked.

Shoutfetti ships no other company's logos, brand names or brand artwork. Bundled fonts come from
[Fontsource](https://fontsource.org) under the SIL Open Font License, including Noto Sans for
Japanese, Korean and Chinese. Other libraries keep their own licenses.
