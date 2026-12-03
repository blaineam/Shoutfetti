# The Haven agent: what Shoutfetti needs from Haven

Shoutfetti can publish to your **Haven circles** on a schedule. Haven has no server that can be posted to: by design, every
post comes from one of **your own devices**, sealed to the circle's current key (see Haven's `docs/SCHEDULED-MESSAGES.md` and
`docs/MULTI-DEVICE.md`). So Shoutfetti does not talk to a Haven service. It talks to a small program, the **Haven agent**, that
runs as one of your own Haven devices and posts when told to.

> **The agent now exists**, in Haven's own repository (`core/haven-agent`, with its own `docs/HAVEN-AGENT.md` on how to link and run
> it). This page is the contract Shoutfetti is written and tested against. It was checked against the real agent on a throwaway
> account: a post whose answer was lost reached the account exactly once, and 20 keyed posts sent while the agent was killed 14
> times arrived 20 times, with no duplicates. **Not yet tried** with a real relay behind a tunnel or TLS front, on Linux, or with a
> picture opened on a second device. The agent keeps its device key in a locked-down data folder, not the operating system's keyring.

## What the agent is

- A linked, **seedless** device of your Haven account (it never holds the master seed), enrolled with Haven's normal pairing, with a
  persistent store of its own.
- Always on, like the Mac that Haven already treats as the usual always-on device.
- It posts **as you**, from that device, to circles you are in. It reads nothing from Shoutfetti except what is sent to it.

## The interface (version 1)

All requests carry `Authorization: Bearer <token>`. The token is made in the agent, shown once, and entered in Shoutfetti. The
agent answers over **https**, or over **http on a loopback address only** (use `tailscale serve` or a tunnel to reach it from
another machine). Shoutfetti refuses any other plain `http://` address, so the token is never sent in the clear.

### `GET /v1/hello`

```json
{ "agent": "haven-agent", "api": 1, "device": "Shoutfetti on the NAS", "account": "ab12cd34" }
```

`api` must be `1`. `device` is the name shown in Haven's device list.

### `GET /v1/circles`

```json
{ "circles": [{ "id": "default", "name": "Family", "members": 5 }, { "id": "c-7f3a", "name": "Shop regulars", "members": 41 }] }
```

Only circles this device can post to. Direct-message circles are never listed. `id` is stable.

### `POST /v1/circles/{id}/posts`

Header `Idempotency-Key: shoutfetti-<post>-<account>` (required). Body is either

- JSON: `{ "text": "Fresh bread today!" }`, or
- `multipart/form-data` with a `text` field and **one** `media` file (`image/jpeg`, `image/png`, or `video/mp4`).

Answer `201` for a new post, `200` when the key was already used:

```json
{ "id": "message-id", "created": true }
```

**The key is the safety.** The agent must remember every key for at least 30 days. A second request with the same key must
return the first result with `"created": false` and must **never** make a second post. That is what lets Shoutfetti try again
after a lost answer, which it does for any answer that is not clear.

Errors, each with a JSON body `{ "error": "<code>", "message": "<words for a person>" }`:

| Status | `error` | Meaning | Shoutfetti does |
|---|---|---|---|
| 401, 403 | `token` | the token is wrong or was revoked | stops, asks to connect again |
| 404 | `no_circle` | no such circle, or the device left it | fails that circle |
| 409 | `not_member` | not allowed to post there | fails that circle |
| 413 | `too_large` | text over 10,000 characters, a picture over 25 MiB, a video over 128 MiB, or a JSON body over 64 KiB | fails that circle |
| 429 | `busy` | too many requests, or an upload already being received (`Retry-After` seconds) | waits |
| 503 | `offline` | the agent cannot reach the circle's relays, or the device is not linked or not running yet (`Retry-After: 60`) | waits and tries again |
| 400 | `key`, `bad_request`, `bad_media`, `empty` | a malformed request: no or bad `Idempotency-Key`, a body that cannot be read, a file type other than the three above, or nothing to post. Nothing was posted. | fails that circle |
| 422 | `key_reused` | that key was already used for a *different* post. Nothing was posted, and the first post's id is never returned. | fails that circle |
| 5xx, no answer | | unclear | tries again with the same key |

Shoutfetti treats any other 4xx the same way as 400: the circle fails, with the agent's message shown, and nothing is retried.

## What Shoutfetti does with it

- At the scheduled time, for each chosen circle, one request with a key made from the post and the circle. A post with words
  only can go to many circles. A post with a picture or video can go to **one** circle, because Haven seals media to one circle's key.
- A time that passed while Shoutfetti was off is **not** posted late.
- Shoutfetti never stores your Haven keys. It stores the agent's address and token, encrypted.
