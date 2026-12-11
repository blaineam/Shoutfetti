---
title: Post to Facebook and Instagram directly
description: Connect your Facebook Page and Instagram account straight to Meta with a free app of your own, so you do not need SmartPost for them.
---

# Post to Facebook and Instagram directly

You can post to your **Facebook Page** and your **Instagram** business account without SmartPost. Shoutfetti talks to Meta itself, using a free Meta app that you make once. It costs nothing, and you keep the connection in your own hands.

> **Not tried with a real Meta app.** Shoutfetti's side is tested against a stand-in built from Meta's documentation. Meta changes its screens and rules often. If a screen differs from what is written here, trust the screen, and tell us. The step most likely to differ is [Step 5](#step-5-publish-the-app).

## Is this right for you?

Choose this if you post to Facebook and Instagram and want to skip a monthly SmartPost plan for those two. Keep [SmartPost](08-social-and-calendar.md) for the networks you cannot connect directly. You can use both at once. One post uses one or the other (a post cannot mix them), so make a second post for the other side.

## What it can and cannot do

| | Direct to Meta |
|---|---|
| Facebook Page | words, one picture, several pictures, one video |
| Instagram | one picture, several pictures (a carousel), one video as a Reel |
| Stories | a picture or a video, to Facebook or Instagram. A Story shows **no words**, and is made **at its time**, so Shoutfetti must be running |
| Instagram GIFs | not available |
| Instagram pictures | **JPEG only**, 8 MB at most. Flyers are JPEG already. Instagram downloads each picture itself, so Shoutfetti needs a **public web address** (see [Pictures need a public address](#pictures-need-a-public-address)) |
| Scheduling | Facebook can hold a post made 20 minutes or more ahead, even if this computer is off. Instagram cannot: Shoutfetti makes it ready a few minutes before, and **publishes at the time, so it must be running** |

## What you need

- A **Facebook Page** that you manage.
- For Instagram: an **Instagram professional account** (business or creator) that is **linked to that Page**. In the Instagram app: Settings, then Account type and tools, then switch to a professional account. Then link the Page in the Page's settings.
- A Facebook account that manages the Page, and a free **Meta developer** account (the same login).

## Step 1: Make a Meta app

1. Go to **developers.facebook.com** and sign in. Accept the developer terms if asked.
2. Choose **My Apps, then Create App**. Pick the option for **Business** (or **Other**, then **Business**), give it a name such as "My Shoutfetti", and create it.
3. Open **App settings, then Basic**. Copy the **App ID**, and show and copy the **App Secret**. Keep the secret private, like a password.

## Step 2: Add Facebook Login

1. In your app's dashboard, **Add a product** and choose **Facebook Login**.
2. Open its settings. Under **Valid OAuth Redirect URIs**, add the address Shoutfetti shows in **Social, then Connection, then Facebook and Instagram, directly**. It ends in `/api/social/meta/callback`. It must match exactly. Save.

## Step 3: Tell Shoutfetti about the app

In Shoutfetti, open **Social**, then **Connection**. Under **Facebook and Instagram, directly**, enter the **Meta app ID** and **Meta app secret** and press **Save app details**. The secret is stored encrypted and never shown again.

## Step 4: Log in with Facebook

Press **Log in with Facebook**. Facebook asks which Pages and Instagram accounts the app may use. **Choose the Page and its Instagram account**, and allow every permission it lists. You come back to Shoutfetti, and your accounts appear under **Your accounts**, marked **direct**.

If you are not the person who made the app, add yourself first: in the Meta app, open **App roles, then Roles**, and add the person as an **Administrator** or **Tester**. They accept the invitation on Facebook.

## Step 5: Publish the app

> **Do this if your Facebook posts show only to you.** A Meta app that is still in **Development mode** may show what it posts only to the people with a role on the app. Instagram posts are not affected in the same way.

1. In the Meta app, fill in what it asks for under **App settings, then Basic**: an app icon, a category, and a **Privacy Policy URL**. Use your own page, shown in Shoutfetti under **Texting setup** as **Privacy policy**.
2. Switch the app from **Development** to **Live** with the toggle at the top.

Because only you and the people you gave roles use the app, Meta should not need to review it. If Meta asks for a review or for business verification, stop and tell us what it asked for.

## Instagram without a Facebook Page

The steps above find an Instagram account only through a Facebook Page it is linked to. If your Instagram professional account has no Page, or you would rather not link one, sign in to Instagram directly. It is the same kind of sign-in SmartPost uses.

This uses the **Instagram** product of the same Meta app, which has its own app ID and secret (they are not the Meta app's).

1. In your Meta app, open **Instagram**, then **API setup with Instagram login**. Copy the **Instagram app ID** and show and copy the **Instagram app secret**.
2. On the same screen, under **Set up Instagram business login**, add the address Shoutfetti shows in **Social, then Connection, then Instagram, directly** as a **Valid OAuth redirect URI**. It ends in `/api/social/instagram/callback`. It must match exactly. Save.
3. While the Meta app is in Development mode, the Instagram account must be a **tester**. In the Meta app open **App roles, then Roles**, add the Instagram account as an **Instagram Tester**, then accept the invitation in the Instagram app (Settings, then Website permissions, then Tester invitations).
4. In Shoutfetti, under **Instagram, directly**, enter the app ID and secret, press **Save app details**, then **Log in with Instagram**, and allow what it asks.

The account shows up under **Your accounts**, marked **direct**, and posts the same way as one found through a Page: pictures, several pictures, video as a Reel, and Stories.

- **It lasts 60 days and renews itself.** Shoutfetti renews the sign-in when it has two weeks left, each time it posts or when you press **Check again**. If Shoutfetti is off for the whole 60 days, press **Connect again with Instagram**.
- If the same account is also reachable through a Page, the direct sign-in is the one used, and it is listed once.
- **Disconnect** under Instagram removes only this sign-in. The Facebook connection above stays, and the other way round.
- Not tried against a real Meta app yet: Instagram Login's screens and answers were written from Meta's documentation. If one differs, trust the screen, and tell us.

## Step 6: Post

Open **New post**. Under **Where to post**, pick your Facebook Page and Instagram account. Write the words, add a picture or video, choose a time, and press **Review and schedule**.

- Your accounts from SmartPost and your direct accounts sit side by side. Once you pick one, the other kind is greyed out for that post.
- **Switch posting on** under **Social, then Connection** when you are ready. Switching it off holds anything still waiting here.

## Stories

Tick **Post as a Story** under the account when you write a post. A Story takes **exactly one picture or one video**, and shows no words, so only the picture or video is posted. Instagram Story videos must be 3 to 60 seconds. Make them tall (9:16, like 1080 by 1920) for the best fit.

Facebook Stories need no extra setup, but they use a part of Meta's interface that is new, so check your first one.

## When it goes out

- **Facebook**, 20 minutes or more ahead: Shoutfetti gives Facebook the post straight away, and Facebook publishes it at the time. Shoutfetti checks afterwards and shows the link.
- **Facebook**, closer than that, **Facebook Stories**, and **all Instagram posts**: Shoutfetti publishes at the time. Keep it running. Instagram pictures are made ready about ten minutes earlier.
- If the time passed while Shoutfetti was off, the post is **not published late**. It shows as failed, with the reason, so an old offer never goes out.
- Cancel or move a post in Shoutfetti, and a post Facebook is holding is taken back first.

## If something does not work

- **"Meta no longer accepts this sign-in."** Someone changed the Facebook password, or removed the app. Press **Connect again with Facebook**.
- **No Pages listed.** On Facebook's permission screen, choose the Page, and allow every permission. You can press **Connect again with Facebook** to redo it.
- **Instagram is not listed.** The Instagram account must be a professional account and linked to the Page.
- **"Facebook did not post it at its time."** Check the Page, then schedule it again.
- **A post shows "failed: it may or may not have been posted".** Shoutfetti asked and heard nothing back. It never asks twice. Look at the Page, and post again by hand if it is not there.
- **"The media could not be fetched from this URI."** Instagram could not download the picture. Shoutfetti asks again a few times, in case it was a brief problem. If it keeps failing, your address is probably not public: see [Pictures need a public address](#pictures-need-a-public-address). Then press **Try the failed accounts again** on the post.
- **Instagram says the picture is not allowed.** Use a JPEG, at most 8 MB, between 4:5 and 1.91:1 in shape.

## Pictures need a public address

Instagram does not take a picture from you. It downloads it from a web address, so that address must be reachable from the internet. Videos and Reels are different: Shoutfetti uploads those straight to Meta.

If Shoutfetti is only reachable on your own network or tailnet (an address such as `100.x.x.x`), Instagram cannot fetch the picture. The post then fails with "The media could not be fetched from this URI", while the same post's Facebook, X and video parts go out fine.

The fix is to put the public pages on a [Cloudflare Worker](03-public-pages-cloudflare.md). The Worker keeps only the pictures (for 3 days) and serves them to Instagram. Your app and its data stay private. Alternatively, serve the app itself from a public address, as in [Public pages on Cloudflare](03-public-pages-cloudflare.md).

If a post already failed for this reason, set up the Worker, then open the post and press **Try the failed accounts again**. Only the failed accounts are sent again. The ones that went out are left alone.

## Keeping it safe

- The app secret and each Page's key are stored encrypted on this computer, and are never shown again. **Disconnect** removes them all.
- Shoutfetti only posts what you have approved, to the accounts you chose, and never repeats a post it cannot be sure about.
- You can also remove the app in Facebook at any time, under **Settings, then Business Integrations**.

<!-- network-help:meta:start -->
### Links and what works before approval: Facebook and Instagram

**Works now for your own Page and Instagram account.**

Where to get each value:

- Where to find the Meta app ID: <https://developers.facebook.com/apps/> *(not verified)*
- Where to find the Meta app secret: <https://developers.facebook.com/apps/> *(not verified)*

Get set up:

1. Create a Meta app (type Business) and add Facebook Login. <https://developers.facebook.com/apps/> *(not verified)*
2. Add the redirect address below as a Valid OAuth Redirect URI. (the address is shown on the card, with a Copy button)
3. Add yourself and anyone else who posts under Roles. <https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*
4. Only if others must see the posts: make the app live, and apply for the permissions it needs. <https://developers.facebook.com/docs/app-review/> *(not verified)*

What works right away:

- Connecting your own Pages and Instagram business accounts, and posting to them, while the app is in development mode. (<https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*)
- People you give a role on the app can connect and post the same way. (<https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*)

What needs approval first:

- Posts that anyone else can see: Meta wants the app live, with a privacy policy address and an icon. (<https://developers.facebook.com/docs/development/release/> *(not verified)*)
- Using other people’s accounts: some permissions need App Review. (<https://developers.facebook.com/docs/app-review/> *(not verified)*)
<!-- network-help:meta:end -->

<!-- network-help:instagram:start -->
### Links and what works before approval: Instagram sign-in

**Works now for your own Instagram account.**

Where to get each value:

- Where to find the Instagram app ID: <https://developers.facebook.com/apps/> *(not verified)*
- Where to find the Instagram app secret: <https://developers.facebook.com/apps/> *(not verified)*

Get set up:

1. In your Meta app, open Instagram and set up API with Instagram login. <https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/> *(not verified)*
2. Add the redirect address below to the Instagram business login settings. (the address is shown on the card, with a Copy button)
3. Add your Instagram account as an Instagram tester under Roles, and accept it in Instagram. <https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*

What works right away:

- Signing in as your own Instagram professional account, or as a tester you added, while the app is in development mode. (<https://developers.facebook.com/docs/development/build-and-test/app-roles/> *(not verified)*)

What needs approval first:

- Posting as accounts that are not on the app: Meta requires App Review and a live app. (<https://developers.facebook.com/docs/app-review/> *(not verified)*)
<!-- network-help:instagram:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [Keeping it safe](10-keeping-it-safe.md).
