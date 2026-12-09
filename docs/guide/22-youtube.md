---
title: Post to YouTube directly
description: Upload videos and Shorts to your channel with a Google Cloud app of your own. Read the part about Google's audit first.
---

# Post to YouTube directly

You can upload videos and **Shorts** to your YouTube channel without SmartPost. Shoutfetti uploads the video ahead of time and tells YouTube when to make it public, so **YouTube publishes it even if your computer is off**.

> **Read this first: Google may keep every video private.** Google keeps all videos uploaded through the YouTube API **private** when the Google Cloud project that uploads them has not passed an **audit**. This applies to projects made since July 2020, which includes any you make for this. The video uploads fine, then stays private whatever the publish time says. Passing the audit is a free review that you apply for with a form, and it can take weeks. We cannot promise it will pass. If you need videos public today, use [SmartPost](08-social-and-calendar.md) for YouTube, which has already been audited. Shoutfetti shows a failed post with this reason if it happens, so a video is never silently lost.

> **Not tried with a real Google project.** Shoutfetti's side is tested against a stand-in built from Google's documentation. Google changes its screens often. If a screen differs from what is written here, trust the screen, and tell us.

## Is this right for you?

Choose this if you want your own connection to YouTube and are willing to apply for Google's audit. Keep SmartPost for YouTube if you want videos public now. You can use both.

## What it can and cannot do

| | Direct to YouTube |
|---|---|
| Video | one video per post, up to your channel's limits |
| Shorts | tick **Make this a Short**. A video that is **square or tall and 3 minutes or shorter** is a Short. YouTube decides from the shape and length. Shoutfetti adds `#Shorts` to the words |
| Scheduling | uploaded straight away as private with a publish time. YouTube makes it public **at the time**. The time must be **at least 15 minutes ahead** |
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
4. Add the scopes **`youtube.upload`** and **`youtube.readonly`**. (Only if you turn on **Let Shoutfetti take videos back**, below, also add **`youtube`**.)
5. **Publish the app.** While it says **Testing**, **Google ends the sign-in after 7 days**, and Shoutfetti must be connected again each week. Switch it to **In production**. You may see a warning that the app is unverified. That is expected for an app only you use.

### Moving or cancelling a post whose video is already on YouTube

Shoutfetti uploads a video ahead of its time, and YouTube publishes it then. To move or cancel such a post, Shoutfetti must delete that video from YouTube first, and Google allows that only with the wider **`youtube`** permission. It is **off by default**, so you are not asked for more than you need. If you want it:

1. In Google Cloud's consent screen, add the scope **`youtube`**.
2. In Shoutfetti, under **Social, then Connection, then YouTube**, tick **Let Shoutfetti take videos back**.
3. Press **Connect again with Google** once.

Without it, a post whose video is waiting on YouTube cannot be moved or cancelled in Shoutfetti: change or delete the video in YouTube Studio instead.

## Step 2: Make the sign-in keys

1. Open **Credentials, then Create credentials, then OAuth client ID**.
2. Choose **Web application**.
3. Under **Authorized redirect URIs**, add the address Shoutfetti shows under **Social, then Connection, then YouTube, directly**. It ends in `/api/social/youtube/callback` and must match exactly.
4. Create it. Copy the **Client ID** and the **Client secret**.

## Step 3: Connect it

In Shoutfetti, under **YouTube, directly**, enter the **Google client ID** and **Google client secret**, press **Save app details**, then **Log in with Google**. Choose your Google account and the channel, and allow what it asks. If Google warns the app is unverified, choose **Advanced**, then continue. You come back to Shoutfetti and your channel appears under **Your accounts**, marked **direct**.

## Step 4: Ask Google for the audit

Without this, videos stay private. Search for **YouTube API Services audit and quota extension form**, and fill it in as a small business posting its own videos with its own app. Say how you use the API: to upload your own business's videos on a schedule. Google replies by email.

You can try without waiting: the first video you post may stay private, and Shoutfetti tells you so. Then you know the audit is still needed.

## Step 5: Post

Open **New post**, pick your channel, and add **one video**. Fill in the **video title**, the **category**, and **Made for kids?** Choose **Make this a Short** for a vertical video. Choose a time at least 15 minutes ahead, and **Review and schedule**.

**Switch posting on** under **Social, then Connection** when you are ready.

## What to expect

- The video is **uploaded straight away** and waits private on YouTube. You can see it in YouTube Studio with a scheduled time.
- **Cancel or move it** in Shoutfetti and the waiting video is removed from YouTube first.
- If the connection breaks during a long upload, Shoutfetti carries on from where it got to. It never starts a second copy.
- After the time, Shoutfetti looks that the video became public and shows its link. If it is still private half an hour later, it says so.

## If something does not work

- **"YouTube kept the video private."** Google has not audited your project. See Step 4, or use SmartPost for YouTube.
- **"Google no longer accepts this sign-in."** The app was still in Testing, so the sign-in ended after 7 days, or you removed its access. Switch the app to In production, then press **Connect again with Google**.
- **"This Google account has no YouTube channel."** Make a channel on YouTube first.
- **The daily limit.** Shoutfetti waits and tries again later. Asking Google for a higher limit is part of the audit form.
- **A Short is not shown as a Short.** It must be square or tall, and 3 minutes or less. Check it in YouTube Studio.

## Keeping it safe

- The client secret and your sign-in are stored encrypted on this computer and never shown again. **Disconnect** removes them.
- Shoutfetti asks only for permission to upload and to look at your videos. You can remove it at any time at **myaccount.google.com/permissions**.

See also: [Social posts and the calendar](08-social-and-calendar.md), [Facebook and Instagram directly](20-facebook-instagram.md), [X directly](21-x.md).
