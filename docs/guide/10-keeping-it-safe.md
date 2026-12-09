---
title: Keeping it safe
description: Backups, your backup key, passkeys (adding and replacing one), and recovery codes.
---

# Keeping it safe

Your customers trust you with their phone numbers. This page covers four things that keep that data safe, and keep you from being locked out: backups, the backup key, passkeys and recovery codes.

> **Encrypting your data** protects everything on disk, backups included, and changes how backups are opened and how Shoutfetti restarts. See [Encryption and unlocking](30-encryption.md). If you turned it on, ignore the backup key below: backups open with your passphrase or recovery key.

## Backups

Shoutfetti makes a backup by itself every day while it runs. Backups are encrypted, and the newest 30 are kept.

A backup holds your contacts, consent records, messages, flyers, photos, fonts and social posts. It does **not** hold the social picture and video library. Those files are large, so you copy them yourself: they are in the `social-media` folder inside your [data folder](14-glossary.md#data-folder).

To make one right now, open **Settings**, then **Backups**, and press **Back up now**. Check now and then that the list shows a recent backup.

### Put backups somewhere else

A backup on the same disk as your data does not survive that disk failing. Point backups at another drive or a synced folder with the `SHOUTFETTI_BACKUPS` setting. See [Installing, settings](../INSTALL.md#settings).

## The backup key

Two key files live in your data folder (`~/.shoutfetti` unless you changed it).

| File | What it opens | If you lose it |
|---|---|---|
| `backup.key` | Your backups | **Your backups become useless** |
| `secrets.key` | Your saved Twilio token, mail passwords and SmartPost token | You enter those again. Nothing else is lost |

Do this once, today:

1. Find `~/.shoutfetti/backup.key`.
2. Copy it somewhere safe that is **not** this Mac. A password manager is good.
3. Never keep it in the same place as the backups.

## Restoring a backup

1. Stop Shoutfetti: `npm run stop`.
2. Check the backup first. This changes nothing:

   ```sh
   npm run cli -- admin restore /path/to/file.sfbackup
   ```

3. Restore it:

   ```sh
   npm run cli -- admin restore /path/to/file.sfbackup --apply
   ```

   On a new computer, add `--key-file /path/to/your/saved/backup.key`.
4. Start again with `npm start`.

After a restore, real texting, email and social posting are all **off**, unfinished sends are cancelled, and everyone is signed out. Check Twilio for recent STOPs before you send anything. More in [Care and troubleshooting](../OPERATIONS.md#restoring).

## Passkeys

You sign in with a [passkey](14-glossary.md#passkey): Face ID, Touch ID or your computer's password, instead of a password you type. A passkey belongs to the device and the address you made it on.

The first time, you also need a setup code. Setup puts it in your browser for you. If you need it again, run `npm run cli -- admin setup-code`. It only works before anyone has registered.

### Add another passkey

Do this for a second device, such as your iPad, or as a spare.

1. Sign in.
2. Open **Settings**.
3. Find the **Sign-in** box. Type a name for the new passkey, such as "Kitchen iPad".
4. Press **Add a passkey** and follow what the device asks.

Now both devices can sign in.

### Replace a passkey

Say you got a new phone or computer.

1. Open Shoutfetti on the new device. If your passkeys sync (for example through iCloud Keychain or a password manager), it may sign in straight away.
2. If it does not, sign in on the old device, or choose **Lost your passkey?** on the new one and use a [recovery code](#recovery-codes).
3. Once you are signed in on the new device, open **Settings**, find the **Sign-in** box and **add a passkey** there, as above.
4. Sign out, then sign back in with the new passkey to prove it works.
5. In the **Sign-in** box, press **Remove** next to the old passkey, and confirm **Remove this passkey?**.

Always add the new one **before** you remove the old one. The **Remove** button stays greyed out while you have only one passkey.

### Remove a passkey

If a device is lost or sold, open **Settings**, find the passkey in the **Sign-in** box and press **Remove**. It can no longer sign in. You can also press **Sign out other devices**.

> **Careful.** Passkeys belong to your Shoutfetti address. If you change the address, your passkeys stop working. You will need a recovery code once, and then you add a new passkey. Pick an address and keep it.

## Recovery codes

[Recovery codes](14-glossary.md#recovery-code) let you back in if you lose every passkey. You get a set when you first sign in. Each one works **once**.

1. Print them, or save them in a password manager.
2. Keep them away from this computer.

### Using a recovery code

1. On the sign-in page, choose **Lost your passkey?**.
2. Enter one recovery code.
3. Create a new passkey. Other devices are signed out.

### Making new codes

In **Settings**, in the **Sign-in** box, press **New recovery codes**. The button shows how many you have left. The old codes stop working. Print the new ones straight away. They are shown only once.

### If you have no codes either

On the computer that runs Shoutfetti, in the Shoutfetti folder:

```sh
npm run cli -- admin recovery-code
```

That makes a new one.

## Other habits

- **Watch it from outside.** Shoutfetti cannot tell you its own computer is off. Point a free uptime monitor at `https://your-address/healthz`, which answers `ok`.
- **Back up before you update.**
- **Keep FileVault on.** The database is not encrypted by itself.
- **Moving to another computer?** Switch texting off on the old one and stop it first, then see [Care and troubleshooting](../OPERATIONS.md#moving-to-another-computer). Two running copies could both send.

For how your data is protected, see [Security](../../SECURITY.md).

Next: [Rules you must follow](11-rules.md).
