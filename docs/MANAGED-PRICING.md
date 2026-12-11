# Hosted prices and the margin check

Prices were confirmed by the owner on 2026-12-11. **One named margin level, `MIN_MARGIN` (30% until the owner names another figure; `SHOUTFETTI_CP_MIN_MARGIN` overrides it),
drives every check.** A plan is sellable only if, in the worst case, the share of the price left after cost is at least that level. The worst case is: every quota used to the last unit,
the fixed cost per customer, the channel's cut, and a reserve of 4% of the price for refunds, chargebacks and tax. It is tested for every channel and period the plan is sold in:
web monthly, web yearly, App Store monthly and yearly, Google Play monthly and yearly. Code: `src/server/managed/usage.ts` (`MIN_MARGIN`, `RESERVE_RATE`, `CHANNEL_CUT`, `assessPlan`, `sellProblems`).

Enforced three ways: `test/managed-usage.test.ts` fails the build if a shipped plan is under the level; `UsageMeter.assign` refuses a plan under the level at runtime; and the operator view
(Plans and margin, `GET /cp/admin/api/plans`) shows the level and each plan's margin, headroom, lowest price and most X units, with no customer data.

| Plan | Monthly | Yearly | App Store / Play (monthly, yearly) | Quota |
|---|---|---|---|---|
| Trial | free | | | 512 MB storage, a small allowance per network (budget under $1 of usage) |
| Starter | $5.99 | $59.99 | $8.99, $99.99 (yearly proposed) | 2 GB storage; X 70 units, YouTube 4, Facebook/Instagram/Threads 120 each a month |
| Pooled social | $12.99 | $129.99 | $17.99, $209.99 (yearly proposed) | 5 GB storage, 3 GB shared media, X 200 units, YouTube 12, 300 each for the others |

Store monthly prices are the owner's (2026-12-11): Starter $8.99, Pooled social $17.99. Store yearly prices are **proposals awaiting the owner**: the lowest that clears 40% is $97.85 and $204.47, so the friendly figures are Starter $99.99 and Pooled $209.99 (the lowest .99 that clear it: $97.99 and $204.99). All of these are in `STORE_PRICE_POINTS` (`src/server/managed/usage.ts`), the single table the app sessions and the licensing catalog should use. The stores take 30% (15% only if the owner joins their small-business programmes).
A unit of X allowance is one plain X post; a post with a link uses 14.

## The table at 30% (the current level)

Worst case per period, cents turned to dollars. "Headroom" is price above what the level needs. "Lowest price" is the least that clears the level for these quotas. "Max X" is how many X units a month would still clear it.

| Plan | Channel and period | Price | Worst-case cost | Margin left | Headroom | Lowest price | Max X units |
|---|---|---|---|---|---|---|---|
| Starter | web monthly | $5.99 | $2.83 | 53% | $1.36 | $3.84 | 160 |
| Starter | web yearly | $59.99 | $29.88 | 50% | $12.11 | $40.80 | 137 |
| Starter | store monthly | $5.99 | $4.16 | 31% | $0.04 | $5.89 | 72 |
| Starter | store yearly | $79.99 | $52.64 | 34% | $3.36 | $70.67 | 88 |
| Pooled social | web monthly | $12.99 | $5.63 | 57% | $3.47 | $7.50 | 431 |
| Pooled social | web yearly | $129.99 | $62.43 | 52% | $28.56 | $84.73 | 358 |
| Pooled social | store monthly | $12.99 | $8.85 | 32% | $0.25 | $12.31 | 216 |
| Pooled social | store yearly | $149.99 | $104.16 | 31% | $0.84 | $147.67 | 204 |

**Starter in the stores is the tightest cell: 4 cents of headroom.** Any rise in cost there needs a higher store price or less X.

## If the owner picks a higher level

Most X units a month each plan can offer at each level (tightest channel and period), and the lowest price that clears it:

| Level | Starter max X (web only / all channels) | Starter lowest web price m / y | Starter lowest store price m / y | Pooled max X (web only / all) | Pooled lowest web m / y | Pooled lowest store m / y |
|---|---|---|---|---|---|---|
| 30% | 137 / 72 | $3.84 / $40.80 | $5.89 / $70.67 | 358 / 204 | $7.50 / $84.73 | $12.31 / $147.67 |
| 40% | 103 / 32 | $4.56 / $48.48 | $8.16 / $97.85 | 286 / 121 | $8.91 / $100.68 | $17.04 / $204.47 |
| 50% | 70 / 0 | $5.62 / $59.73 | $13.25 / $159.00 | 214 / 37 | $10.98 / $124.04 | $27.69 / $332.25 |

At 40% the shipped web prices and X quotas still pass, but the store prices do not (Starter would need about $8.16 a month and $97.85 a year in the stores; Pooled $17.04 and $204.47), or X must drop to the "all channels" column.
At 50% the web prices still pass with these X quotas; in the stores both plans would have to be repriced. Nothing here lowers the level to make a price fit.

## X: first-class cost

X bills the operator's developer account for every post created through the service's app. Prices used (`X_PRICE_CENTS`): **$0.015 per post created, $0.20 per post containing a URL** (effective April 20, 2026), reads $0.005, owned reads $0.001.
**Source and its limit:** read on 2026-12-11 from several third-party write-ups that agree with each other (reeling.app/blog/x-api-pricing, kurums.com/x-api-pricing, socialync.io/blog/x-api-pricing-and-posting-2026, hyperresearch.ai/guides/x-api, invisibleapi.ai/blog/x-api-pricing).
**X's own pages (docs.x.com, developer.x.com) do not resolve from this network, so the official figures were NOT read. Confirm them in the X developer console before sale.** No figure was found for media uploads (a media post is counted as a plain post; the daily budget bounds that exposure) or for token refresh (assumed free).

X quotas are sized from the level: Starter 70 units (a plain post is one unit, a post with a link 14, so 70 plain posts or 5 with links a month) and Pooled social 200 units. Both clear 30% in every channel with room.
Starter cannot offer a useful number of link posts at any level without a higher price: 5 link posts is all 70 units give.

Caps that bound the operator's X bill: each workspace's monthly units (the plan's quota, with the message "X allowance this month: 40 of 70 used"); a whole-service day budget of 270 units (about $4) and month of 3,000 (about $45);
a per-network off switch. Reaching a whole-service cap refuses further posts, logs one `ALERT` line, and shows in the operator's Plans and margin view.

## Shared apps: what the owner must do

The shared developer apps change the plan economics: every plan has a monthly allowance per network, and the table above is the check.

**YouTube:** one upload costs 1,600 quota units in the current calculator, so the default 10,000 a day is 6 uploads a day; older documentation describes a separate
100-upload-a-day bucket. Check the Quotas page in the Cloud Console. The service cap is 90 a day. Request a quota extension before opening sign-up.

**Redirect URIs** (register exactly these in each developer console, with the public origin of the service, `https://shoutfetti.wemiller.com`):

* X: `/api/social/x/callback`
* YouTube (Google OAuth client, web application): `/api/social/youtube/callback`
* Facebook (Meta app, Facebook Login): `/api/social/meta/callback`
* Instagram (Instagram login): `/api/social/instagram/callback`
* Threads: `/api/social/threads/callback`

**Secret files** (root-only, on the host, never shown in chat): `deploy/managed/secrets/shared_meta`, `shared_instagram`, `shared_threads`, `shared_youtube`, `shared_x`,
each `{"clientId":"...","clientSecret":"..."}`. Run `deploy/managed/make-keys.sh` once to create them empty. Empty means that network is not offered.

## Store prices against the level

With the store monthly prices at $8.99 and $17.99 and the proposed yearly prices, every store cell clears 40%. Margin left and headroom (cents, over the 30% floor / over 40%):

| Plan | Store monthly | Store yearly (proposed) |
|---|---|---|
| Starter | 42% left, +112 / +22 | 41% left, +1,056 / +56 |
| Pooled social | 41% left, +205 / +25 | 41% left, +2,244 / +144 |

The operator view shows the headroom at 30% and at 40% for every cell.

## The own-keys plan (modelled, off)

For a cheaper hosted plan where the customer brings their own developer apps and keys: storage only, no shared-app allowance, so no per-post cost to us. Assumes the usual 101-cent fixed cost, storage at the planning cost and **50 cents a month for set-up help** (own keys mean more questions; replace with the real figure). Behind `SHOUTFETTI_CP_OWN_KEYS=1`, not in the shipped plan list or the pricing page.

Lowest price that clears each level (web monthly / web yearly; store monthly / store yearly):

| Storage | 30% | 40% | 50% |
|---|---|---|---|
| 1 GB | $2.92 / $29.77; $4.28 / $51.34 | $3.47 / $35.37; $5.93 / $71.08 | $4.27 / $43.58; $9.63 / $115.50 |
| 2 GB | $2.97 / $30.34; $4.37 / $52.34 | $3.53 / $36.05; $6.04 / $72.47 | $4.34 / $44.41; $9.82 / $117.75 |

Candidate prices in code: **$3.99 a month, $39.99 a year on the web; $6.99 and $79.99 in the stores**, which clear 40% on the web and in the stores for 2 GB. A workspace on this plan is given no shared apps, shows the customer's own client id and secret forms, and the bring-your-own path works as in self-hosted.
