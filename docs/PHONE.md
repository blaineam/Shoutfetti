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

`{"max": 30, "v": 2}` asks for up to thirty texts (the most it will ever give; run the shortcut again for more). `v: 2` says the
shortcut can fetch a picture and attach it. The answer:

```json
{
  "texts": [{ "id": 12, "to": "+12025550101", "body": "Big news!" }],
  "pictures": [{ "id": 13, "to": "+12025550102", "body": "Look!", "picture": "https://address/hooks/phone/picture/<name>.jpg" }],
  "waitSeconds": 5, "reason": ""
}
```

The phone sends each, waiting `waitSeconds` between them (never fewer than 5). Replies and
confirmations come first, then the campaign. Each text is checked again here, at the moment it is
handed over, for consent, the stop list, sending hours, the daily limit and waves. A text with a picture is in `pictures`: the
phone fetches `picture` with its key (below) and sends it attached to the words, so there is no link and nothing needs a public
address. A shortcut that does not send `v: 2` gets no `pictures` list, and is given the picture as a link at the end of the body
instead, so an older shortcut never takes a text it cannot send. `reason` says why nothing was given, for example that texting is off.

### `GET /hooks/phone/picture/<name>`

The picture for a text in `pictures`. It needs the phone's key, answers `404 Not found` for a name that is not a stored, unexpired
picture, and is never cached. It is not the public `/m/` address.

### `/hooks/phone/done`

`{"id": 12, "ok": true}`, or `{"results": [{"id": 12, "ok": false, "error": "..."}]}`. Only a text that was
handed out and not yet reported on changes. A text never reported on within 30 minutes becomes
**unknown**, its send pauses, and it is never sent again by itself.

### `/hooks/phone/incoming`

`{"from": "+12025550101", "body": "STOP"}`. Handled exactly like a text received through Twilio:
STOP, HELP, JOIN and YES, the Inbox, and holds for messages that sound like a request to stop. The
phone's own clock is ignored. A reply with no usable sender number (an iMessage from an email address)
is not matched to anyone, and does not count as proof that replies work.

The phone's message automations fire on any text that merely contains a word like YES or STOP, so this also gets texts that are
none of Shoutfetti's business. A text from someone who is not a contact, has not been texted, is not on the stop list, and is not
a keyword on its own, is **not stored, shown or forwarded**. It still counts as proof that the automation reaches Shoutfetti. A text
that is the same as one just sent to that number (sending to your own number makes Messages show it as an arrival) is ignored
the same way.

## Through a Cloudflare Worker

With a Worker (`edge/phone.ts`), the phone's address is the Worker's, and the same four requests are served there, with the same
shapes, so the shortcut does not change. The computer hands the Worker the **approved** texts (the same batch hand-over as sending
through Twilio, with `channel: "phone"`), each reply or test as a batch of its own (numbered from `PHONE_LOOSE_BASE`, the outbox id added),
and the **fingerprint** (sha256) of the phone's key, never the key. The Worker then:

- gives texts to the phone inside the sending hours and under the daily limit, in waves; replies and tests do not wait for hours;
- marks a text the phone took and never reported **unknown** after 30 minutes, and pauses its batch;
- on a STOP: puts the number on the stop list, cancels what is queued for it, and queues one confirmation for the phone;
- on HELP: answers once a day; on anything else: keeps the message for the computer, which reads the queue like any other;
- wakes the phone by email (`Shoutfetti wake`) when texts are due and it has not come for 45 seconds, at most one in 10 minutes and six an hour.

The computer, when it connects, replays what the phone passed on (the Worker says whether it already answered a STOP or HELP, so it is
not answered twice), collects each text's result, and learns when the phone last came.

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
2. **Get Contents of URL**, `POST` to `address/hooks/phone/incoming`, header `Authorization: Bearer key`, JSON body `from` = the message's sender, `body` = its content. Run by hand these are empty, which Shoutfetti ignores.
3. **Get Contents of URL**, `POST` to `address/hooks/phone/next`, JSON `max` = 30 and `v` = 2. Read `texts`, `pictures` and `waitSeconds` from the answer. For each in `pictures`, **Get Contents of URL** `GET` its `picture` with the `Authorization` header, then **Send Message** with the words and that picture.
   **Repeat with each** text: **Send Message** (`body`, to `to`, **Show When Run** off); **Get Contents of URL**, `POST` to `address/hooks/phone/done` with `id` and `ok` = true; **Wait** `waitSeconds`.
