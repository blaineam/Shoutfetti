# Comparison and offering boosts (the "Own keys" plan was not approved)

Status: strategy draft for the owner, 2026-12-11. **Update 2026-12-11: the owner approved final prices (below) and decided Own keys is NOT offered; it must not appear in public copy. Section 3 is kept only as a record of the idea and its numbers.** Nothing here is public and nothing is deployed. Competitor names appear in this internal
document only; the public site never names one (the build test and the owner rule both keep it that way).

Sources: this repository as of `main` (README, `docs/ROADMAP.md`, `docs/SOCIAL.md`, `docs/MANAGED*.md`, `src/server/managed/usage.ts`), and the
competitor's own pages, read on 2026-12-11 (homepage with its plan table, supported-platforms page, privacy policy; privacy policy dated October 2, 2026).
"We have it" means built in this repo today. Where the code is built but not tried on a real account, the row says so.

## 1. Honest comparison with SmartPost

SmartPost's plans: Free $0; Premium $6.99/mo or $66.99/yr; Pro $14.99/mo or $144.99/yr. Ours (final, same on web and stores): Starter $6.99/mo or $74.99/yr; Pooled social $14.99/mo or $159.99/yr; trial free (512 MB).

| Row | SmartPost (their page) | Shoutfetti today | Verdict |
| --- | --- | --- | --- |
| Schedule posts, drafts, queue | Yes. Queued posts 30 / 150 / 500 (Free / Premium / Pro); drafts 25 / unlimited / unlimited | Calendar, drafts, preview, per-network rule checks. Hosted plans limit by monthly network allowance (units), not queue length | We have it; the limits are different, not comparable |
| Connected accounts | Unlimited on every plan | Not capped in the app as far as the code shows; not verified for hosted | Unknown: verify before saying anything |
| Networks | 10 listed: Instagram, Facebook, Threads, YouTube, TikTok, Bluesky, LinkedIn, X, Google Business Profile, Pinterest | Tried on real accounts: Facebook, Instagram, X, YouTube. Beta, not tried on a real account: TikTok, Bluesky, LinkedIn, Pinterest, Threads. No Google Business Profile | They lead on breadth and proof |
| X scheduling | Included on paid plans (their page contradicts itself on Free) | Yes. In hosted it is metered (X 70 units on Starter, a link post is 14 units) because X bills us per post | We have it, with a small allowance |
| Media library | Yes | Yes (pictures and video) | We have it |
| Engagement: read, reply, react to comments | Facebook Pages and Instagram; reactions on Facebook Pages | None. `ROADMAP.md`: "Comments, replies and results from social networks are not shown" | We lack it |
| Post history / engagement history | 7 days to 6 months; engagement 60 days | Send history exists; no results or engagement history from the networks | We lack engagement history; post history unknown |
| Analytics | Not stated on their page (only privacy-policy mentions of analytics cookies) | None | Unknown for them; we lack it |
| Public API | 1,000 / 10,000 / 50,000 requests a month | A sign-up and live-chat API, and a command line. No general posting API | We lack it |
| Free forever tier | Yes | Self-hosting is free forever. Hosted has a small trial, no free tier (owner decision) | They have it for hosted-style use; ours is self-host |
| Mobile apps | App Store and Google Play | Companion apps in progress, not released | We lack it today |
| Edit a scheduled post | Not stated | No: cancel and schedule again (`ROADMAP.md` known gap) | Unknown for them; we lack it |
| Email, contacts and consent history, flyers, labels, short links, live chat, repeating sends | Not stated on their page | Built (email through your own provider; texting from the customer's own phone or carrier account) | We have them; do not claim "they lack them", only "in one tool" |
| Data lock | "Appropriate security measures"; stores OAuth tokens, encrypted credentials kept up to seven days after disconnect (their policy) | Workspace encrypted with a key only your passphrase or passkey unlocks; no admin read while locked. Not end-to-end; scheduled posts are the exception | We have a different, stronger-by-design claim, honestly limited |
| Self-host, export | Not stated | AGPL, self-hostable, in-app "Move to another instance" | We have it |
| Languages | Not stated | Nine | We have it |
| Price | Premium $6.99 / $66.99 a year; Pro $14.99 / $144.99 a year | Starter $6.99 / $74.99 a year; Pooled social $14.99 / $159.99 a year | **Not cheaper.** Same monthly price, and our yearly is $8 and $15 higher. Do not claim a lower price, publicly or privately. Plans are not like for like (allowances differ) |

What we can truthfully say publicly (with no competitor named): social, email, contacts with consent history and flyers in one tool; a
customer-held passphrase lock (never "end-to-end"); open source, self-hostable and exportable; nine languages; and nothing about price being lower. We cannot say "more
features", and we cannot say "cheaper" at all, since at the final prices we are level monthly and higher yearly. Their real advantages: engagement and comments, a public API, a free tier,
unlimited accounts, proven breadth of networks, and store apps.

## 2. What to build or change, ranked

Value is for the funnel and retention; effort is rough; cost is our per-customer cost; margin rule is the 30% floor in `usage.ts`. "Owner" marks what needs the owner's approval.

| # | Change | Value | Effort | Cost to us | Needs owner |
| --- | --- | --- | --- | --- | --- |
| 1 | **Per-network "use my own app" switch** (and an Own keys plan, section 3). A workspace that connects its own X, Meta or Google app is not metered on that network | High | Low to medium (control plane skips the meter when a workspace has its own credentials) | Zero per post, which fixes the X margin problem | Yes: plan and price |
| 2 | **Edit a scheduled post, and a visible "missed" state** instead of "cancel and schedule again". Auto-repost of a post the network refused or missed, only on the customer's click | High (daily friction) | Medium | None | No, product fix |
| 3 | **Read-only comments and results for Facebook, Instagram, Threads and YouTube** (a Home card, no replies at first). Skip X: reads are billed (about $0.005 a read in the control-plane notes) | High (their clearest lead) | Medium to high; Meta adds permissions that need app review (months) | Low for Meta and Google; X excluded | Yes: new app-review scope |
| 4 | **Post templates and a bulk calendar view** (CSV scheduling already exists) | Medium | Low | None | No |
| 5 | **Import scheduled posts from a CSV** other schedulers export, with a preview | Medium (switching story) | Low | None | No. Describe it on the site as "import from a CSV"; do not name a product |
| 6 | **Public posting API** with per-plan rate limits that count against the same allowance | Medium | Medium; abuse and support surface grows | Counts as posts, so X stays metered | Yes: abuse and support policy |
| 7 | **Companion apps** | High | Already in progress | Store fees | Already held pending preview |
| 8 | **Team seats** | Medium | High: sharing a customer-held key conflicts with the "we hold no key" design | Support | Yes; defer. Extra workspaces cover agencies for now |
| 9 | **A free hosted tier** | Medium | Low | Real, open-ended (owner decided "no free managed tier") | Yes; not recommended |

Top three, now that Own keys is not offered: **1** (the per-network own-app switch only if the owner wants it, with no new plan), **2** (edit and recover scheduled posts), **3** (read-only comments and results on the networks where it is cheap and safe).

## 3. (Shelved, not offered) A cheaper "Own keys" hosted plan

*The owner decided against offering this plan. The text below is an internal record; its prices are the old, pre-final ones and are not to be reused. Nothing here goes on the site, the store listings or any public page.*

**Idea.** The customer creates their own developer apps (X, Meta, Google) and enters the keys. We then carry no per-post network cost, so the plan can
sit well below Starter. The workspace, the lock, email, flyers, contacts and every feature are the same.

**Name.** "Own keys" (alternates: "Bring your keys", "Starter, own keys"). Plain and honest; it says what the customer does.

**Included.** Storage only: 2 GB (the same as Starter; 1 GB is possible if the control plane prefers a lower ceiling). No shared-app allowance
at all: networks connect only through the customer's own apps. Texting works as on every plan (own phone or own carrier account; we never send). The same lock and the same export.

**Price (from the control plane's model, 2026-12-11; code `OWN_KEYS_PLAN` in `usage.ts`, off behind `SHOUTFETTI_CP_OWN_KEYS=1`).** Model: storage only, no shared allowance, fixed 101 c a month, storage $0.03 per GB-month, processor 2.9% + 30 c, a 4% refund/chargeback/tax reserve, and an assumed 50 c a month of set-up help (their assumption; replace with real support cost).

| Margin left | 1 GB, web monthly / yearly | 2 GB, web monthly / yearly | 2 GB, store monthly / yearly (30% store cut) |
| --- | --- | --- | --- |
| 30% (the floor) | $2.92 / $29.77 | $2.97 / $30.34 | $4.37 / $52.34 |
| 40% | $3.47 / $35.37 | $3.53 / $36.05 | $6.04 / $72.47 |
| 50% | $4.27 / $43.58 | $4.34 / $44.41 | $9.82 / $117.75 |

**Recommended: $3.99/mo and $39.99/yr on the web, 2 GB** (margin about 46% monthly, 45% yearly; clears 40%), and $6.99 / $79.99 in the stores. That is $2 a month and $20 a year under Starter. 1 GB versus 2 GB moves the floor by about 5 cents, so 2 GB is the sensible ceiling. (My own earlier arithmetic put the floor near $2.05; the control plane's higher figure includes the reserve and the set-up-help cost, so it wins.)

Code blockers: none. The plan key is `own-keys` with `{storageBytes: 2 GB}` only, the meter refuses shared-app posting for a plan with no allowance, and such a workspace starts with no shared-app ids, so its Social screen shows the customer's own client id and secret forms (the existing bring-your-own path, tested). Caveats: the plan is not on the pricing page until the owner flips the flag and the prices exist in the payment provider; a customer who changes plan while the workspace is running keeps the old app set until it restarts (allowances still apply); the X cost figures behind the shared plans are unverified third-party numbers.

**Why it is cheaper (user-facing, draft).** "Posting through our own apps costs us money on some networks, X most of all, because X bills for every post.
If you connect your own developer apps instead, those costs are between you and the network, and we can charge less for running Shoutfetti."

**Honest burden note (user-facing, draft).** "Setting up your own apps takes time, and each network has its own steps. X charges for access
and bills each post, with a higher charge for a post that contains a link; check X's current prices before you start. A Meta app is free but has a review. A Google Cloud app
keeps YouTube videos private until Google audits it. We give a step-by-step guide for each, and you can change your mind at any time."

**Where the upgrade fits.** On each network's connect card: "Connect with Shoutfetti's app instead" (moves that network to the plan's allowance, only
on Starter and above), and a plan change on the account page ("Switch to Starter"). The reverse, a per-network "use my own app", is recommendation 1.

**Site work when the owner approves:** add `own-keys` to the plan list in `site/src/hosted.json` (the build reads price and storage from `usage.ts`), add its nine-language name and blurb, a plan row in the allowance table ("none, your own apps"), and the order change in section 4.

## 4. Funnel changes

With two paid plans only, the funnel stays as built: Trial, Starter, Pooled social, one Join button, prices generated from `usage.ts`. Nothing about Own keys goes on any page. Public wording stays comparison-free and never claims a lower price than anyone (we are level monthly and higher yearly than the other tool's comparable plans).

## What the owner must decide

Decided 2026-12-11: final prices (Starter $6.99 / $74.99, Pooled social $14.99 / $159.99, same on web and stores); Own keys not offered.

Still open: the per-network own-app switch (recommendation 1, no new plan); scope for reading comments and results (new Meta permissions, a review that takes months); a public posting API, or defer; keep "no free hosted tier".
