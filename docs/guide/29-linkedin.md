---
title: Post to LinkedIn directly (beta)
description: Post words, pictures or a video to your LinkedIn profile, or to pages you manage, with a LinkedIn developer app of your own. Beta: not yet tried on a real account.
---

# Post to LinkedIn directly (beta)

You can post to **LinkedIn** without SmartPost. Shoutfetti talks to LinkedIn itself, using a LinkedIn developer app that you make once.

> **Beta.** Built from LinkedIn's published documentation and tested only against a pretend server. It has **not been tried on a real LinkedIn account**. LinkedIn changes its screens and rules, so if a screen differs from what is written here, trust the screen, and tell us.

## What it can and cannot do

| | Direct to LinkedIn |
|---|---|
| Words | up to 3,000 characters. Characters LinkedIn reads as formatting (such as `#`, `@`, `*`) are sent as typed |
| Pictures | up to 20 in one post, 36 MB each |
| Video | one, as the only attachment |
| GIFs | not supported |
| Where | your own profile. Pages you manage too, **only if LinkedIn approves your app for it** (see below) |
| Scheduling | **LinkedIn cannot hold a post for later.** Shoutfetti posts at the time, so it **must be running** then |

## What you need

- A LinkedIn account, and a free **LinkedIn Page** for the app (LinkedIn requires every app to belong to a company page; a simple page for your business is fine).
- A **LinkedIn developer app**.

## Step 1: Make the app

1. Go to **developer.linkedin.com**, press **Create app**, name it, and choose your page.
2. Under **Products**, request **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. Both are normally approved straight away. They give the `w_member_social`, `openid` and `profile` permissions that posting as yourself needs.
3. Under **Auth**, add the address Shoutfetti shows under **Social, then Connection, then LinkedIn, directly** as an **Authorized redirect URL**. It ends in `/api/social/linkedin/callback` and must match exactly.
4. Copy the **Client ID** and **Primary Client Secret**.

## Step 2: Connect it

Under **LinkedIn, directly**, enter the client ID and secret, press **Save app details**, then **Log in with LinkedIn**, and allow what it asks. Your profile appears under **Your accounts**, marked **direct** and **Beta**.

### Posting as a page

Pages need LinkedIn's **Community Management API** product, which LinkedIn **reviews and approves by hand**; it can take weeks and is not guaranteed. Once approved, tick **Also post as the LinkedIn pages I manage** before logging in. Each page you administer then appears as its own account. If LinkedIn has not approved it, leave the box empty: ticking it makes the sign-in fail.

## Things to know

- LinkedIn access tokens last about 60 days. **LinkedIn gives refresh tokens only to some apps**, so for most you must press **Add another account** and sign in again every couple of months. Shoutfetti marks the account **Connect again** when that is needed, and posts waiting for it fail with a clear reason instead of going out late.
- Nothing is posted that you did not schedule and approve.

## If something does not work

- **"LinkedIn answered 403."** The app lacks a product or permission. Check Step 1.
- **"LinkedIn no longer accepts this sign-in."** The token ended or was removed. Sign in again.

<!-- network-help:linkedin:start -->
### Links and what works before approval: LinkedIn

**Works now for your own profile (beta). Company pages need approval.**

Where to get each value:

- Where to find the LinkedIn client ID: <https://www.linkedin.com/developers/apps>
- Where to find the LinkedIn client secret: <https://www.linkedin.com/developers/apps>

Get set up:

1. Create a LinkedIn app (it needs a LinkedIn Page to belong to). <https://www.linkedin.com/developers/apps>
2. Under Products, request Share on LinkedIn. <https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin>
3. Under Auth, add the redirect address below. (the address is shown on the card, with a Copy button)
4. Only for company pages: apply for the Community Management API. <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview>

What works right away:

- Posting as your own profile with the Share on LinkedIn product, which LinkedIn describes as self-serve. (<https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin>)

What needs approval first:

- Posting as a company page: LinkedIn reviews applications for the Community Management API. (<https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview>)
<!-- network-help:linkedin:end -->

See also: [Social posts and the calendar](08-social-and-calendar.md), [X directly](21-x.md), [Pinterest directly](30-pinterest.md), [Threads directly](31-threads.md).
