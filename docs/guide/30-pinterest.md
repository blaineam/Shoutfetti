---
title: Post to Pinterest directly (beta)
description: Create pins on a board of yours with a Pinterest developer app of your own. Beta: not yet tried on a real account.
---

# Post to Pinterest directly (beta)

You can create **Pins** on **Pinterest** without SmartPost, using a Pinterest developer app that you make once.

> **Beta.** Built from Pinterest's published documentation and tested only against a pretend server. It has **not been tried on a real Pinterest account**. Pinterest changes its screens and rules, so if a screen differs from what is written here, trust the screen, and tell us.

## What it can and cannot do

| | Direct to Pinterest |
|---|---|
| Needs | a picture or a video. A pin cannot be words only |
| Pictures | one, or 2 to 5 as a carousel pin |
| Video | one, as the only attachment |
| GIFs | not supported |
| Title and description | the title is the first line of your words (100 characters at most). The description is all the words (800 at most) |
| Link | the pin's link is the one you enter for Pinterest in the post |
| Board | one board per account, chosen on the connection card |
| Scheduling | Shoutfetti creates the pin at the time, so it **must be running** then |

## What you need

- A **Pinterest business** account (free to convert) and a **Pinterest developer** app.
- **Pinterest must approve your app for real use.** A new app starts in *trial* access, which Pinterest limits (pins from a trial app may be visible only to you). Request **standard access** in the developer portal and describe your own use. Pinterest reviews it by hand and may take days or refuse.

## Step 1: Make the app

1. Go to **developers.pinterest.com**, open **My apps**, and **Connect app**.
2. Under the app's settings, add the address Shoutfetti shows under **Social, then Connection, then Pinterest, directly** as a **redirect URI**. It ends in `/api/social/pinterest/callback`.
3. Copy the **App ID** and **App secret key**.

## Step 2: Connect it

Enter them as the client ID and secret, press **Save app details**, then **Log in with Pinterest** and allow reading boards and creating pins. Your account appears with a **Pin to board** choice. Pick the board pins should go to.

## If something does not work

- **"Choose a Pinterest board for this account."** You have no boards yet, or none is chosen. Make one on Pinterest, sign in again, and choose it.
- **A pin appears only to you.** The app is still in trial access. See above.
- **"Pinterest no longer accepts this sign-in."** Sign in again.

<!-- network-help:pinterest:start -->
### Links and what works before approval: Pinterest

**Trial access first. Standard access needs Pinterest’s approval (beta).**

Where to get each value:

- Where to find the Pinterest app ID: <https://developers.pinterest.com/apps/>
- Where to find the Pinterest app secret: <https://developers.pinterest.com/apps/>

Get set up:

1. Connect an app, and request trial access. <https://developers.pinterest.com/docs/getting-started/connect-app/>
2. Add the redirect address below as a redirect URI. (the address is shown on the card, with a Copy button)
3. Request standard access when you are ready for real use. <https://developers.pinterest.com/docs/getting-started/connect-app/>

What works right away:

- After Pinterest approves trial access: signing in and testing with your own account. Pinterest reviews every request. (<https://developers.pinterest.com/docs/getting-started/connect-app/>)

What needs approval first:

- Normal use: trial access has limits, and standard access is reviewed by Pinterest. (<https://developers.pinterest.com/docs/getting-started/connect-app/>)
<!-- network-help:pinterest:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [LinkedIn directly](29-linkedin.md), [Threads directly](31-threads.md).
