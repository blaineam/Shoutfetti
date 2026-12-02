---
title: Troubleshooting
description: What you see, what it probably means, and what to do, for setup, texting, email, social posts and flyers.
---

# Troubleshooting

Find what you see in the left column. If nothing fits, check [Care and troubleshooting](../OPERATIONS.md#troubleshooting) and the [FAQ](13-faq.md).

The server log never contains phone numbers or message text. It does contain the first-time setup code and file paths.

## Starting and signing in

| What you see | What it probably is, and what to do |
|---|---|
| `Unknown host. Check SHOUTFETTI_ORIGIN.` | The address you typed is not the one Shoutfetti expects. Open it at your real address |
| A passkey will not work on `127.0.0.1` | Use `localhost` or your own address instead |
| Passkeys stopped after the address changed | Passkeys belong to the old address. Use a [recovery code](10-keeping-it-safe.md#recovery-codes) |
| `The web app is not built yet` | Run `npm run build` |
| `Port 8787 is already in use` | Another copy is running. Stop it, or set `SHOUTFETTI_PORT` |
| `Shoutfetti is already running with this data` | Stop the other copy. The lock clears itself after a crash |
| The Mac installer refuses the folder | Move it out of Documents, Desktop, Downloads and iCloud |
| `config.json is damaged` | Run `npm run setup` again, or delete that file to go back to this computer only |
| Locked out, no recovery codes | On the Shoutfetti computer, run `npm run cli -- admin recovery-code` |

## Cloudflare and public pages

| What you see | What it probably is, and what to do |
|---|---|
| Setup says Cloudflare would not point the address | That name already has a record. Use another name, or remove the record in Cloudflare if nothing uses it |
| Your web address does not answer (tunnel) | Check the tunnel is running. When it starts by itself, its log is `~/Library/Logs/Shoutfetti/tunnel.log` |
| The app says the Worker and app disagree | Run `npm run setup` again to update the Worker |
| Sending is paused and the log mentions the Worker | Your computer could not reach the Worker. Check your internet. Sending resumes when it can |

## Texting

| What you see | What it probably is, and what to do |
|---|---|
| Banner: `Nothing is being sent. Twilio could not be reached` | An internet or Twilio problem. It retries by itself |
| Banner: `Check the account sign-in` | Enter the Auth Token again and test the connection |
| The form says "not open yet" | Texting is not switched on yet. See [Switch texting on](04-register-twilio.md#step-9-switch-texting-on) |
| A send says `Waiting for sending hours` | Working as intended. Check your hours and time zones |
| A send says `Needs your OK` | It missed its time. Press **Send now**, or cancel |
| A send is paused with **unclear** messages | Open it in History. Check Twilio's logs, then choose for each |
| Replies do not arrive | In Twilio, check the address and that the method is POST. Press **Connect incoming texts** again. Missed texts are picked up within about 10 minutes |
| Webhooks answer 403 | The address in Twilio must exactly match your public address. Check you used the primary Auth Token |
| Pictures do not arrive | Check History for errors, and that your number can send picture messages |
| People get two STOP replies | Set **Who answers STOP and HELP?** to Twilio |
| Forwards do not reach you | Did your phone ever text STOP to the business number? Text JOIN from it |

## Email

| What you see | What it probably is, and what to do |
|---|---|
| `No email is being sent. The mailbox could not be checked` | Check the IMAP details, or your provider's app-password rules |
| Amazon SES reports answer 403 | Check the topic ARN matches exactly. See the [SNS note](../EMAIL.md#first-live-test) |
| Email lands in spam | Check SPF, DKIM and DMARC for your domain, and how good your list is |

## Social posts

| What you see | What it probably is, and what to do |
|---|---|
| A post stays **Waiting to send** | Open it for the reason. Shoutfetti waits when SmartPost is busy or the token is refused |
| `SmartPost refused the token` | Make a new token in SmartPost and enter it under **Social**, **Accounts** |
| `Reconnect in SmartPost` on an account | Reconnect it in SmartPost, then press **Check again** |
| `This file is missing. Add it again.` | The `social-media` folder was not copied. Add the file again |
| A video will not play in a preview | Your browser may not support the format. This does not mean a network will refuse it |
| A post says **Unclear** | Look in SmartPost before choosing. See [Unclear posts](08-social-and-calendar.md#unclear-posts) |

## Flyers

| What you see | What it probably is, and what to do |
|---|---|
| Squares, or "cannot draw" | That character is in none of the fonts. Emoji are not supported. Remove it |
| A red box says text does not fit | Shorten the words or make the box bigger |
| Part of the app is in English | Run `npm run i18n` to see what is missing, then rebuild |

## Still stuck?

1. Write down exactly what you saw, and what you pressed.
2. Look at **History** and **Inbox**.
3. Open an issue on [GitHub](https://github.com/blaineam/Shoutfetti/issues). Do not paste your Auth Token, backup key or recovery codes.

For security problems, do not open a public issue. See [Security](../../SECURITY.md).
