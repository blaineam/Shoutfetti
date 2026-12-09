---
title: Social posts and the calendar
description: Connect SmartPost, write and schedule social posts with pictures and video, and see everything on the calendar.
---

# Social posts and the calendar

Shoutfetti plans your posts and hands them to [SmartPost](14-glossary.md#smartpost), which publishes them to your accounts. You write, pick pictures, and choose a day. SmartPost does the posting.

> **Only briefly tried with the real SmartPost.** This was built from SmartPost's published description and tested against a pretend SmartPost, then one video was scheduled and cancelled for real. Follow the [first live test](#first-live-test) before you rely on it.

![Writing a social post, with a preview](../images/social-composer-light.png)

## Connect your accounts

1. Make a SmartPost account and connect your social accounts there.
2. In the SmartPost web app, open **Settings**, then **API**, and make a token with **read and write** access.
3. In Shoutfetti, open **Social**, then **Accounts**. Paste the token and press **Connect**.
4. Press **Switch posting on**.

Type the token in yourself. Do not email it or paste it in a chat. Connecting needs your passkey. The token is saved only if SmartPost accepts it, and it is stored encrypted.

While posting is off, you can add pictures and video and save drafts. Nothing is sent.

Your SmartPost plan decides what it will do for you. SmartPost says posting to X needs a Premium or Pro plan.

## Make a post

1. Open **Social** and press **New post**. Or press the **+** on a day in the calendar.
2. Write your words.
3. Add pictures or video, pick **From my library**, or press **Use a flyer**.
4. Choose which accounts to post to. Each can have **different words**. Facebook and Instagram can post as a Story.
5. Look at the **Preview**.
6. Pick the day and time. It must be at least 5 minutes ahead and within a year.
7. Fix anything shown in red.
8. Press **Review and schedule**, check it, then **Schedule post**.

**Save draft** keeps an idea on the calendar without sending it.

Shoutfetti hands the post to SmartPost soon after you schedule it, not at the post's time. Once the calendar says **Scheduled**, SmartPost has it, and your computer can be off when it publishes. While it says **Waiting to send** or **Uploading**, keep Shoutfetti running.

> **Careful.** A post is public. A flyer that has personal details shows their fallback words, not a real name. Pictures and video are sent unchanged, so details like where a photo was taken may go with them. Remove those first if it matters.

## Pictures and video

- **Pictures:** JPEG, PNG or WebP up to 40 MB. GIF up to 15 MB, and a GIF must be the only attachment.
- **Video:** MP4, M4V, MOV or WebM, up to 500 MB and 5 minutes. A video must be the only attachment.
- Some networks allow less. Bluesky takes video up to 60 seconds. Stories are 3 to 60 seconds. Shoutfetti tells you what each account allows.
- Leave the page open until a video has finished being added.

The full table, network by network, is in [Social posting](../SOCIAL.md#pictures).

## The calendar

<!-- calendar-campaigns -->
The calendar shows your posts, your texts and your emails together. Texts and emails have a small
phone or envelope icon. Click one to see how it is going under **History**.

To plan something for a day:

1. Press the **+** on that day. Only today and later days have one.
2. Choose **Social post**, **Text message** or **Email**.
3. For a text or email, write it as usual and press **Check and send**. The send box opens with
   **Schedule it** already chosen for that day at 10:00. Change the time if you like.
4. It now sits on the calendar. Pause or cancel it any time under **History**.

Texts still wait for your sending hours, so a text planned for 7:00 in the morning goes out when
quiet hours end. Posts you made in SmartPost itself also show up, with a dotted edge. On a phone, the
calendar is a list.
<!-- /calendar-campaigns -->

## What the states mean

| State | Meaning | What to do |
|---|---|---|
| Draft | An idea. Never sent | Edit it when you are ready |
| Waiting to send, Uploading, Sending | On its way to SmartPost | Keep Shoutfetti running |
| Scheduled | SmartPost has it | Nothing |
| Published | It is out | Open the links to check |
| Partly published | Some accounts failed | Open the post to see which |
| Failed | It did not go out | Read the reason, then **Use again as a new draft** |
| Needs your OK | It waited too long, or posting was switched off | Choose a new time, or cancel |
| Unclear | SmartPost may or may not have it | Look in SmartPost first |
| Cancelled | You removed it | |

Check **Posts that need you** on Home now and then.

### Unclear posts

If Shoutfetti cannot tell whether SmartPost got a post, it stops and asks. It never sends it again by itself. Look in SmartPost, then choose **It is in SmartPost**, **Send again** or **Leave it**. Check first, or the post may appear twice.

## Change or cancel a post

- Open a post on the calendar and press **Edit post** to change its words, files, accounts or time.
- **Change time** and **Cancel post** are on each post too.
- Published posts must be removed on the network itself.
- **Switch posting off** holds everything still waiting on your computer. Posts SmartPost already has will still publish. Cancel those one by one.

> **Fill in the settings again.** When you edit a post that SmartPost already has, some settings come back empty, such as different words per account, YouTube's title, and TikTok's privacy choice. Fill them in again before you press **Replace in SmartPost**.

## YouTube and TikTok

YouTube needs a **title** and a **category number**. TikTok needs a **privacy number**. SmartPost does not say what the numbers mean, so ask SmartPost, and check your first post on each network.

## A queue that fills up

SmartPost plans hold a limited number of scheduled posts, and each account in a post counts as one. If you want to plan further ahead, enter your plan's number under **Social**, **Accounts**, **Room in SmartPost**. Shoutfetti then waits when there is no room, and tries again about every hour. Keep it running while it waits.

## Many posts at once

One row of a CSV file is one post. See [Social posts from a file](../CLI.md#social-posts).

## Practice with a pretend SmartPost

```sh
npm run fake-smartpost
```

It prints a pretend token and the command that starts Shoutfetti pointed at it. A banner says **SIMULATED SMARTPOST**. Use your demo folder (`npm run demo`), not your real data.

## First live test

Use an account you can safely post to, and delete the posts afterwards.

1. Connect, and check each account's network and name.
2. Switch posting on. Schedule a short post of words only, 10 minutes ahead, to one account. Check that it shows **Scheduled**, publishes at the right time, and then shows **Published** with a working link.
3. Try one picture, then one short video.
4. Change a post's time, check SmartPost, then cancel it and check again.

If anything differs, switch posting off and write down exactly what SmartPost showed.

Next: [Flyers and labels](09-flyers-and-labels.md).


> **Facebook and Instagram without SmartPost.** You can also connect them [directly](20-facebook-instagram.md). A single post uses either SmartPost accounts or direct ones.

<!-- network-help:bluesky:start -->
### Links and what works before approval: Bluesky

**Works now. Nothing needs approval.**

Where to get each value:

- Where to make an app password: <https://bsky.app/settings/app-passwords>

Get set up:

1. Make an app password for Shoutfetti in Bluesky’s settings, and paste it here with your handle. <https://bsky.app/settings/app-passwords>

What works right away:

- Posting words and pictures to your own account with an app password. No developer account or approval. (<https://bsky.app/settings/app-passwords>)

What needs approval first:

- Nothing.
<!-- network-help:bluesky:end -->
