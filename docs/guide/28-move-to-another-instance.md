---
title: Move to another Shoutfetti
description: Download everything as one sealed file and restore it on another computer, a NAS or a server, from inside the app.
---

# Move to another Shoutfetti

You can move all of Shoutfetti to another place: a new computer, a NAS, a small server. You download one file from the old one, and restore it on the new one. Both steps are in the app, under **Settings**, and nothing needs the command line.

## What the file holds

- Your **contacts**, with every consent record, opt-out and message history.
- Your **messages, flyers, labels, repeating sends, short links, chat settings** and every setting.
- Your **saved logins**: Twilio, your mail server, SmartPost and the Meta, X, YouTube, TikTok and Haven connections. They are stored scrambled, and the key that opens them comes in the file too, so they work on the new one without typing them again.
- Optionally, your **social library** (the pictures and videos you uploaded), and the **Cloudflare Worker** this one uses.

Because it holds your logins, **the file is sealed with a passphrase that only you know**. Without the passphrase it cannot be opened, by us or by anyone. If you forget it, the file is useless, so write it down somewhere safe. Keep the file as private as your customer list: it is your customer list.

## On the old one: download

1. Open **Settings**, find **Move to another Shoutfetti**.
2. Choose a passphrase of 12 characters or more, and type it twice.
3. Leave **Switch everything off here when I download** ticked. This matters: **two copies must never both send texts**, or your customers would get everything twice. With it ticked, texting, email and posting are switched off on the old one before the file is made, and anything waiting to be sent is not sent.
4. Choose whether to include the social library. It can be large. The page shows its size.
5. Press **Download my data**. A file ending in `.sfmove` is saved. Large ones take a while.

## On the new one: restore

Install Shoutfetti on the new place first ([Install](02-install.md)). Then either:

- **On a brand-new one**: on its first screen, where it asks for the **setup code**, open **Moving from another Shoutfetti?** under the code. Restore first, then create your passkey with the same setup code. You do not have to sign in first, because nobody can yet.
- **On one you already use**: **Settings, Restore from a move file**. This **replaces** what is there.

Choose the file, type its passphrase, and press **Open the file**. Opening it **changes nothing**: it only shows what is inside (who made it and where, how many contacts, messages and flyers) and what it would replace. Then you choose:

- **Use the Cloudflare Worker from the file**, if it had one. Tick this when your public pages stay on the same Worker, which is the usual case. You restart Shoutfetti afterwards.
- **Copy the social library**.
- Tick **I understand this replaces everything here**, and press **Replace everything here**.

Before it replaces anything, it **saves a backup of what was there**. Your own sign-in on the new one (its passkeys) is left alone, so you stay signed in.

## What to do after

Everything is **switched off** on the new one, on purpose, so nothing is sent from a half-checked setup. Then:

1. **Check your accounts.** Open Texting, Email and Social, and look that the saved logins show as connected. Press the **test** buttons.
2. **Switch texting, email and posting back on**, one at a time.
3. **Your iPhone's shortcut** (if you send from your own iPhone) holds the old address. If the address changed, make a new setup code under **Texting, Your iPhone** and paste it into the shortcut. If your public pages and your iPhone both use the same Worker, nothing changes.
4. **Twilio and the Worker** still point at the same places they did. If the new one has a different public address, update it under **Texting**, and check Twilio for STOP replies that came while you moved.
5. **Passkeys** are tied to an address. If the address changed, create a new one from the setup screen or a recovery code. The old ones stay on the old one.
6. When you are happy, **shut the old one down**, or keep it switched off. Do not switch it back on beside the new one.

## What it does not do

- It does **not** copy your own **passkeys, sign-in sessions or API tokens**. They belong to an address and a device. You make new ones.
- It does **not** bring back **texts that were waiting** or **posts that were scheduled**. They are cancelled, because the old one may have sent them already. Schedule them again if you still want them.
- It does not move the **Cloudflare Worker's own waiting items** (sign-ups and replies caught while your computer was off). Those wait on the Worker and are read by whichever Shoutfetti is connected to it.
- Any **opt-out the new one already knew about** is kept, so nobody who said STOP is texted by mistake.

## If it does not work

- **"Wrong passphrase, or the file is damaged or incomplete."** Check the passphrase. If the file was copied by hand, copy it again: a file that is cut short, or changed by even one byte, is refused on purpose.
- **"Made by a newer Shoutfetti."** Update the new one first, then try again. A new Shoutfetti can read files from older ones, but not the other way round.
- **It stopped half way.** A move is done in one step, so either all of it happened or none of it did. Nothing is left half done. What was there is in the backup it saved first, restored with `admin restore` (see [Keeping it safe](10-keeping-it-safe.md)).
- **Doing it from the command line instead.** The older way still works, with a backup and its `backup.key`: see [Install](02-install.md) and [Command line and CSV](../CLI.md).
