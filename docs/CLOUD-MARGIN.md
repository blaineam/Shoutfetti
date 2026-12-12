# Margin on a cloud host (analysis, not enforced)

Question: do the candidate plan prices still clear the 30% floor (ideally 40%) on a cloud host as well as on the NAS?
Nothing here changes `usage.ts`, a price, a limit or a deployment. Read with [SCALING](SCALING.md) and [MANAGED-PRICING](MANAGED-PRICING.md).
Prices come from the vendor pages read on **2026-12-11** (note `CLOUD-PRICES.md`, kept with the session notes, with URL, unit and currency per figure);
each input below is marked **sourced** or **assumption**. These are not invoices.

## What replaces the flat 100 cents

The NAS model (what `usage.ts` enforces today) charges 101 cents a month per workspace (100 for "server and upkeep" and 1 for mail), 3 cents per stored GB and 9 cents per GB of pooled media sent.
On a cloud host those become named lines (cents per workspace per month):

| Line | How it is computed | Input |
|---|---|---|
| Compute share | node price ÷ registered workspaces per node | **Sourced:** Hetzner CAX31 (8 vCPU Arm, 16 GB, 160 GB) €21.49 a month excl. VAT. **Assumption:** €1 = $1.10; the node carries 40 running processes (the code's pool size; about 0.3 GB each, measured once on the NAS) and 10% to 50% of registered workspaces run at once (never measured), so 80 to 400 registered per node. |
| Shared fixed | control-plane machine + object-storage base fee, ÷ all registered workspaces | **Sourced:** Hetzner CX23 €5.99 + Object Storage base €6.49 (1 TB storage and 1 TB egress included) = €12.48. **Not priced:** a load balancer or monitoring (the tunnel replaces the first; the second is assumed free). |
| Storage | stored GB × 2 copies × object-storage rate | **Sourced:** Hetzner Object Storage €0.0087 per TB-hour, about €6.4 per TB-month at 730 hours (the page prints no monthly figure; that is arithmetic). **Assumption:** media lives in object storage with one backup copy, two copies in all. About 0.69 cents per GB-month a copy. The existing 3 cents a GB is kept in the NAS column. |
| Egress | pooled media GB × rate | **Sourced:** Hetzner EU servers include at least 20 TB; overage printed as €1.00 per TB (unit as printed: "per hour", unresolved). About 0.11 cents a GB. The existing 9 cents is kept in the NAS column. |
| Mail | 1 cent | Unchanged. |

Scenarios, infra per workspace excluding storage and egress: **Launch** 50 workspaces on one node = 47 compute + 27 fixed + 1 = 75 cents; **Growth** 400 workspaces, half running (80 a node) = 30 + 3.4 + 1 = 34 cents; **Scale** 4,000 workspaces, a tenth running (400 a node) = 6 + 0.3 + 1 = 7 cents.

**The design matters more than the price.** All of the above assumes media sits in object storage (not built yet, see SCALING step 8). If media stays on the node's 160 GB disk, disk becomes the limit (about 215 ordinary workspaces at the measured 0.65 GB, 70 at the 2 GB Starter ceiling, 28 at the 5 GB Pooled ceiling) and the cost of a stored GB is the node price over its free disk, about 17 cents a GB-month. At the plan ceilings that adds about 31 cents (Starter) and 78 cents (Pooled social) a month: roughly 4 to 5 points of margin, enough to push several Pooled social cells below the figures shown.

## Margin at full allowance use (monthly / yearly), 4% reserve

Store 30% is Apple's standard rate in its first subscription year (implied by "70% net"; Apple's pages did not print "30%") and the planning worst case. Store 15% is the Apple Small Business rate (published, 15%, under $1M proceeds) and Google's subscription rate (published 15%; in the US a 10% + 5% billing-fee regime also appears and the page extraction was unclear). Web is 2.9% + 30 cents.

| Price set | Plan | NAS store 30% | Launch store 30% | Growth store 30% | Scale store 30% | NAS store 15% | Launch store 15% | NAS web | Launch web |
|---|---|---|---|---|---|---|---|---|---|
| Store-level $8.99/$99.99 | Starter | 42 / 41 | 46 / 44 | 50 / 49 | 53 / 52 | 57 / 56 | 61 / 59 | 66 / 67 | 69 / 71 |
| Store-level $17.99/$209.99 | Pooled social | 41 / 41 | 45 / 44 | 47 / 47 | 49 / 48 | 56 / 56 | 60 / 59 | 67 / 68 | 70 / 71 |
| **Middle $6.99/$74.99** | Starter | 36 / 32 | 40 / 37 | 46 / 43 | 50 / 48 | 51 / 47 | 55 / 52 | 58 / 59 | 63 / 63 |
| **Middle $14.99/$159.99** | Pooled social | 36 / 33 | 40 / 37 | 43 / 40 | 45 / 42 | 51 / 48 | 55 / 52 | 62 / 60 | 66 / 64 |
| SmartPost-match $6.99/$66.99, X 62 | Starter | 37 / 30 | 41 / 35 | 47 / 43 | 51 / 48 | 52 / 45 | 56 / 50 | 60 / 57 | 64 / 62 |
| SmartPost-match $14.99/$144.99, X 194 | Pooled social | 37 / 30 | 41 / 35 | 44 / 39 | 46 / 41 | 52 / 45 | 56 / 50 | 62 / 57 | 66 / 62 |
| Web $5.99/$59.99 | Starter | 31 / **24** | 35 / **29** | 42 / 38 | 47 / 43 | 46 / 39 | 50 / 44 | 53 / 50 | 57 / 56 |
| Web $12.99/$129.99 | Pooled social | 32 / **25** | 37 / 31 | 40 / 35 | 42 / 37 | 47 / 40 | 52 / 46 | 57 / 52 | 61 / 58 |

Cloud is **better** than the NAS model in every row, because Hetzner includes 20 TB of traffic, object storage costs less per GB than the 3 cents the model assumes, and the 75-cent launch share is below the flat 101. The NAS column is therefore the stricter test, and it is what the code enforces.

Reading it:
- **30%:** every set clears it on the cloud at every stage, **except the web prices sold in the stores**: the yearly store price fails on the NAS (24% and 25%) and for Starter at launch (29%). The middle, SmartPost-match and store-level sets all clear 30% on the NAS and on the cloud, with the SmartPost-match yearly cells at exactly 30% on the NAS.
- **40% on the store 30% path:** the store-level set clears it everywhere. The middle set misses 40% on the NAS (both plans) and at launch (yearly 37%), and clears it from growth on (Pooled social yearly exactly 40%). The web path clears 50%, and the 15% store cut clears 40% except the web prices on the NAS yearly.

## Smallest fixes where a price misses

Most X posts the plan can offer at the level, store 30% path, monthly and yearly together. "Now" is today's allowance.

| Set | Plan | Now | 30%: NAS / Launch / Growth | 40%: NAS / Launch / Growth / Scale |
|---|---|---|---|---|
| Middle | Starter | 70 | 78 / 97 / 125 | **36** / **55** / 83 / 101 |
| Middle | Pooled social | 200 | 224 / 264 / 292 | **135** / **175** / 203 / 221 |
| SmartPost-match | Starter | 62 | 62 / 81 / 109 | **25** / **44** / 72 / 90 |
| SmartPost-match | Pooled social | 194 | 194 / 234 / 262 | **114** / **154** / **181** / 199 |
| Web | Starter | 70 | **48** / 67 / 95 | 15 / 34 / 62 / 79 |
| Web | Pooled social | 200 | **164** / 204 / 232 | 92 / 132 / 160 / 178 |

So, for the middle set, 30% needs nothing. For 40% it needs Starter X 70 → 36 (NAS) or 55 (cloud launch), and Pooled social 200 → 135 (NAS) or 175 (launch), unless the yearly price rises instead; from growth on no cut is needed. Web prices in the stores need Starter 70 → 48 on the NAS.

## Break-even

Registered workspaces needed so one node plus the shared fixed cost fits the room left at the level (full allowance use, strictest store 30% path). Storage never binds with media in object storage: even at the 2 GB and 5 GB ceilings it costs about 3 and 7 cents of 40 to 320 cents of room. "Never" means the plan's own X cost and the store cut already use all the room at 40%.

| Set | Plan | At 30% | At 40% |
|---|---|---|---|
| Store-level | Starter / Pooled social | 20 / 12 | 35 / 26 |
| Middle | Starter / Pooled social | 33 / 22 | 70 / 98 |
| SmartPost-match | Starter / Pooled social | 36 / 28 | 78 / 250 |
| Web | Starter / Pooled social | 53 / 46 | 177 / never |

## Where the sources disagree or are weak

- Hetzner CX/CAX product rows said "currently unavailable" when read, and are EU-only; the CAX31 price used is the one printed.
- Hetzner backups: "20% of the server price" in the FAQ, but the product page's "from €1.098" matches 20% of a €5.49 server only. Server-image backups are not used here; workspace backups are the two object-storage copies.
- Hetzner overage unit is printed "per hour"; irrelevant below the 20 TB included.
- Cloudflare R2 ($0.0185 per GB-month from 2027, free egress) and Backblaze B2 ($6.95 per TB on one page, $5 on another) were read but not used: Hetzner was the cheapest sourced option and the B2 pages conflict. Using R2 would cost about 1.85 cents a GB-month a copy, about 2.7 times the figure used, still small against the room.
- Apple does not print "30%"; Google's US subscription fee is 10% + 5%, not a flat 15%.
- The X prices (1.5 cents a post, 20 cents with a link) are third-party figures, never confirmed on X's own pages, and X dominates every plan's cost.

## What real invoices would replace

The node's availability and real capacity; the running share (measure it first); the exchange rate; a load balancer and monitoring if used; whether media really moves to object storage; the number of backup copies; real egress; and the X prices.
