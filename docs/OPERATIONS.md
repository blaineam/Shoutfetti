# Care and troubleshooting

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers backups, passkeys and recovery codes in plain words, one short step at a time: [this part](guide/10-keeping-it-safe.md). This page is the full reference.

## Regular checks

- Look at **Inbox** and **History**.
- Check that **Settings > Backups** shows a recent backup.
- **Watch it from outside.** Shoutfetti cannot tell you its own computer is off. Point a free or
  paid uptime monitor at `https://your-address/healthz`, which answers `ok`. This shows that the
  app and tunnel answer, not that texting works.

## Backups

A backup is made daily while the server runs, encrypted, and the newest 30 are kept. It includes
contacts, consent, messages, flyers, photos, fonts and social posts, but **not the social picture
and video library**. `admin backup` or **Back up now** makes one
at once. Photos and fonts are copied into every backup (200 MB of uploads at most).

**Encrypted installs** (see [the guide](guide/30-encryption.md)): backups are the encrypted database plus the keystore that opens it. They need your passphrase or recovery key and there is no `backup.key`. The paragraph and table below describe an install that is not encrypted.

Two key files live in the data folder:

| File | Opens | If lost |
|---|---|---|
| `backup.key` | backups | **backups are useless.** Keep a copy elsewhere. |
| `secrets.key` | the saved Twilio token, mail passwords and SmartPost token | enter them again under Inbox and Social |

Backups in the same disk as the data do not survive that disk failing. Set `SHOUTFETTI_BACKUPS` to
another drive or a synced folder. Never put `backup.key` in the same place as the backups.

A deleted contact stays in older backups until they rotate out.

### Pictures and video for social posts

They are in the `social-media` folder in the data folder (`~/.shoutfetti` unless changed). They
are large, so Shoutfetti does not back them up. To keep them, copy that folder with your usual
file backup, or keep your original files. After moving or restoring, copy the folder back, or add
the files again: adding the same file repairs its entry.

## Restoring

**Encrypted install:** stop the server, then `npm run cli -- admin restore file.sfbackup --apply`. It asks for the passphrase (or `--recovery`). On a new computer with an empty data folder the same command installs the keystore and database from the backup; start Shoutfetti and unlock it with the passphrase you had.

1. Stop the server: `npm run stop`, or Control-C in its window.
2. Check the backup, which changes nothing:

   ```sh
   npm run cli -- admin restore /path/to/file.sfbackup
   ```

3. Restore:

   ```sh
   npm run cli -- admin restore /path/to/file.sfbackup --apply
   ```

   On a new computer add `--key-file /path/to/your/saved/backup.key`.
4. Start again with `npm start`.

With Docker:

```sh
docker compose stop shoutfetti
docker compose run --rm shoutfetti node bin/shoutfetti.js admin restore /data/backups/FILE.sfbackup --apply
docker compose start shoutfetti
```

**After a restore:**

- Opt-outs made since the backup are kept, **if the current data could be read**. If it was missing
  or damaged, check Twilio for recent STOPs before sending.
- Real texting, email and social posting are **off**, unfinished sends are cancelled, and sign-ins
  and tokens are ended.
- Social posts that were not yet with SmartPost are cancelled. Check SmartPost before scheduling one
  again: it may have been sent after the backup. Posts SmartPost already had still publish there.
- History does not know about texts sent after the backup. Check Twilio before sending a recent
  message again, or people may get it twice.
- Contacts deleted since the backup come back. Delete them again.
- On a new computer, enter the Twilio token again and test the connection.

The data that was replaced is left beside the new database, **not encrypted**. Delete it once you
are happy.

## Locked after a restart (encrypted installs)

An encrypted Shoutfetti starts **locked** and waits for the passphrase. Scheduled posts, texts and email do not go out until it is unlocked. To unlock, open its address, or run `npm run cli -- unlock --url <address>` from any computer that can reach it. To be told about it, set `SHOUTFETTI_NOTICE_URL` (or `SHOUTFETTI_NOTICE_SMTP` and `SHOUTFETTI_NOTICE_TO`) in the container's environment. To unlock automatically, supply `SHOUTFETTI_PASSPHRASE_FILE`, `SHOUTFETTI_PASSPHRASE` or `SHOUTFETTI_KEYFILE` from outside the data folder; that is weaker if the secret is on the same machine (see the guide). Mount `/scratch` as `tmpfs` in Docker so decrypted temporary files stay in memory (the shipped `compose.yaml` does).

After turning encryption on, remove old plaintext: earlier copies of the data folder, backups made before, and filesystem snapshots (a journaling or copy-on-write filesystem such as Btrfs can keep old blocks until they are reused).

## Updating

Back up first. Replace the code, then:

```sh
npm install
npm run build
```

Restart. For the Mac service, run the installer's `--install` command again. For Docker:
`docker compose up -d --build`. The database upgrades itself, and older versions cannot open it
afterwards.

## Moving to another computer

Switch real texting off on the old computer first, then **stop it**. Two running copies could both
send. Then:

1. Make a backup (`npm run cli -- admin backup`) and copy the `.sfbackup` file and `backup.key`.
2. Copy the `social-media` folder from the data folder if you post pictures or video. It is not in
   backups.
3. If your public pages run on a [Cloudflare Worker](CLOUDFLARE.md), also copy `config.json` and
   `edge.key` from the data folder. Together they are the link to the Worker. Without them, run
   `npm run edge` on the new computer, which sets the Worker up again with a new key.
4. [Install](INSTALL.md) on the new computer, keep the same address so passkeys still work, and
   restore with `--key-file`. You enter the saved Twilio, mail and SmartPost tokens again.
5. If you reach Shoutfetti through a Cloudflare tunnel, **stop the old computer's tunnel before you
   start the new one.** Two connectors for one tunnel share the traffic, so half your visits would
   reach the old computer. Move the tunnel's connector with it: the tunnel token, or the tunnel's
   credentials file and `config.yml`.
6. Turn texting back on only after you have checked Twilio for recent STOP replies.

To move a NAS or home install to a small cloud server in one command, see [Moving to the cloud](CLOUD-MIGRATION.md).

The same steps move an install into Docker, for example on a NAS: the repository's `compose.yaml`
runs the app and a tunnel connector, with the data folder as a volume.

## Locked out

- **Lost passkey:** use a recovery code on the sign-in page.
- **No codes either:** on the server computer, `npm run cli -- admin recovery-code`.
- **No setup code:** `npm run cli -- admin setup-code` (only before anyone has registered).

## Troubleshooting

| What you see | Likely cause and fix |
|---|---|
| `Unknown host. Check SHOUTFETTI_ORIGIN.` | The address you typed differs from `SHOUTFETTI_ORIGIN`. |
| Passkey will not work on `127.0.0.1` | Use `localhost` or your domain. |
| Passkeys stopped after changing address | They belong to the old address. Use a recovery code. |
| `The web app is not built yet` | Run `npm run build`. |
| `Port 8787 is already in use` | Another copy is running, or set `SHOUTFETTI_PORT`. |
| `Shoutfetti is already running with this data` | Stop the other copy. The lock clears itself after a crash. |
| Mac installer refuses the folder | Move it out of Documents, Desktop, Downloads and iCloud. |
| Banner: `Nothing is being sent. Twilio could not be reached` | Internet or Twilio problem. It retries by itself. |
| Banner: `Check the account sign-in` | Re-enter the Auth Token and test the connection. |
| A send says `Waiting for sending hours` | Working as intended. Check your hours and time zones. |
| A send says `Needs your OK` | It missed its time. **Send now** or cancel. |
| A send is paused with **unclear** messages | Open it in History. Check Twilio's logs, then choose for each. |
| Replies do not arrive | Check the webhook address and method in Twilio, and that the tunnel is up. Missed texts are picked up within about 10 minutes while texting is on. |
| `npm run setup` says Cloudflare would not point the address | It already has a DNS record. Use another name, or remove the record in Cloudflare if nothing uses it. |
| Your web address does not answer | Check the tunnel is running; its log is `~/Library/Logs/Shoutfetti/tunnel.log` when it starts by itself. |
| `config.json is damaged` | Run `npm run setup` again, or delete that file to go back to this computer only. |
| Webhooks answer 403 | The address in Twilio must exactly match your public address. Check the Auth Token is the primary one. |
| Customers say pictures do not arrive | Check History for errors and that the number supports picture messages. |
| People get two STOP replies | Set **Who answers STOP and HELP?** to Twilio. |
| Forwards do not reach you | Did your phone ever text STOP to the business number? Text JOIN from it. |

| `No email is being sent. The mailbox could not be checked` | Check the IMAP details or the provider's app-password rules |
| Amazon SES reports answer 403 | Check the topic ARN matches exactly, and see the [SNS note](EMAIL.md#first-live-test) |
| Email lands in spam | Check SPF, DKIM and DMARC for your domain, and your list's quality |
| Squares or "cannot draw" on a flyer | That character is in none of the fonts; emoji are not supported |
| A post stays **Waiting to send** | Open it for the reason. Shoutfetti waits when SmartPost is busy or the token is refused. |
| `SmartPost refused the token` | Make a new token in SmartPost and enter it under **Social > Accounts**. |
| `Reconnect in SmartPost` on an account | Reconnect it in SmartPost, then press **Check again**. |
| `This file is missing. Add it again.` | The `social-media` folder was not copied. Add the file again. |
| A video will not play in a preview | Your browser may not support its format. This does not by itself mean a network will refuse it. |
| Part of the app is still in English | Run `npm run i18n` to see what is missing, then rebuild |

The server log never contains phone numbers or message text. It does contain the first-time setup
code and file paths.
