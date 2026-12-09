---
title: Encryption and unlocking
description: What encrypting your data protects, what it cannot, why scheduled posts wait when Shoutfetti is locked, and exactly what to do (passphrase, recovery key, unlocking, backups, losing both).
---

# Encryption and unlocking

Shoutfetti can encrypt everything it keeps, so that someone who copies the whole disk, the data folder, a Docker volume or a backup cannot read your contacts, messages, inbox, chats, flyers, photos or videos without a secret that is **not stored on that disk**.

This page says plainly what that does and does not do. Read the section on locking before you turn it on: it changes how Shoutfetti restarts.

## What you need to do

1. Open **Settings › Data protection** (a new install asks the first time you open it).
2. Choose a **passphrase**: at least 12 characters. Four or five ordinary words in a row that you will remember is a good one. It is the only thing between a thief and your data, so do not reuse one.
3. Shoutfetti shows a **recovery key** once. Print it or write it down and keep it **away from this computer** (a safe, a password manager on another device). Tick the box only when you have.
4. Wait while it encrypts and checks everything. Leave the page open.

**If you lose both the passphrase and the recovery key, your data is gone for good.** Nobody, including us, can get it back. A key file (below) is a third way in.

## What "locked" means, and what it costs

The secret that opens your data is never written to the disk, so Shoutfetti **cannot open its own data by itself**. After every restart (a power cut, an update, a NAS reboot) it starts **locked**:

- Nothing is readable and nothing is served. The address shows an unlock page instead.
- **Scheduled posts, texts and emails cannot go out** until you unlock, because sending them needs your data and the saved logins. This is the cost of keeping the key off the disk, and there is no way around it.
- Facebook already holds posts it was given ahead of time, so those still go out. Anything Shoutfetti has to send itself (Instagram, X, YouTube and so on) waits.
- A post whose time passes while locked is **not sent late**. Once you unlock it shows under **Missed**, with the usual email, so you can move it to the next open time.
- A text or a sign-up that arrives while locked cannot be taken in. Your public pages and the carrier's webhook are told to try again later. If you use a Cloudflare Worker, it holds what arrives and Shoutfetti reads it after you unlock.

To unlock: open Shoutfetti's address and enter the passphrase. Or from a terminal on any computer that can reach it (over your tailnet, for example):

```sh
npm run cli -- unlock --url https://shoutfetti.example.com
```

It asks for the passphrase without showing it. Use `--recovery` for the recovery key or `--key-file path` for a key file.

### Hearing about it

A locked Shoutfetti cannot read its own settings, so it cannot use the email settings you saved inside it. To be told that it restarted locked, and again when something is overdue, give it a place to send a message **through the environment** (never a file in the data folder):

| Setting | What it does |
|---|---|
| `SHOUTFETTI_NOTICE_URL` | an address that is sent a plain-text message when Shoutfetti restarts locked, and again every six hours while something is overdue. Works with [ntfy](https://ntfy.sh), most phone-push services and webhooks. |
| `SHOUTFETTI_NOTICE_SMTP`, `SHOUTFETTI_NOTICE_TO` | the same message by email, for example `smtps://user:password@mail.example.com:465` |

Beside the keys, `keystore.json` keeps one number so this can work: the time the next scheduled item is due. It reveals when something is due, nothing else.

### Unlock at start (opt in)

If waiting for you is not acceptable, you can have the secret supplied from outside the data folder, so Shoutfetti unlocks itself on every start:

- `SHOUTFETTI_PASSPHRASE_FILE`: the path of a file holding the passphrase (a Docker secret, or a file on a different disk).
- `SHOUTFETTI_PASSPHRASE`: the passphrase itself, from your orchestrator's secret store.
- `SHOUTFETTI_KEYFILE`: the path of a key file.

**This is weaker, and by how much depends on where the secret lives.** If it sits on the same machine as the data (in the compose file, beside the volume, on the same NAS), then someone who copies the whole machine has the lock and the key together, and the encryption protects you only from a copy of the disk alone (a stolen drive, a discarded drive, a backup that left the building). It is no help against someone who takes the whole NAS. If the secret comes from a different machine, it is much stronger. Never put it in a file inside the data folder, and never commit it to the compose file in this project.

### Locking by itself

Under **Settings › Data protection** you can have Shoutfetti lock after it has gone unused for a while, or press **Lock now**. Locking stops everything that reads data, so scheduled sending stops with it. The default is never.

## One tap with your passkey

You do not have to type the passphrase day to day. In **Settings › Data protection › Unlock with a passkey**, add the passkey you already use to sign in. After that the lock page has a single button: tap it, approve with Touch ID (or your phone), and the data opens **and** you are signed in. It works from a phone too, because passkeys sync through iCloud Keychain or Google Password Manager.

- It uses the WebAuthn PRF extension: the passkey produces a secret that only it can produce, and that secret opens its own slot in `keystore.json`. Nothing that opens the data is stored. Shoutfetti sees the secret for the instant it unlocks and then forgets it.
- Add every passkey you use, on each device. Each one opens the data on its own. Removing a passkey removes its slot.
- Not every browser or security key supports PRF. If yours does not, the page says so and you use the passphrase. The passphrase and the recovery key never stop working, so losing every passkey costs you only a trip to the recovery key.
- It stays unlocked while the app runs. Closing the browser or switching device does not lock it: the unlock is held by the server, not the browser. A restart or auto-lock locks it again, and one tap opens it.
- The passkey is bound to the address it was made for. Use the same address (for example `https://shoutfetti.fort.wemiller.com`) to unlock. The tailnet address is a different origin and would need its own passkey and HTTPS.
- **Scheduled posts need nothing more.** While unlocked the publisher keeps going with no prompts. After a reboot it waits for your tap. Posts that come due meanwhile are held as missed, and you get the notice if you set one up.
- The tradeoff, stated plainly: a passkey is convenient because it never has to be remembered, and a stolen, unlocked phone that is signed in to Touch ID could unlock the data. That is the same exposure as signing in to the app with it today. If you want stricter, remove the passkey slots and unlock only with the passphrase.

## What is protected

- The whole database: contacts, consent history, messages and inbox, chats, flyers, photos, fonts, drafts, scheduled posts, settings, the audit log, saved logins. The database file, its write-ahead log and its journal are encrypted page by page (SQLite3 Multiple Ciphers, ChaCha20-Poly1305), so searching and sorting work as before and any change to the file is detected.
- Social pictures and videos, in files of their own, encrypted in 64 KiB pieces. Videos still play and skip ahead, because only the pieces needed are opened.
- Backups, and move files (those were already sealed with their own passphrase).
- Temporary copies. A tool that needs a real file (to turn a GIF into a video, to upload) gets a short-lived copy in memory (Docker: a `tmpfs` at `/scratch`) that is overwritten and removed afterwards, and when Shoutfetti locks.
- The keys that used to be files (`secrets.key`, `backup.key`, `edge.key`) now live inside the encrypted database. A copy of the disk no longer holds a key beside the lock.

## What is not protected

- **Anything in memory while unlocked.** While Shoutfetti is open its data and keys are in memory. Someone who can run programs on that machine, read its memory, or copy a running virtual machine can read them. If the computer swaps memory to disk or hibernates, parts can reach the disk.
- **Anyone you let in.** A signed-in browser or a token sees what Shoutfetti shows.
- **What you already sent out.** Texts and emails are in your carrier's, Twilio's and your mail provider's systems. Posts are on the networks. SmartPost, Cloudflare and anyone else you connected have their own copies, under their own rules.
- **Some details around the data.** File names and sizes, the number of social files, modification times, the address and port in `config.json`, and the two settings and one timestamp in `keystore.json`. Server logs (`docker logs`) are not in the data folder; Shoutfetti does not write message contents to them, but an error from a provider can include a phone number.
- **Old plaintext that was there before.** When you first turn it on, Shoutfetti overwrites the old files before deleting them, but **on a journaling or copy-on-write filesystem (Btrfs on many NAS, ZFS, APFS) the old blocks can stay on the disk until something reuses them**, and snapshots or versioned backups taken before encryption still hold the plaintext. After turning encryption on, delete old snapshots, old copies of the data folder and old backups made before the change, and let Hyper Backup, Time Machine and the like age out.
- **A weak passphrase.** The key is derived with Argon2id (128 MiB, 4 passes), which makes each guess slow, but a short or common passphrase can still be guessed. The strength is yours to choose.

## Turning it on for an install that is already running

Shoutfetti makes a plain-text copy of nothing: it builds an encrypted copy of the database next to the old one, **reads every row back and compares**, encrypts each social file next to its original and reads it back, and only then overwrites the old files. A journal records the step. If the power fails part way, the next start asks for the passphrase and carries on; nothing is lost and nothing is half-done.

Before you start, take your own copy of the data folder and keep it somewhere you control until you have checked everything. That copy is plain text, so store and then delete it with care.

## Backups and recovery

- Backups are encrypted copies of the database together with the lock that opens them. **They are opened with your passphrase or recovery key. There is no backup key file.** Keep your recovery key safe; copying the `backups` folder elsewhere is safe because it is ciphertext.
- The social library (`social-media`) is not in backups. A copy of that folder is ciphertext and opens with the same key, so restore it next to the matching database.
- On a new computer with an empty data folder: `npm run cli -- admin restore backup.sfbackup --apply` asks for the passphrase (or `--recovery`) and brings the data across, then start Shoutfetti and unlock it.
- On the same install, `admin restore` works while the server is stopped and asks for the passphrase.
- Forgotten passphrase, recovery key kept: unlock with the recovery key, then set a new passphrase under **Settings › Data protection**.
- Changing the passphrase, or making a new recovery key, only re-wraps the key. It is instant however much data there is.

## For the technically curious

A random 256-bit data key (DEK) encrypts everything. The DEK is stored only wrapped (AES-256-GCM) by a key from your passphrase (Argon2id), another from the recovery key, and optionally another from a key file, in `keystore.json`. Separate keys for the database, the files and the saved logins are derived from the DEK with HKDF. Each file has its own random salt, so no nonce repeats under one key. Source: `src/server/vault/`.
