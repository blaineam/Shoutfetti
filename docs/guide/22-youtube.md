---
title: Post to YouTube directly
description: Upload videos and Shorts to your channel with a Google Cloud app of your own. Read the part about Google's audit first.
---

# Post to YouTube directly

You can upload videos and **Shorts** to your YouTube channel without SmartPost. Shoutfetti keeps the video and your post until the time, like it does for every other network, then uploads it as a public video. **Shoutfetti must be running at that time.** A large video takes a little while to upload, so it goes public a few minutes after the time.

> **Read this first: Google may keep every video private.** Google keeps all videos uploaded through the YouTube API **private** when the Google Cloud project that uploads them has not passed an **audit**. This applies to projects made since July 2020, which includes any you make for this. The video uploads fine, then stays private whatever the publish time says. Passing the audit is a free review that you apply for with a form, and it can take weeks. We cannot promise it will pass. If you need videos public today, use [SmartPost](08-social-and-calendar.md) for YouTube, which has already been audited. Shoutfetti shows a failed post with this reason if it happens, so a video is never silently lost.

> **Not tried with a real Google project.** Shoutfetti's side is tested against a stand-in built from Google's documentation. Google changes its screens often. If a screen differs from what is written here, trust the screen, and tell us.

## Is this right for you?

Choose this if you want your own connection to YouTube and are willing to apply for Google's audit. Keep SmartPost for YouTube if you want videos public now. You can use both.

## What it can and cannot do

| | Direct to YouTube |
|---|---|
| Video | one video per post, up to your channel's limits |
| Shorts | tick **Make this a Short**. A video that is **square or tall and 3 minutes or shorter** is a Short. YouTube decides from the shape and length. Shoutfetti adds `#Shorts` to the words |
| Scheduling | Shoutfetti holds the video and uploads it **at the time**, as public. YouTube's own scheduling is not used. The time must be at least 5 minutes ahead |
| Words | the **title** (100 characters), and the words of the post become the description |
| Category | pick one from the list. People & Blogs is the default |
| Made for kids | **you must answer.** YouTube requires it |
| Daily limit | YouTube limits how many videos a project can upload each day. If you reach it, Shoutfetti waits and tries later |

## What you need

- A **YouTube channel** on the Google account you will connect. Make one on YouTube first if you have not.
- A free **Google Cloud** project.

## Step 1: Make the Google Cloud app

1. Go to **console.cloud.google.com** and sign in. Create a **new project**.
2. Open **APIs & Services, then Library**. Search for **YouTube Data API v3** and **Enable** it.
3. Open **OAuth consent screen** (it may be called **Google Auth platform**). Choose **External**. Give the app a name and your email.
4. Add the scopes **`youtube.upload`** and **`youtube.readonly`**.
5. **Publish the app.** While it says **Testing**, **Google ends the sign-in after 7 days**, and Shoutfetti must be connected again each week. Switch it to **In production**. You may see a warning that the app is unverified. That is expected for an app only you use.

## Step 2: Make the sign-in keys

1. Open **Credentials, then Create credentials, then OAuth client ID**.
2. Choose **Web application**.
3. Under **Authorized redirect URIs**, add the address Shoutfetti shows under **Social, then Connection, then YouTube, directly**. It ends in `/api/social/youtube/callback` and must match exactly.
4. Create it. Copy the **Client ID** and the **Client secret**.

## Step 3: Connect it

In Shoutfetti, under **YouTube, directly**, enter the **Google client ID** and **Google client secret**, press **Save app details**, then **Log in with Google**. Choose your Google account and the channel, and allow what it asks. If Google warns the app is unverified, choose **Advanced**, then continue. You come back to Shoutfetti and your channel appears under **Your accounts**, marked **direct**.

### More than one channel

The Google app is shared, so you do not make another. Press **Add another account**, and in Google's account list choose the other Google account (or the other channel you manage). Each channel appears by its name when you choose where to post, and has its own **Disconnect**. If your channels live under one Google account, the sign-in lists them for you to pick. Signing in to one that is already connected reconnects it.

## Step 4: Ask Google for the audit

Google's current page says videos from an unverified project are **not** forced private, and a project of this kind has been seen posting public videos. Older projects, or a project Google has flagged, may still be limited to private, and the audit is also what raises the daily quota. Search for **YouTube API Services audit and quota extension form**, and fill it in as a small business posting its own videos with its own app. Say how you use the API: to upload your own business's videos on a schedule. Google replies by email.

You can try without waiting: the first video you post may stay private, and Shoutfetti tells you so. Then you know the audit is still needed.

## Step 5: Post

Open **New post**, pick your channel, and add **one video**. Fill in the **video title**, the **category**, and **Made for kids?** Choose **Make this a Short** for a vertical video. Choose a time at least 5 minutes ahead, and **Review and schedule**.

**Switch posting on** under **Social, then Connection** when you are ready.

## What to expect

- The video **stays in Shoutfetti** until its time, so you can move or cancel the post freely. At the time it is uploaded as public.
- **Cancel or move it** in Shoutfetti and the waiting video is removed from YouTube first.
- If the connection breaks during a long upload, Shoutfetti carries on from where it got to. It never starts a second copy.
- After the upload, Shoutfetti checks that the video is public and shows its link. If YouTube keeps it private, it says so.

## If something does not work

- **"YouTube kept the video private."** Google has not audited your project. See Step 4, or use SmartPost for YouTube.
- **"Google no longer accepts this sign-in."** The app was still in Testing, so the sign-in ended after 7 days, or you removed its access. Switch the app to In production, then press **Add another account** and sign in to the same one again.
- **"This Google account has no YouTube channel."** Make a channel on YouTube first.
- **The daily limit.** Shoutfetti waits and tries again later. Asking Google for a higher limit is part of the audit form.
- **A Short is not shown as a Short.** It must be square or tall, and 3 minutes or less. Check it in YouTube Studio.

## Keeping it safe

- The client secret and your sign-in are stored encrypted on this computer and never shown again. **Disconnect** removes them.
- Shoutfetti asks only for permission to upload and to look at your videos. You can remove it at any time at **myaccount.google.com/permissions**.

<!-- network-help:youtube:start -->
### Links and what works before approval: YouTube

**Works now for your own channel. An audit is needed only for more than the default quota.**

Where to get each value:

- Where to create the Google client ID: <https://console.cloud.google.com/apis/credentials>
- Where to find the Google client secret: <https://console.cloud.google.com/apis/credentials>

Get set up:

1. Enable the YouTube Data API v3 in a Google Cloud project. <https://console.cloud.google.com/apis/library/youtube.googleapis.com>
2. Set up the OAuth consent screen, add the YouTube scopes, and publish the app. <https://console.cloud.google.com/apis/credentials/consent>
3. Create an OAuth client ID (Web application) and add the redirect address below. <https://console.cloud.google.com/apis/credentials> (the address is shown on the card, with a Copy button)
4. Only if you need more quota: ask Google for an audit. <https://support.google.com/youtube/contact/yt_api_form>

What works right away:

- Connecting your channel and uploading videos. Google says videos from unverified projects are not forced private. (<https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits>)
- If the app is left in Testing, the sign-in ends after 7 days, so publish it. (<https://console.cloud.google.com/apis/credentials/consent>)

What needs approval first:

- More than the default daily quota needs Google’s audit and quota extension. Some older projects were limited to private videos. (<https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits>)
<!-- network-help:youtube:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [Facebook and Instagram directly](20-facebook-instagram.md), [X directly](21-x.md).
