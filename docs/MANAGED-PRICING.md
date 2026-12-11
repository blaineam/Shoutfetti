# Hosted prices and the margin check

Prices were confirmed by the owner on 2026-12-11. The code (`src/server/managed/usage.ts`) refuses to treat a plan as sellable unless its worst case, every quota used to the last unit, leaves at least 30% of the price after costs. `test/managed-usage.test.ts` runs that check on the shipped plans, so a price or quota change that breaks the margin fails the build.

| Plan | Monthly | Yearly | Quota |
|---|---|---|---|
| Trial | free | | 512 MB storage (a hard ceiling) |
| Starter | $5.99 | $59.99 | 2 GB storage; customers bring their own accounts |
| Pooled social | $12.99 | $129.99 | 5 GB storage, 300 shared posts a month, 3 GB shared media a month |

## Worst case against price

The figures are cents. "Worst case" means the customer uses every quota in full, every month.

| Plan | Usage | Fixed | Payment fee | Worst case | Price | Margin left |
|---|---|---|---|---|---|---|
| Starter, monthly | 6.0 | 101 | 47.4 | 154.4 | 599 | 74% |
| Starter, yearly (12 months) | 72.0 | 1,212 | 204.0 | 1,488 | 5,999 | 75% |
| Pooled social, monthly | 342.0 | 101 | 67.7 | 510.7 | 1,299 | 61% |
| Pooled social, yearly (12 months) | 4,104.0 | 1,212 | 407.0 | 5,723 | 12,999 | 56% |

Both plans clear 30% with room. The pooled plan breaks the 30% line if a shared post costs us more than about 2.3 cents (see below), so that is the number to watch.

## Where each figure comes from

These are planning figures, not invoices: no provider bill exists yet for the hosted edition, which runs on the owner's own server. They are set high on purpose, and each must be replaced by the real invoice figure when one exists (then the check is run again).

- **Storage, $0.03 per GB-month.** Object storage lists at $0.015 to $0.023 per GB-month, so this still fits a dearer disk. The server's own disk is already paid for.
- **Shared media, $0.09 per GB.** The usual cloud egress rate, used as the worst case.
- **Shared post, 1 cent.** The networks charge nothing per post, so this covers the shared app's compute and checking. X is never shared, because it bills each post.
- **Fixed, 101 cents a month.** One cent for sign-in mail (about ten a month at $0.10 per 1,000) and 100 cents for the share of the server and its upkeep.
- **Payment fee, 2.9% + 30 cents per charge,** an estimate of the processor's published rate. A yearly plan is one charge, so it carries one fee.

## Not covered

- No billing is built: nobody is charged. New sign-ups still get the trial, and a plan with no price cannot be assigned as a paid plan.
- Refunds, tax and chargebacks are not in the figures.
- If real costs turn out higher (a post above 2.3 cents, storage above about $0.80 per GB-month on the pooled plan), trim the quota or raise the price rather than lowering the margin.

## Shared apps: what the owner must do

The shared developer apps change the plan economics (the trial and every plan have a monthly allowance per network). Worst case per month, from
`worstCase` with the planning costs in `src/server/managed/usage.ts`, payment fee and the 101-cent fixed cost included:

| Plan | Price | Worst-case cost | Margin |
| --- | --- | --- | --- |
| Starter | $5.99 / mo, $59.99 / yr | $3.04 / $32.88 | 49% / 45% |
| Pooled social | $12.99 / mo, $129.99 / yr | $6.61 / $75.23 | 49% / 42% |

All pass the 30% floor. **The worst case is dominated by X.** X pay-per-use bills $0.015 a post and $0.20 a post that contains a link (read from X's own
price page on 2026-12-11; the English page did not load, so confirm in the developer console). A link post counts 14 units here. The margin is thin against X: if a unit costs more than about 1.94 cents (a plain post at 1.94 c instead of 1.5 c, a 29% rise), Pooled social falls under 30%, and Starter at 2.26 c (a 51% rise). Either lower the X allowance (Pooled 300 → 200 keeps it above 30% up to about 2.9 c) or raise the price. Whole-service ceiling: 3,000 units is $45 a month in total.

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
