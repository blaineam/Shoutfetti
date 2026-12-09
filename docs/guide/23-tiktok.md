---
title: Post to TikTok directly
description: Send videos to your TikTok drafts, or post them directly, with a TikTok developer app of your own. Read what TikTok limits first.
---

# Post to TikTok directly

You can send videos to **TikTok** without SmartPost, using a TikTok developer app that you make once. There are two ways, and the first is the one most likely to work for you:

- **Send to my TikTok drafts.** At the scheduled time, Shoutfetti puts the video in your TikTok drafts and TikTok sends you a notification. You open TikTok and **tap Post**. That one tap is yours.
- **Post it directly.** TikTok publishes the video itself. **Until TikTok audits your app, a directly posted video can only be private** (visible only to you), and only from a TikTok account that is itself set to private, for at most five people a day. Passing the audit lifts that.

> **Read this first.** TikTok's rules are strict, and we cannot promise either way is open to a small business. As far as we could tell when this was written, TikTok must approve your app's permissions (`video.upload` for drafts, `video.publish` for direct posts) before it can be used by anyone other than a few test users, and the audit for public posts is a separate review. We could not confirm whether sending to drafts needs the audit. If TikTok refuses, use [SmartPost](08-social-and-calendar.md) for TikTok.

> **Not tried with a real TikTok app.** Shoutfetti's side is tested against a stand-in built from TikTok's documentation. TikTok changes its rules and screens often. If something differs from what is written here, trust the screen, and tell us.

## What it can and cannot do

| | Direct to TikTok |
|---|---|
| What | **one video** (up to the length TikTok allows your account, usually 10 minutes). No picture posts |
| Words | the caption, up to 2,200 characters. Hashtags go in the words |
| Scheduling | TikTok cannot hold a post for later, so Shoutfetti sends it **at the time**, and **must be running** then |
| Who can watch | for a direct post **you choose every time**. There is no default. TikTok only lets you choose from what your account allows |
| Comments, Duet, Stitch | all **off** unless you tick them, for a direct post |
| Drafts | TikTok allows only a few waiting drafts from an app each day |

## What you need

- A **TikTok account** to post from. For direct posts from an app TikTok has not audited, it must be **private**.
- A free **TikTok developer** account.

## Step 1: Make a TikTok app

1. Go to **developers.tiktok.com** and sign in. Under **Manage apps**, press **Connect an app**, and fill in its name, icon, description and category.
2. Add the product **Login Kit**. Under it, add the **Redirect URI** that Shoutfetti shows under **Social, then Connection, then TikTok, directly**. It ends in `/api/social/tiktok/callback` and must match exactly. It needs to be an `https` address.
3. Add the product **Content Posting API**. Under it, turn on **Direct Post** if you want to post directly. Add the permissions you need: **`video.upload`** for drafts, **`video.publish`** for direct posts.
4. Copy the **Client key** and **Client secret**.

## Step 2: Get the app approved

Until your app is approved, TikTok only lets a few **test users** use it. Add your own TikTok account as a test user in **Sandbox**, so you can try it. To use it for real, submit the app for **review**. TikTok asks for a short screen recording that shows what the app does, and a privacy policy address: use your own, shown in Shoutfetti under **Texting setup** as **Privacy policy**.

## Step 3: Connect it

In Shoutfetti, under **TikTok, directly**, enter the **client key** and **client secret**. Tick which permissions your app has: **drafts**, **direct**, or both. Only tick what TikTok has approved, or the login will fail. Press **Save app details**, then **Log in with TikTok**, and allow what it asks.

### More than one TikTok account

The app is shared. Log in to the other TikTok account in your browser, come back to Shoutfetti, and press **Add another account**. Each account appears by name when you choose where to post, and has its own **Disconnect**. Logging in to one that is already connected reconnects it. In TikTok's sandbox, only accounts you added as testers can connect.

## Step 4: Post

Open **New post**, pick your TikTok account, add **one video**, and write the caption. Under the account, choose **How to post it**.

- For **drafts**, nothing else is needed. At the time, the video arrives in TikTok, and so does a notification. Tap it, then **Post**.
- For **Post it directly**, choose **Who can watch this video?** and tick what you allow (comments, Duet, Stitch). Tick **This video promotes my own business** if it does. Posting confirms you agree to TikTok's Music Usage Confirmation.

Review and schedule as for any post. **Switch posting on** under **Social, then Connection** when you are ready.

## What to expect

- At the time, Shoutfetti asks TikTok what your account may do, sends the whole video, then looks at how TikTok got on, and shows the result. A video that did not arrive in full is never posted.
- If the time passed while Shoutfetti was off, it is **not posted late**.
- A **draft** shows as done once it is in your drafts, with a note to tap the notification.

## If something does not work

- **"TikTok has not audited this app."** A direct post needs the audit, and a private TikTok account. Choose **Only me**, or send it to drafts, or use SmartPost for TikTok.
- **"TikTok no longer accepts this sign-in."** The login lasts a day and is renewed by itself, and the renewal lasts a year. If it fails, you removed the app's access or its permissions changed. Press **Add another account** and log in to the same one again.
- **"TikTok does not offer that choice of who can watch."** Your account does not allow that choice right now. Pick another.
- **The login page shows an error about scope.** You ticked a permission your app has not been given. Untick it, save, and log in again.
- **"TikTok says this account has posted too much."** Try again tomorrow.
- **A video was refused.** Use an MP4 or MOV, in a size and length TikTok allows.

## Keeping it safe

- The client secret and your login are stored encrypted on this computer and never shown again. **Disconnect** removes them.
- Shoutfetti only sends what you approved, and a video is sent once.
- You can remove the app in TikTok at any time, under **Settings and privacy, then Security and permissions, then Apps and services**.

<!-- network-help:tiktok:start -->
### Links and what works before approval: TikTok

**Drafts work now. Public posting needs TikTok’s audit.**

Where to get each value:

- Where to find the TikTok client key: <https://developers.tiktok.com/apps/> *(not verified)*
- Where to find the TikTok client secret: <https://developers.tiktok.com/apps/> *(not verified)*

Get set up:

1. Create an app in the TikTok developer portal and add Login Kit and Content Posting API. <https://developers.tiktok.com/apps/> *(not verified)*
2. Add the redirect address below as a Redirect URI under Login Kit. (the address is shown on the card, with a Copy button)
3. To post directly rather than to drafts: have the app audited. <https://developers.tiktok.com/doc/content-sharing-guidelines> *(not verified)*

What works right away:

- Sending videos to your TikTok drafts, where you tap Post yourself. (<https://developers.tiktok.com/doc/content-posting-api-get-started> *(not verified)*)
- Direct posts from an unaudited app, but only as private videos. (<https://developers.tiktok.com/doc/content-sharing-guidelines> *(not verified)*)

What needs approval first:

- Public direct posts: TikTok must audit the app first. (<https://developers.tiktok.com/doc/content-sharing-guidelines> *(not verified)*)
<!-- network-help:tiktok:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [YouTube directly](22-youtube.md), [X directly](21-x.md).
