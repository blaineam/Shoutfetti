---
title: Install
description: Install Shoutfetti with one line in Terminal, then answer a few questions.
---

# Install

> **The easy way:** download the Shoutfetti desktop app for your Mac, Windows or Linux computer from the [latest release](https://github.com/blaineam/Shoutfetti/releases/latest), open it, and skip the rest of this page. This page is the advanced way, for a server, a NAS or Terminal.

You will paste one line into Terminal. Setup then asks a few questions and does the rest. It never uses `sudo` and never texts, emails or posts anything.

> **How well this is tested.** The app is tested on macOS. Setup's questions and commands are tested against a pretend computer, and its "this computer only" choice has been run for real. Setup has never created a real Cloudflare tunnel or deployed a real Worker. Those steps follow Cloudflare's own instructions.

## Before you start

Do these on the Mac that will run Shoutfetti.

1. Turn on **FileVault** (System Settings, then Privacy and Security). Your customers' details are stored on this computer, and FileVault protects them.
2. Set the Mac to **never sleep while plugged in** (System Settings, under Energy or Battery). Keep it plugged in.
3. Know that a closed laptop lid normally means sleep. Leave the lid open, or use a desktop Mac.

If your Mac restarts after a power cut or an update, it waits at the sign-in screen. Shoutfetti starts when you sign in, not before.

## Install it

1. Open **Terminal**. Press Command and Space, type `Terminal`, press Return.
2. Copy this line, paste it into Terminal, and press Return:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/blaineam/Shoutfetti/main/install.sh | sh
   ```

3. Wait. It will:
   - get [Node.js](14-glossary.md#nodejs) if you do not have it, checking it against Node's published checksums;
   - download Shoutfetti into a folder called `Shoutfetti` in your home folder;
   - install its parts;
   - start the setup questions.
4. Answer the questions. See the next section.
5. When setup finishes, your browser opens with the setup code already filled in. Follow the screen to create your [passkey](14-glossary.md#passkey).
6. Save your [recovery codes](10-keeping-it-safe.md#recovery-codes) and your [backup key](10-keeping-it-safe.md#the-backup-key).

To update later, run the same line again. If you want to read the installer first, it is [install.sh on GitHub](https://github.com/blaineam/Shoutfetti/blob/main/install.sh).

## The setup questions

Setup works through four groups of questions. The first one decides the rest.

1. **How will you use it?** Type 1, 2 or 3.
   - **1** Try it on this computer only. Only you can open it.
   - **2** Use it for real, with the public pages on Cloudflare Workers. Recommended. Go on to [Public pages on Cloudflare](03-public-pages-cloudflare.md).
   - **3** Use it for real, with your own web address, through a Cloudflare Tunnel. You need a [domain name](14-glossary.md#domain-name) that already uses Cloudflare.
2. For choice 2 or 3, setup connects to Cloudflare. It opens your browser to sign in the first time.
3. It saves your choice and builds the app.
4. On a Mac, it offers to run Shoutfetti in the background, starting whenever you sign in. Say yes. Then you never need a Terminal window open.
5. It checks the address and opens your browser.

> **Careful.** Pick the address you will keep. Your passkeys belong to the address you open Shoutfetti at. If the address changes, your passkeys stop working and you need a recovery code to get back in.

With choice 3, setup never replaces a web address record that already exists, so a live website is safe. If it says Cloudflare would not point the address, that name already has a record. Use another name.

## Starting and stopping

If you let setup run Shoutfetti in the background, you rarely need these.

| Command | What it does |
|---|---|
| `npm start` | Installs or updates the background service, then starts it |
| `npm run status` | Says whether it is running, and where its log is |
| `npm run stop` | Stops it, and keeps it from starting again. Your data stays |
| `npm run serve` | Runs it in this window until you press Control-C |

Run these inside the Shoutfetti folder. In Terminal, type `cd ~/Shoutfetti` first.

On a Mac, the background service runs a copy kept in `~/Library/Application Support/Shoutfetti`. After an update, run `npm start` again so the copy updates.

## The setup guide inside the app

The first time you sign in, a guide opens inside Shoutfetti. It asks what you want to use. Then it takes one thing at a time: your business name, contacts, social accounts, email and texting.

- **Skip for now** moves on.
- **Finish later** goes to Home. The guide remembers your place.
- You can open it again from **Settings**, or from **Getting started** on Home.

## Other computers

- **Linux.** The one-line installer works on Linux too. It installs a background service with systemd. It has never been run on a real Linux computer, so expect to adjust. Run `loginctl enable-linger` to keep it running while you are signed out.
- **Windows.** The one-line installer does not support Windows, and there is no background service. We have not tested Windows. If you want to try, install [Node.js](https://nodejs.org) 24 or newer, download the code from [GitHub](https://github.com/blaineam/Shoutfetti), then run `npm install` and `npm run setup`, and use `npm run serve` to run it.
- **Docker.** The Docker files exist but have not been built or run. See [Installing, on Linux with Docker](../INSTALL.md#on-linux-with-docker).

## Where things are kept

Everything lives in a **data folder**, `~/.shoutfetti` unless you choose another. It holds your database, your keys and your backups. Do not delete it. See [Keeping it safe](10-keeping-it-safe.md).

For every setting you can change, see [Installing, settings](../INSTALL.md#settings).

Next: [Public pages on Cloudflare](03-public-pages-cloudflare.md).
