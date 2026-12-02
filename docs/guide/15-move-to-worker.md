---
title: Moving to a Cloudflare Worker
description: Move an install you already have onto a Cloudflare Worker without touching your data or passkeys.
---

# Moving to a Cloudflare Worker

Already running Shoutfetti on this computer only, or through a tunnel? You can move your public pages onto a [Worker](14-glossary.md#worker) with one command. Your data, contacts, sign-in address and passkeys are **not** touched. You keep opening Shoutfetti where you always did. Only what customers and Twilio use changes.

> **Not tried on a real Cloudflare account.** The Worker is tested on Cloudflare's local runtime only. See [Public pages on Cloudflare](03-public-pages-cloudflare.md).

## Before you move

1. Make a backup. Open **Settings**, then **Backups**, then **Back up now**.
2. Make sure your [backup key](10-keeping-it-safe.md#the-backup-key) is saved somewhere other than this Mac.
3. Have a free Cloudflare account ready.
4. If you already registered with Twilio, read the last section of this page first. Texts and emails you already sent contain the old links.

## Move

1. In Terminal, go to the Shoutfetti folder and run:

   ```sh
   cd ~/Shoutfetti
   npm run edge
   ```

2. Sign in to Cloudflare when your browser opens. This happens the first time only.
3. Give the Worker a name, and choose a `.workers.dev` address or your own domain.
4. Wait while it deploys. It then offers to restart the background service. Say yes.

It asks only the Worker questions. It does not ask about your sign-in address, and it does not change your data.

If you use another data folder, run it like this:

```sh
SHOUTFETTI_DATA="$HOME/.shoutfetti-two" npm run edge
```

## Two things only you can do

1. **Connect incoming texts again.** In Shoutfetti, open **Inbox**, then **Texting setup**, then **Incoming texts**, and press **Connect incoming texts**. Until you do, Twilio keeps sending replies to the old address.
2. **Check your Twilio registration.** If you registered already, make sure it lists the new addresses for your sign-up, terms and privacy pages. If it does not, see [Register for texting](04-register-twilio.md) and ask Twilio how to update them.

Links already texted or emailed to customers still point at the old address. They keep working only while the old address, such as a tunnel, stays up.

## Test it

1. Open your new sign-up page in a private browser window.
2. Sign up with your own phone, and reply YES.
3. Check that the contact appears in Shoutfetti, and that the consent record is there.
4. Text STOP and confirm it applies.

## Moving back

To go back, delete the `edge` entry from `config.json` in your data folder, and restart Shoutfetti.

## Update the Worker later

After you update Shoutfetti, run `npm run setup` again. It updates the Worker too.

Reference: [Moving an install you already have](../CLOUDFLARE.md#moving-an-install-you-already-have).
