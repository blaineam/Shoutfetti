# Margin on a cloud host (analysis, not enforced)

Question: do the candidate plan prices still clear the 30% floor (ideally 40%) when the service runs on a cloud host instead of the NAS?
Nothing here changes `usage.ts`, a price, a limit or a deployment. Read with [SCALING](SCALING.md) and [MANAGED-PRICING](MANAGED-PRICING.md).

## What replaces the flat 100 cents

`usage.ts` assumes 100 cents a month per workspace for "the share of the server and its upkeep" (plus 1 cent of sign-in mail). On a cloud host it
becomes named lines per workspace per month. **Every input is an assumption unless a source is given; none is a real invoice.**

| Line | How it is computed | Input and where it comes from |
|---|---|---|
| Compute share | node price ÷ registered workspaces one node carries | Node: **assumed $25 a month** for a 16 GB machine (a cached Hetzner page lists a 16 GB Arm server at about €16 to €21 excl. VAT; the cached pages disagreed, so this is a round-up, not a quote). Running capacity: 40 processes (the code's pool size; about 0.3 GB each measured once). Running share *r* of registered workspaces: **assumed 10% to 50%**, never measured. So 80 to 400 registered per node. |
| Shared fixed | control plane machine, database, backup-storage base fee, ÷ registered workspaces | **Assumed $15 a month** (about the published object-storage base of €6.49 for 1 TB plus 1 TB egress, and a small machine at about €6 to €7). |
| Storage | stored GB × 3 cents a GB-month | Already in `usage.ts` (an existing planning figure, above object-storage list prices). Applied at the plan ceiling (2 GB, 5 GB) as the worst case; the one workspace measured holds 0.65 GB. |
| Backups | stored GB × 2 copies × about 0.7 cents a GB-month | Hetzner object storage about €6.35 a TB-month beyond the base (derived from the published €0.0087 per TB-hour, 730 hours; cached page). Two copies is an assumption. |
| Egress | pooled media GB × 9 cents (existing worst case) | Unchanged. A cached Hetzner page says EU servers include 20 TB of traffic, so real cost is likely far lower; the 9 cents is the hyperscaler-style worst case. Starter has no media cap in the model. |
| Mail | 1 cent | Unchanged. |

Scenarios (cents per workspace per month, all assumption-driven):

| Scenario | Compute | Shared fixed | Backups (Starter / Pooled) | Total infra (with 1c mail) Starter / Pooled |
|---|---|---|---|---|
| Launch: 50 workspaces on one node | 50 | 30 | 2.8 / 7 | 84 / 88 |
| Growth: 400 workspaces, *r* = 50% (80 per node) | 31 | 3.8 | 2.8 / 7 | 39 / 43 |
| Scale: 4,000 workspaces, *r* = 10% (400 per node) | 6.3 | 0.4 | 2.8 / 7 | 10 / 15 |

The flat 100 cents is about right at launch and about twice what growth needs. **Launch is a fixed-cost problem, not a per-workspace one.**

## Margin at full allowance use, store cut 30%, small-business 15%, web card fee (2.9% + 30c); 4% reserve

Monthly / yearly. The store column is the binding one: the lowest of the stores is shown. Worst case = every quota used all month.

| Price set | Plan | Launch store 30% | Growth store 30% | Scale store 30% | Launch store 15% | Launch web |
|---|---|---|---|---|---|---|
| Store-level $8.99/$99.99 | Starter | 44 / 43 | 49 / 48 | 52 / 51 | 59 / 58 | 68 / 69 |
| Store-level $17.99/$209.99 | Pooled social | 42 / 41 | 45 / 44 | 46 / 46 | 57 / 56 | 68 / 68 |
| Middle $6.99/$74.99 | Starter | 38 / 35 | 45 / 42 | 49 / 47 | 53 / 50 | 61 / 62 |
| Middle $14.99/$159.99 | Pooled social | 37 / 34 | 40 / 37 | 42 / 39 | 52 / 49 | 62 / 61 |
| SmartPost-match $6.99/$66.99, X 62 | Starter | 40 / 33 | 46 / 41 | 50 / 46 | 55 / 48 | 63 / 60 |
| SmartPost-match $14.99/$144.99, X 194 | Pooled social | 38 / 31 | 41 / 35 | 43 / 37 | 53 / 46 | 63 / 58 |
| Web $5.99/$59.99 (X 70) | Starter | 33 / **27** | 41 / 36 | 46 / 42 | 48 / 42 | 56 / 54 |
| Web $12.99/$129.99 (X 200) | Pooled social | 33 / **26** | 36 / 30 | 39 / 33 | 48 / 41 | 58 / 53 |

Reading it:
- **30% holds on cloud in every case except the web prices sold in the stores** (the yearly price fails at launch, and Pooled social yearly is exactly at 30% at growth). This agrees with the NAS finding.
- **40% on the store path** holds for the store-level prices at every stage. The middle prices reach it for Starter from growth on; Pooled social yearly never reaches it at the current X allowance (39% even at scale).
- The web path clears 50% everywhere above, and the 15% small-business store rate clears 40% everywhere above, but 15% needs the owner to apply to each store's programme and meet its conditions, so 30% stays the planning figure.

## Break-even

Break-even workspaces: registered workspaces needed so one node plus the shared fixed cost fits the infra room left at the level, at full allowance use on the store 30% path (the strictest). Break-even GB is not binding: even at the plan ceilings (2 and 5 GB) storage never comes first; X posts do.

| Price set | Plan | Break-even workspaces at 30% | at 40% |
|---|---|---|---|
| Store-level | Starter / Pooled social | 22 / 15 | 40 / 39 |
| Middle | Starter / Pooled social | 37 / 31 | 84 / never |
| SmartPost-match | Starter / Pooled social | 41 / 43 | 95 / never |
| Web | Starter / Pooled social | 62 / 101 | 264 / never |

"Never" means the plan's own X cost and the store cut already use the whole room at 40%, whatever the infrastructure costs.

## Smallest fixes where a price misses

- **Middle Pooled social yearly at 40% on the store path:** cut X from 200 to about 144 at launch (about 174 at growth, 193 at scale), or raise the yearly price. The 30% floor needs nothing.
- **Middle Starter at 40% at launch:** X 70 to about 48 (monthly alone: 61). Nothing is needed from growth on.
- **Web prices in the stores:** at 30% the yearly prices need Starter X 70 to 48 and Pooled social X 200 to 164 (see the earlier note), or a higher yearly store price. Cloud adds nothing to that gap beyond launch.
- **Launch cost:** if the first month's fixed cost looks too high, start with a smaller node; this analysis has not priced one.

## What real invoices would replace

The node price and its real capacity (running count, memory per workspace under load, unlock bursts); the running share *r* (measure it); the fixed costs actually paid; the backup object-storage price and the number of copies kept; real egress; the 3 cents a GB storage figure; and the X prices, which are third-party figures not confirmed against X's own pages. Until then the table is the arithmetic of the assumptions above, not a forecast.
