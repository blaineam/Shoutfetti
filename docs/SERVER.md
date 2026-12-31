# Shoutfetti on a server or a NAS

For people who own a computer that never sleeps. Everyone else is better off with the [desktop app](DESKTOP.md): download it, open it, done.

This page is for an always-on server, a NAS or Docker. It is the same Shoutfetti,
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
for replies) on **[Cloudflare Workers](CLOUDFLARE.md)**: free, nothing for you to host, and
up even when your computer is off. The Worker can also **send your approved texts while the computer
sleeps**. Or serve the pages from your own web address through a tunnel. It
then builds the app, starts it and opens your browser at the first sign-in.

**A setup guide in the app** then walks you through your business, contacts, social accounts,
email and texting. Every step can be skipped. Nothing is texted, emailed or posted until you
switch it on yourself. You still create the accounts with SmartPost, your email provider and
Twilio, and texting needs carrier approval: `npm run twilio-answers` prints what to type into
[Twilio's registration](TWILIO-FORM.md).

**No window to keep open.** To start it, or after an update, run `npm start`. It runs in the
background, starts when you sign in and restarts if it stops. `npm run stop` turns that off.

Details, and doing it by hand: [Installing](INSTALL.md#running-in-the-background).

## Try it with made-up data

```sh
npm install
npm run build
npm run demo
```

`npm run demo` makes a separate folder of made-up people and prints the command that starts it.
Run that command, open <http://localhost:8787> (use `localhost`, not `127.0.0.1`), and enter the
setup code shown in the terminal. The demo's sign-up page is at <http://localhost:8787/join>.

To try sending and posting safely, see [the Twilio simulator](TEXTING.md#practice-with-the-simulator),
[the pretend mail server](EMAIL.md#practice-with-the-pretend-mail-server) and
[the pretend SmartPost](SOCIAL.md#practice-with-the-pretend-smartpost).
