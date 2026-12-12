# Shoutfetti hosted edition: launch plan

Status: draft for owner approval (2026-12-11). **Nothing is published, scheduled, submitted or deployed.** Every date below is relative to
"L", the day the owner opens sign-up, because that day is not decided. Read [MESSAGING.md](MESSAGING.md) first; the claims rules there bind
every item here. Page source: `site/src/`; built pages: `site/dist/`.

## 0. Gates: do not start the calendar until all are true

1. Sign-up, passkey creation on the workspace origin, and billing work end to end (today: design only; see [MANAGED-BILLING.md](../MANAGED-BILLING.md)).
2. Prices confirmed by the owner and entered in `hosted.json` (`pricesConfirmed: true`); the margin check (`planProblems`) passes for each plan.
3. Terms, privacy page and abuse handling for open sign-up exist (we will not know our customers). Operator-access policy written.
4. The hosted sign-up address is set in `hosted.json` (`signupUrl`), and the pages are rebuilt.
5. The owner has approved the copy (brand voice) and the page path/domain, and has said "go live". Merging `marketing-hosted` to `main` may publish the pages through the portfolio's mirror workflow: do not merge before this.
6. Someone is on call for the first two weeks (the owner). If not, shrink the plan to the soft launch in week 1 only.

## 1. Goals (measurable, proposed; the owner may change the numbers)

No baselines exist, so these are targets, not forecasts. Measure without tracking pixels: sign-ups and paid workspaces from the control
plane; GitHub stars and release downloads from GitHub; **per-channel click counts from Shoutfetti's own short links** (`/l/<code>`, one per
channel, so no query-string tracking is needed); store views and installs from each console.

| Goal | Target by L+28 | How measured |
| --- | --- | --- |
| Visitors who reach the hosted pricing page from a launch link | 1,500 | short-link clicks per channel |
| Sign-ups (workspaces created) | 40 | control plane |
| Paid workspaces after the first billing cycle | 15 (a ~35% pay-through) | control plane / Stripe |
| Self-hosters who try the free app because of the launch | 150 downloads | GitHub release counts |
| Support load stays survivable | under 5 hours a week of owner time | owner's own log |
| Honest-claims defects found after launch | 0 | a re-read of every live page and post at L+7 |

A pause rule: if sign-ups outrun what one person can support, set the control plane to `SHOUTFETTI_CP_SIGNUP=closed` (existing accounts only) rather than answer slowly.

## 2. Channels (in order of effort and fit)

| Channel | Role | Notes |
| --- | --- | --- |
| The portfolio site (landing + hosted pages) | Home of the pitch | The hosted pages link to the free self-hosted app and the guide. Nine languages. Quiet legal notes stay in the FAQ. |
| The owner's social accounts (X, Instagram, YouTube; handles already in the site footer) | Daily proof the product works | Posted **through Shoutfetti itself**: the owner already keeps drafts on the NAS instance. Short videos in the owner's existing format; no new tooling. |
| GitHub (repo README, release notes, Discussions) | Trust for the technical reader | One README paragraph pointing to hosted; no claim the repo "is" hosted. |
| Directory and launch sites | One-time reach | See section 5. Each needs the owner's account and approval. |
| Communities where small organisations ask for help (church tech, club and volunteer groups, small-business forums) | Real audience | Answer questions, never drop links in unrelated threads, follow each community's self-promotion rules, disclose it is the owner's own project. |
| App stores (Shoutfetti Apple / Android) | Discovery for the companion apps | Only after review; copy in [STORE-LISTINGS.md](STORE-LISTINGS.md). |
| Email | None at launch | There is no list yet. Start collecting consent on the landing page only if the owner wants a newsletter; do not buy or import a list. |

Not planned: paid ads, influencer deals, cold email or text, anything that needs a claim we cannot make.

## 3. Four-week content calendar

Cadence matches the owner's existing campaigns (IG + X at 10:30, YouTube at 4:00 PM Pacific). Each item names its short link; one asset can be reused across networks. Scheduled posts go through Shoutfetti's own calendar after approval; nothing is scheduled by this document.

**Week 0 (L-7 to L-1): prepare, no public noise**
- Owner reviews pages and copy (brand voice sign-off); fix wording.
- Capture the screenshots and a 30-second walkthrough in the Hank guest (section 6).
- Create one short link per channel; dry-run sign-up and billing with a test card.
- Draft all posts below as local drafts.

**Week 1 (L to L+6): soft launch**
- L: pages live; a plain announcement post: what it is, who it is for, "texting runs on your own phone or carrier account, here is how", link to pricing. Pinned.
- L: README paragraph; GitHub release note.
- L+1: short video "One calendar for posts, email and flyers" (landing story 1).
- L+3: post "Your accounts, your audience": what bring-your-own means.
- L+4: post "What encrypted at rest does and does not protect" (the FAQ, in plain words; this builds trust).
- L+5: answer questions in two or three communities; no links unless asked.
- L+6: review sign-ups and support load; decide to keep or close sign-up.

**Week 2: show the product**
- Mon: video "Make a flyer in an afternoon" (flyer studio).
- Wed: post "Only people who said yes" (consent history, unsubscribe).
- Thu: directory submissions open (section 5), starting with the one the owner prefers.
- Fri: post a customer-style walkthrough for churches and clubs (made-up data).

**Week 3: answer the doubts**
- Mon: post "How does texting work in the hosted edition?" (own phone or own carrier account, we never send).
- Wed: video "Leave any time with your data": export and restore on a self-hosted copy.
- Thu: "Free to self-host, forever": the AGPL and the guide; useful to the technical audience.
- Fri: long-form post on the site's blog area (if one exists) or the repo Discussions: how the hosted edition keeps workspaces apart.

**Week 4: proof and iterate**
- Mon: "What we learned in three weeks" (honest numbers, only real ones).
- Wed: the companion apps, **only if** they have passed review; otherwise skip.
- Thu: request feedback on the FAQ; fix the pages with what people actually asked.
- Fri (L+28): measure against section 1 and write the result into a short retrospective; decide the next four weeks.

## 4. Message by audience

| Audience | Lead with | Avoid |
| --- | --- | --- |
| Church and club volunteers | One calm place; consent; no per-message bill | Jargon (passkey, AGPL) on first line |
| Small-business owner | Posts + email + flyers on one calendar; leave with your data | Promising texting |
| One-person shops and individuals | Bring your own accounts; free to self-host | Enterprise words |
| Technical readers | Open source, tests that fail on cross-workspace reads, the honest "not end-to-end" | Overclaiming security |

## 5. Press and directory submissions (nothing submitted)

Each is an account the owner must create and a post the owner must approve. Disclose that it is the owner's own project in each.
- A developer launch site (Product Hunt connector is available to the owner's account; do not use it without approval): tagline "Reach your people, without a pile of tools"; maker comment explains self-hosting stays free and hosted is optional.
- A technical discussion site: one "Show"-style post about the open-source project with the hosted edition as a footnote, not the headline; be ready to answer security questions with the FAQ's wording.
- Open-source and self-hosting directories and lists (awesome-lists for self-hosted software; alternative-software directories): submit the repo, not the hosted price.
- Nonprofit and church-technology newsletters and blogs: a short, personal pitch email (draft only; the owner sends).
- App directories and the two stores, once the companion apps are approved.
Do not offer paid placements or reviews for money. Do not claim "featured" or "trending" anywhere.

## 6. Screenshots and video: what to capture later (do not capture on the host Mac)

Nothing is captured by this work. The app has its own made-up demo data: `npm run demo` fills a separate folder (`~/.shoutfetti-demo`, never
real data) with invented people, and `npm run screenshots` (with `SHOUTFETTI_LOOK=1` for phone/tablet/wide) regenerates the doc images; the
site already carries light and dark twins in `docs/site/assets/screens/` (home, social, composer, flyer editor, join page). When new shots are
needed, produce them in the silent Hank guest (owner rule: no QA or capture on the host Mac) from that seed, in the nine languages, light and dark.

Shots to make:
1. Hosted sign-in / workspace home (a made-up workspace named for a fictional club).
2. The pricing page with real prices, once set (a page screenshot of the site, not the app).
3. Connect-your-accounts screen showing "your own accounts".
4. Consent history for one contact.
5. Export-everything screen (the leave-with-your-data promise).
6. Companion apps (iPhone, iPad, Mac, Android): runs list, run detail with pause, connect-to-server, calendar, the paywall with the optional note.
7. A 30-second walkthrough video (calendar, a flyer, an email preview, consent).
Rules: made-up data only; no pancakes in any image; check by eye, not by filename; cool purples, no yellow or gold; no real customer or family-business names; the paywall shot must show the support note.

## 7. Risks and how the plan handles them

| Risk | Handling |
| --- | --- |
| Sign-ups exceed one person's support capacity | Close sign-up from `hosted.json`; the page says so honestly. |
| A launch claim turns out false (a network, certification, price) | The claims table in MESSAGING.md; re-read every live item at L+7. |
| Texting pressure ("why not?") | The prepared FAQ and week-3 post; do not enable it to please a channel. |
| Meta or Google review status is asked about | Answer with the facts we have: customers use their own developer apps; Meta shows Live per the owner, Advanced access per permission unconfirmed; YouTube keeps videos private until review. |
| Pages published early by merging | Keep `marketing-hosted` unmerged until section 0 is satisfied. |
