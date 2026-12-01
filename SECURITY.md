# Security and privacy

## What is protected, and how

- **Sign-in** uses passkeys only, with user verification. First setup needs a code printed by the
  server. Recovery codes work once. Sign-in attempts are rate-limited.
- **Sessions** use `HttpOnly`, `SameSite=Strict` cookies (also `Secure` on https), last 30 days and
  can be revoked. Changes require a request from the app's own address, and unexpected host names
  are refused.
- **Setup** passes the first-time code to your browser after the `#` in the address, which is not
  sent to the server, and the page removes it. It may remain in browser history; it works only
  until the first passkey exists. The setup command runs other programs without a shell, never
  replaces an existing DNS record, and writes its files readable only by you.
- **Connecting Twilio** needs your passkey. It changes only the chosen number's SMS webhook, after
  showing any address it would replace. A saved token is used only with its own account.
- **Command-line tokens** are stored as hashes, expire, can be revoked, and are limited to read,
  edit or send. They cannot opt anyone in, change settings or make tokens.
- **Twilio webhooks** must carry a valid signature for your account. The Twilio token is encrypted
  with a key kept outside the database, and sent only to Twilio's own address.
- **Email reports** are believed only if signed (Amazon SNS, SendGrid), or, when read from your
  mailbox, if they quote a tracking id sent to that address. The mailbox is opened read-only;
  mail-server passwords are encrypted. Amazon's certificate is fetched only from Amazon SNS host names.
- **SmartPost** connection and the on switch need a passkey. The token is encrypted, sent only to
  SmartPost's own API address, and never to the upload address it returns.
- **Social files** are accepted by their contents, not their names, and are served only to someone
  signed in or holding a token with read access.
- **Backups** are encrypted (AES-256-GCM).
- **Flyer uploads:** photos are decoded and re-saved, which removes location and camera details. SVG and
  unknown formats are refused. Flyer settings are rebuilt from checked values before drawing.
- **No analytics or telemetry.** Phone numbers and message text are kept out of the server log.

## What anyone on the internet can reach

| Address | Protection |
|---|---|
| `/join` | Rate limits, hidden robot trap, same answer for every number |
| `/terms`, `/privacy` | Public by design |
| `/m/<random>.jpg` | Unguessable name, expires after 3 days |
| `/hooks/twilio/*` | Twilio signature required |
| `/u/<token>` unsubscribe | Encrypted token; changes need a POST |
| `/c/<token>` email confirmation | Encrypted token, 7 days, once; needs a POST |
| `/hooks/ses`, `/hooks/sendgrid` | Provider signature required, and your own SNS topic or key |
| `/healthz` | Says only `ok` |
| Sign-in pages and API | Passkey, setup or recovery code, or token |

Flyer pictures can contain a customer's name. Anyone who has a picture's exact link can open it
until it expires. Forwarded customer pictures are published the same way so Twilio can fetch them.

## What is not protected

- **The live database and the social picture and video folder are not encrypted.** Use FileVault
  or disk encryption.
- SmartPost and the social networks receive what you post, including anything inside the files,
  such as a video's location details: social files are sent **unchanged**.
- Someone who controls the computer or your user account can read everything, including the keys.
- A tunnel provider such as Cloudflare handles your traffic and can technically see it.
- Twilio and phone carriers see messages and numbers.
- Replaced databases left after a restore are not encrypted.
- This project has **not had an independent security review.**

## Data you hold

Collect only what you use. Deleting a contact removes their record, consent history, and texts to
and from them in Shoutfetti. If they had opted out, their number or email stays on a do-not-contact
list. Copies remain in backups until they rotate out, in Twilio's records, and in texts already
forwarded to your phone. Pictures customers send are removed after 90 days.

## Reporting a problem

Please report security problems privately, not in a public issue: use
[Report a vulnerability](https://github.com/blaineam/Shoutfetti/security/advisories/new) on
GitHub. Do not include real customer data in a report.
