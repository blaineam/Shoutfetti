---
title: Post to Threads directly (beta)
description: Post words, pictures, videos or carousels to Threads with a Meta developer app of your own. Beta: not yet tried on a real account.
---

# Post to Threads directly (beta)

You can post to **Threads** without SmartPost, using a Meta developer app with the Threads API.

> **Beta.** Built from Threads's published documentation and tested only against a pretend server. It has **not been tried on a real Threads account**. Threads changes its screens and rules, so if a screen differs from what is written here, trust the screen, and tell us.

## What it can and cannot do

| | Direct to Threads |
|---|---|
| Words | up to 500 characters |
| Pictures and videos | up to 20 in one carousel, mixed or not |
| GIFs | not supported |
| Files | Threads **fetches** pictures and videos from a public address, so your Shoutfetti public address (or Cloudflare Worker) must be set up, as for Instagram. Each file can be 100 MB at most here |
| Scheduling | Shoutfetti posts at the time, so it **must be running** then |

## What you need

- A Threads account, and a **Meta developer** app. This is a separate app from the Facebook and Instagram one, with the **Threads API** use case.
- While the app is in *development* mode, only accounts you add as **Threads testers** can sign in, which is fine for your own account. Going **live** for other people needs Meta's **app review**; you do not need that for your own posts.

## Step 1: Make the app

1. Go to **developers.facebook.com**, **Create app**, and choose the **Threads API** use case.
2. Add the permissions **`threads_basic`** and **`threads_content_publish`**.
3. Under the Threads settings, add the address Shoutfetti shows under **Social, then Connection, then Threads, directly** as a **redirect callback URL**. It ends in `/api/social/threads/callback`.
4. Under **Roles**, add your own Threads account as a **Threads tester** and accept the invitation in Threads (Settings, Account, Website permissions, Invites).
5. Copy the **Threads app ID** and **Threads app secret**.

## Step 2: Connect it

Enter them as the client ID and secret, press **Save app details**, then **Log in with Threads**. Shoutfetti trades the sign-in for a token that lasts 60 days and **renews it by itself** while it runs.

## If something does not work

- **"Threads no longer accepts this sign-in."** The token lapsed (Shoutfetti was off for over 60 days) or was removed. Sign in again.
- **"Threads is still processing a video."** Shoutfetti tries again shortly.

<!-- network-help:threads:start -->
### Links and what works before approval: Threads

**Works now for your own Threads account (beta).**

Where to get each value:

- Where to find the Threads app ID: <https://developers.facebook.com/docs/threads/get-started/> *(not verified)*
- Where to find the Threads app secret: <https://developers.facebook.com/docs/threads/get-started/> *(not verified)*

Get set up:

1. Create a Meta app and add the Threads API use case. <https://developers.facebook.com/docs/threads/get-started/> *(not verified)*
2. Add the redirect address below as a redirect callback URL. (the address is shown on the card, with a Copy button)
3. Add your Threads account as a Threads tester under Roles, and accept it in Threads. <https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*

What works right away:

- Your own account, and testers you add, while the app is in development mode. (<https://developers.facebook.com/docs/threads/get-started/> *(not verified)*)

What needs approval first:

- Posting as other people’s accounts: the app must be live and pass Meta’s app review. (<https://developers.facebook.com/docs/app-review/> *(not verified)*)
<!-- network-help:threads:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [LinkedIn directly](29-linkedin.md), [Pinterest directly](30-pinterest.md).
