# Hosted prices and the margin check

Prices were confirmed by the owner on 2026-12-11: **one price per plan, the same on the web and in the stores.** **One named margin level, `MIN_MARGIN` (30% until the owner names another figure; `SHOUTFETTI_CP_MIN_MARGIN` overrides it),
drives every check.** A plan is sellable only if, in the worst case, the share of the price left after cost is at least that level. The worst case is: every quota used to the last unit,
the fixed cost per customer, the channel's cut, and a reserve of 4% of the price for refunds, chargebacks and tax. It is tested for every channel and period the plan is sold in:
web monthly, web yearly, App Store monthly and yearly, Google Play monthly and yearly. Code: `src/server/managed/usage.ts` (`MIN_MARGIN`, `RESERVE_RATE`, `CHANNEL_CUT`, `assessPlan`, `sellProblems`).

Enforced three ways: `test/managed-usage.test.ts` fails the build if a shipped plan is under the level; `UsageMeter.assign` refuses a plan under the level at runtime; and the operator view
(Plans and margin, `GET /cp/admin/api/plans`) shows the level and each plan's margin, headroom, lowest price and most X units, with no customer data.

| Plan | Monthly | Yearly | App Store / Play (same price) | Quota |
|---|---|---|---|---|
| Trial | free | | | 512 MB storage, a small allowance per network (budget under $1 of usage) |
| Starter | $6.99 | $74.99 | $6.99, $74.99 | 2 GB storage; X 70 units, YouTube 4, Facebook/Instagram/Threads 120 each a month |
| Pooled social | $14.99 | $159.99 | $14.99, $159.99 | 5 GB storage, 3 GB shared media, X 200 units, YouTube 12, 300 each for the others |

**Store prices:** the same as the web (owner decision, 2026-12-11; earlier higher store prices and the lower web prices are superseded). They are in `STORE_PRICE_POINTS` (`src/server/managed/usage.ts`), the single table the app sessions and the licensing catalog read, and the plans' `store` fields match it (a test checks it). The stores take 30% in the worst case, so the store path is the tight one.
A unit of X allowance is one plain X post; a post with a link uses 14.

## The table at 30% (the current level)

Worst case per period, cents turned to dollars. "Headroom" is price above what the level needs. "Lowest price" is the least that clears the level for these quotas. "Max X" is how many X units a month would still clear it.

| Plan | Channel and period | Price | Worst-case cost | Margin left | Headroom | Lowest price | Max X units |
|---|---|---|---|---|---|---|---|
| Starter | web monthly | $6.99 | $2.90 | 58% | $1.99 | $3.84 | 202 |
| Starter | web yearly | $74.99 | $30.91 | 59% | $21.58 | $40.80 | 189 |
| Starter | store monthly | $6.99 | $4.50 | 36% | $0.40 | $5.89 | 96 |
| Starter | store yearly | $74.99 | $50.94 | 32% | $1.56 | $70.67 | 78 |
| Pooled social | web monthly | $14.99 | $5.76 | 62% | $4.73 | $7.50 | 515 |
| Pooled social | web yearly | $159.99 | $64.50 | 60% | $47.49 | $84.73 | 463 |
| Pooled social | store monthly | $14.99 | $9.53 | 36% | $0.97 | $12.31 | 264 |
| Pooled social | store yearly | $159.99 | $107.56 | 33% | $4.44 | $147.67 | 224 |

**The store yearly cells are the tightest** (Starter has $1.56 of headroom over 30%). Any rise in cost there needs a higher price or less X.

## If the owner picks a higher level

Most X units a month each plan can offer at each level (tightest channel and period), and the lowest price that clears it:

| Level | Starter max X (web only / all channels) | Starter lowest web price m / y | Starter lowest store price m / y | Pooled max X (web only / all) | Pooled lowest web m / y | Pooled lowest store m / y |
|---|---|---|---|---|---|---|
| 30% | 189 / 78 | $3.84 / $40.80 | $5.89 / $70.67 | 463 / 224 | $7.50 / $84.73 | $12.31 / $147.67 |
| 40% | 148 / 36 | $4.56 / $48.48 | $8.16 / $97.85 | 374 / 135 | $8.91 / $100.68 | $17.04 / $204.47 |
| 50% | 106 / 0 | $5.62 / $59.73 | $13.25 / $159.00 | 286 / 46 | $10.98 / $124.04 | $27.69 / $332.25 |

At 40% the web prices pass with room, but the store path does not: Starter would need X 70 down to 36 (or $8.16 a month and $97.85 a year in the stores) and Pooled social X 200 down to 135 (or $17.04 and $204.47). At 50% the web prices pass with X 70 and 200; in the stores both plans would need repricing. Nothing here lowers the level to make a price fit.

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

The store price equals the web price, so the store path is the one that decides. Margin left and headroom (cents, over the 30% floor / over 40%; a negative number is short of that level):

| Plan | Store monthly | Store yearly |
|---|---|---|
| Starter | 36% left, +40 / -30 | 32% left, +156 / -594 |
| Pooled social | 36% left, +97 / -53 | 33% left, +444 / -1,156 |

Both plans clear 30% in every channel; neither clears 40% in the stores with X 70 and 200. The operator view shows the headroom at 30% and at 40% for every cell. On a cloud host the same prices clear 30% at launch, growth and scale (see [CLOUD-MARGIN](CLOUD-MARGIN.md); a test checks it).

## The own-keys plan (modelled, off, unpriced)

For a cheaper hosted plan where the customer brings their own developer apps and keys: storage only, no shared-app allowance, so no per-post cost to us. **It is not offered and has no price: the owner withdrew the earlier price approval on 2026-12-11.** The code is behind `SHOUTFETTI_CP_OWN_KEYS=1` (off), it is not on the pricing page, billing cannot assign it (no price), and the operator can still comp it. It assumes the usual fixed cost, storage at the planning cost and 50 cents a month for set-up help. A workspace on this plan is given no shared apps and shows the customer's own client id and secret forms.
