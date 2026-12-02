# Sending from your own iPhone: reference

> **Not tried on a real iPhone.** Tested on the computer against a stand-in for the phone. The
> [step-by-step guide](guide/18-send-from-iphone.md) is the place to start.

Shoutfetti cannot push a text to an iPhone, and Apple lets no program send one. So the phone comes
and asks. A shortcut in the iPhone's Shortcuts app makes three kinds of request to your public
address, each with the phone's key in an `Authorization: Bearer sfp_...` header.

## The setup code

**Connect my iPhone** shows `https://your-address|sfp_...` once. Shoutfetti keeps only a SHA-256
fingerprint, compared in constant time, so the key cannot be read back. Making a new code replaces
the old one, and **Disconnect** removes it. Connecting or changing it needs a passkey sign-in, never an
API token.

The shortcut file (`/shortcut/Shoutfetti.shortcut`, built by `node scripts/make-shortcut.ts`) holds
no address or key, so one signed file works for every installation. It asks for the setup code on import.

## The requests

All are `POST` with a JSON body, at most 64 KB, and at most 120 a minute. A wrong or missing key gets
`401 Not accepted`, whatever is wrong.

### `/hooks/phone/next`

`{"max": 10}` asks for up to ten texts (the most it will ever give). The answer:

```json
{ "texts": [{ "id": 12, "to": "+12025550101", "body": "Big news!" }], "waitSeconds": 5, "reason": "" }
```

The phone sends each, waiting `waitSeconds` between them (never fewer than 5). Replies and
confirmations come first, then the campaign. Each text is checked again here, at the moment it is
handed over, for consent, the stop list, sending hours, the daily limit and waves. A picture goes
at the end of the body as a link. `reason` says why nothing was given, for example that texting is off.

### `/hooks/phone/done`

`{"id": 12, "ok": true}`, or `{"results": [{"id": 12, "ok": false, "error": "..."}]}`. Only a text that was
handed out and not yet reported on changes. A text never reported on within 30 minutes becomes
**unknown**, its send pauses, and it is never sent again by itself.

### `/hooks/phone/incoming`

`{"from": "+12025550101", "body": "STOP"}`. Handled exactly like a text received through Twilio:
STOP, HELP, JOIN and YES, the Inbox, and holds for messages that sound like a request to stop. The
phone's own clock is ignored. A reply with no usable sender number (an iMessage from an email address)
is not matched to anyone, and does not count as proof that replies work.

## What changes in this mode

- Shoutfetti answers STOP, START and HELP itself, because nothing else does.
- Replies are not forwarded to your cell, and the automatic "text me directly" note is off: the
  customer already wrote to your phone.
- Sending from a Cloudflare Worker is off: there is no phone in the Worker to send from.
- Switching on needs the phone to have checked in **and** to have passed on a real reply.
- Changing between Twilio and the phone needs real texting switched off first.

## Building the shortcut by hand

If the signed file will not install, make a shortcut with these steps. The **Message** automation
passes the incoming message as the shortcut's input.

1. **Text**: your setup code. **Split Text** at `|`. Take the **First Item** (address) and **Last Item** (key).
2. **If** Shortcut Input has any value: **Get Contents of URL**, `POST` to `address/hooks/phone/incoming`, header `Authorization: Bearer key`, JSON body `from` = the message's sender, `body` = its content. **End If**.
3. **Repeat 5 times**: **Get Contents of URL**, `POST` to `address/hooks/phone/next`, JSON `max` = 10. Read `texts` and `waitSeconds` from the answer.
   **Repeat with each** text: **Send Message** (`body`, to `to`, **Show When Run** off); **Get Contents of URL**, `POST` to `address/hooks/phone/done` with `id` and `ok` = true; **Wait** `waitSeconds`.
   **If** there were no texts: **Stop this shortcut**.
