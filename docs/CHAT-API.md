# Live chat and sign-up API

For the person adding Shoutfetti's chat to a website, or sending newsletter sign-ups from a website's own server or edge function. If you only want to use the chat, read the [Live chat guide](guide/25-live-chat.md).

Two things are described here:

1. [The chat widget](#the-chat-widget): one script tag.
2. [The newsletter sign-up API](#newsletter-sign-up-api): one call, with a token, from a server.

Replace `https://your-address` with your Shoutfetti public address, the one Shoutfetti shows under **Chat**, **Websites and rules**.

## The chat widget

### Add it to a website

1. In Shoutfetti, open **Chat**, then **Websites and rules**, and **add the website**: a name, and the address its pages are on, such as `https://www.example.com`. Use `https://*.example.com` for every subdomain. Only pages on these addresses can use the chat.
2. Copy the snippet Shoutfetti shows, and put it on every page where the chat should appear, just before the closing `</body>` tag:

```html
<script src="https://your-address/chat/widget.js" data-key="pk_XXXXXXXXXXXXXXXXXXXX" async></script>
```

`data-key` is the website's **public key**. It is not a secret: it is in the page. What it allows is limited by the addresses you listed, and to starting and carrying on a conversation.

### Options

Add these attributes to the script tag. All are optional.

| Attribute | Values | Does |
|---|---|---|
| `data-lang` | `en`, `de`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR`, `zh-Hans` | The language, if not the page's `lang` or the visitor's browser language |
| `data-theme` | `auto` (default), `light`, `dark` | `auto` follows the visitor's device |
| `data-position` | `right` (default), `left` | Which corner |
| `data-color` | `#rrggbb` | The button and header color. The text on it is chosen to be readable. Without it, the color set for the website in Shoutfetti is used |
| `data-open` | present or absent | Opens the chat as the page loads |

### What it does

- **One script, one address.** The widget talks only to the address it was loaded from. It makes no request to any other site, loads no font or image from anywhere, and sets no cookies. It remembers an open conversation in the page's own browser storage.
- **Accessible.** The button and the chat window have names for screen readers, each message says who wrote it, a reply is announced even while the chat is shut, focus moves to the message box after the first message, everything works with the keyboard (Escape closes the chat, Tab stays inside it), targets are at least 44 pixels, and it follows the device's light or dark setting, its reduced-motion setting and high-contrast mode.
- **Mobile.** On a narrow screen, or a phone turned on its side, the chat fills the screen, and keeps clear of the notch, the rounded corners and the home bar.
- **Nine languages.** The wording is inside the script.
- **While you are there**, the visitor can write at once, and your reply appears as you send it.
- **While you are away**, the visitor is asked for a message and an email address, and the message is kept for you to read later. You are *away* when you press **Mark me away**, when it is outside your opening hours, or when no signed-in Shoutfetti window is open.
- **If your computer is off** and your public address is on a Cloudflare Worker (see [Public pages on Cloudflare](guide/03-public-pages-cloudflare.md)), the Worker still serves the widget and keeps left messages until the computer is back. With only a tunnel and the computer off, the widget cannot reach Shoutfetti and **shows nothing** instead of something broken.
- **Email.** A visitor may give an email address so you can reply. It does **not** make them a contact. If they also tick *Also email me news and offers*, they get the usual email with a confirm button, and only when they press it do they become a contact, with the words they saw recorded in their consent history. It never opts anyone in to texts.

### If the website sets a Content-Security-Policy

Allow the script and its requests:

```
script-src https://your-address; connect-src https://your-address
```

### Limits and protection

| What | Limit |
|---|---|
| A message | 2,000 characters; a request 16 KB |
| Messages in one conversation | 300 |
| New conversations from one visitor | 5 an hour |
| New conversations for one website | 200 a day |
| Links in a first message | 2 |
| Requests from one address | 20 a minute to start, 60 a minute to send, 120 a minute to poll |

A hidden box catches robots: they are told it worked, and nothing is kept. Under **Refuse messages** you can block an email address, a whole email domain, or a word, and from any conversation you can **Block** the visitor. Visitors are remembered only as a salted hash that cannot be turned back into an address. Conversations are deleted after the number of days set for the website (90 unless you change it; 0 keeps them), and you can delete any conversation by hand, with every message in it.

### The widget's own API

You do not need this unless you write your own chat window. It is what the widget calls. Every request must come from a browser page on a listed address (the `Origin` header), and answers carry that address in `Access-Control-Allow-Origin`.

| Call | Does |
|---|---|
| `GET /chat/widget.js` | The script |
| `GET /chat/api/config?key=…` | `{"enabled":true,"online":true,"business":"…"}`, or `{"enabled":false}` |
| `POST /chat/api/start` | Body: `key`, `message`, `name`, `email`, `news` (true to ask for news), `lang`, `page`, `offline`, and `website` (the honeypot, leave empty). Answers `{"id":…,"secret":"…","kind":"chat"|"message"}`. Keep the secret: it is the visitor's proof that the conversation is theirs, and is never shown again |
| `POST /chat/api/send` | Body: `key`, `id`, `secret`, `message` |
| `GET /chat/api/poll?key=…&id=…&secret=…&after=<last message id>&wait=20` | Waits up to `wait` seconds (at most 25) for news, then answers `{"messages":[{"id","sender":"visitor"|"owner","body","at"}],"status","online"}` |

Errors are `{"error":"…"}`, worded in the visitor's language.

## Newsletter sign-up API

A website's own server (for example its edge function) can send newsletter sign-ups to Shoutfetti, so they land in the right list **with proof of consent**.

**It never opts anyone in by itself.** Shoutfetti records what the person was shown and agreed to, and emails them a confirmation link. Only when they press it do they become a contact who may be emailed. This is the same rule as the sign-up form: see [Contacts and consent](guide/05-contacts-and-consent.md).

### The token

In Shoutfetti open **Settings**, **Command-line tokens**, tick only **Newsletter sign-ups only**, and create it. Copy it into the website's server as a secret. It cannot read or change anything else. Do not put it in a web page.

### Send a sign-up

```sh
curl -X POST https://your-address/api/public/newsletter \
  -H "Authorization: Bearer $SHOUTFETTI_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "person@example.com",
    "consent": true,
    "consentText": "Yes, email me news and offers from Example Shop. I can unsubscribe at any time.",
    "consentedAt": "2027-03-01T12:00:00Z",
    "source": "https://www.example.com/newsletter",
    "list": "Spring list",
    "tags": ["Website"],
    "firstName": "Pat",
    "language": "en",
    "ip": "203.0.113.5",
    "userAgent": "Mozilla/5.0 …"
  }'
```

| Field | | |
|---|---|---|
| `email` | required | The address to confirm |
| `consent` | required | Must be `true`: the person ticked the box or pressed the button |
| `consentText` | required | The **exact words** shown next to the box, kept as the wording of their consent. 5 to 2,000 characters |
| `consentedAt` | optional | When they agreed (date and time, within the last 7 days). Default: now |
| `source` | optional | Where they signed up, usually the page address. Kept in the consent history. Default: the token's name |
| `list` | optional | The list, as a tag, so you can send to it later |
| `tags` | optional | More tags, as a list or comma-separated. At most 5 tags in all. With none, the tag **Newsletter** is used |
| `firstName`, `lastName`, `language` | optional | Filled in on the contact, only where blank. `language` is one of the nine codes |
| `ip`, `userAgent` | optional | Kept with the consent record as evidence |

The answer is always `{"ok":true}`, whoever is already on the list, unsubscribed or over the limit, so a form cannot be used to find out who is a customer. **Show the visitor the same thank-you every time**, such as "Check your email to confirm." Errors (a missing field, a bad token) are `{"error":"…"}` with status 400, 401 or 403.

Rules Shoutfetti applies:

- Someone who **unsubscribed** is not emailed again because of a form. Nothing is asked of them.
- Someone already subscribed gets nothing new.
- One address is asked at most once a day and three times a month.
- Up to 1,000 sign-ups a day through this call.
- With email not yet switched on in Shoutfetti, the request is kept but no confirmation is sent. Switch email on under **Inbox**, **Email**.
- When they press the confirm link, their consent history shows the source `website sign-up + confirmation link`, your `consentText` as the wording, and as evidence the time they pressed the button, the page, the time they agreed, and the address and browser if you sent them. The tags are added to the contact.

Calls are limited to 120 a minute for each token.

### From a website's server

A sign-up form's server code, with the token kept as a secret there:

```js
const res = await fetch('https://your-address/api/public/newsletter', {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.SHOUTFETTI_TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email, consent: true, consentText: 'Yes, email me news from Example Shop.',
    source: 'https://www.example.com/newsletter', list: 'Spring list',
  }),
});
// Always show the same thank-you when res.ok, and log anything else for yourself.
if (!res.ok) console.error('Sign-up refused', res.status, await res.json());
```

| Answer | Meaning |
|---|---|
| 200 `{"ok":true}` | Taken. Whether a link was sent, or nothing was needed, is not said |
| 400 | Something is missing or wrong, and the message says what (`email`, `consent`, `consentText`, `consentedAt`, too many tags) |
| 401 | The token is wrong, or was deleted |
| 403 | The token is not a sign-up token, or the call came from a web page instead of a server |
| 429 | More than 120 calls a minute with this token |
