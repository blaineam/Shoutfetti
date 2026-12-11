# Sign-up and billing for the managed edition

Nothing here is built except a plan field and a manual comp (`UsageMeter.comp`, recorded with a reason, used for the owner's own workspace, gifts and the launch default before prices exist). No payment code exists. It is written so the owner can decide and so the code, when written, has one place to follow. Self-hosting
stays free forever; the managed edition charges for **running it for you**, not for the software.

## Every paid surface says this

Every place that asks for money (pricing page, sign-up, checkout, the credits screen, store or site copy, the invoice email) carries
the optional-support note, in all nine languages the app supports:

> Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update
> requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty-four other apps, and it does not
> earn enough to live on. If you find it useful, your support is appreciated. The free app stays free either way, and self-hosting Shoutfetti stays free forever.

Reuse the portfolio wording and translations; do not write new copy per page. For the managed edition add one line that is true for
it: **you can leave at any time and take your data with you (export, or move to your own copy: [moving](guide/28-move-to-another-instance.md))**.

## Plan and billing inside the dashboard (built; payments are the licensing service's, test mode only)

A signed-in customer manages their plan from the app's Settings: `GET /cp/api/plan` returns one typed view (the UI's `PlanView` plus `offers`, `can`, `notes`, `manageUrl`, `complimentary`, `overQuota`).

- **Who does what.** The shared licensing service (`blaineam/Licensing`) owns checkout, the payment webhook and every entitlement write, and holds the only payment key. This service holds **no payment key, no webhook endpoint and no card**: it shows the entitlement and sends the customer to the licensing service's hosted pages. Test mode is enforced at the licensing service.
- **What they see:** plan, state (`trial`, `active`, `grace`, `expired`, `refunded`, `store`), the period end, monthly or yearly, whether it is set to cancel, and usage against the plan's limits (storage, each network's allowance), from the usage meter. Every plan screen carries the optional-support note and "nothing is deleted when a plan ends" (paused and read-only; export and move stay available).
- **What they can do:** `POST /cp/api/plan/checkout {plan, period}` asks licensing `POST /v1/checkout` for plan id `<plan>-<monthly|yearly>` and returns the hosted checkout address; `POST /cp/api/plan/portal` asks `POST /v1/portal` for the Customer Portal, where **switching plan, cancelling, resuming, payment method and invoices all happen** (there is no call of our own for them, so the screen shows one "Manage subscription" button). Delete-workspace and export are linked from the same screen.
- **Quota check:** checkout for a plan whose storage is smaller than what the workspace holds is refused with a plain 409 before licensing is asked. A switch made in the portal cannot be pre-checked; the view reports `overQuota` and uploads stop until the workspace is under the new plan's storage (nothing is deleted).
- **Entitlement is the source of truth** (`GET /v1/accounts/:id/entitlement`: status, plan, tier, interval, cancel_at_period_end, manage_url, source stripe/apple/play/comp). Polled every 15 minutes and straight after checkout returns; an active or grace entitlement for a sold tier assigns that plan (a paid assignment beats a comp); a lapsed customer who had paid is paused, never deleted. App Store and Google Play customers get `state: "store"`, a `manageUrl`, and every web action refused server-side.
- **Switch:** `SHOUTFETTI_CP_BILLING_OPEN=1` lets customers start checkout and the portal; it is `0` until the owner has set up test mode at the licensing service. Prices live in the payment provider (set by the owner per plan id), so the offers shown here must match them: the plan table in `usage.ts` is what the margin check cleared.
- **Operator:** the admin view keeps showing plan, status and usage only.
- **Owner steps** (in order) are in the report to the parent session and in [hosted prices](MANAGED-PRICING.md): create the monthly and yearly prices in the provider's test mode; put their ids in the licensing catalog under `starter-monthly`, `starter-yearly`, `pooled-social-monthly`, `pooled-social-yearly`; test key file and webhook endpoint at the licensing deployment; enable cancel and plan switching in the provider's portal settings; allow this service's origin in `CHECKOUT_ALLOWED_ORIGINS`; then set `SHOUTFETTI_CP_BILLING_OPEN=1` here.

## Sign-up

- **Open sign-up, paid from the start** (owner decision, 2026-12-10). There is no free managed tier; the free option is self-hosting.
  Email address, then a link, then a passkey on the new workspace's own origin, then a plan. Passkeys only, as today.
- Texting stays off until the [texting policy](MANAGED-TEXTING-POLICY.md) is done, whoever signs up. Open sign-up also needs the
  terms, privacy page and abuse handling in place first, because we will not know our customers.
- Terms and privacy accepted at creation, with the text of [what operator access means](MANAGED.md#what-the-managed-edition-protects-and-what-it-does-not).
- A workspace that stops paying is paused, never silently deleted. Deleting is the customer's action, and it shreds the keys.

## Billing, on the web

Billing happens on the web only (Stripe), never inside an iOS or Mac App Store app. Check each store's rule before linking from an app. *To confirm.*

- **Stripe Checkout** for the first purchase and **Customer Portal** for changing, cancelling and invoices. Shoutfetti stores only the
  Stripe customer id and the plan, never a card. Webhooks (signature checked, idempotent by event id) are the only thing that changes a plan.
- **Plans and the meter come first, prices later.** The plan table and the per-tenant meter with hard quotas are built
  (`src/server/managed/usage.ts`). **No prices are set and no billing is built until the owner confirms prices.** A plan with no
  confirmed price cannot be assigned, and `planProblems` refuses any plan whose worst case does not leave the required margin.
- **Customers pay for running Shoutfetti, not for sending.** Texting, email and social are their own accounts (bring your own), so
  there are no sending credits for them. Credits (prepaid, one append-only ledger in the control plane) exist only for a pooled
  service we choose to offer, and for pass-through of a per-use network such as X. An empty balance pauses that, with a plain message.
- **Refunds and disputes** are handled by the owner in Stripe; a dispute pauses the workspace's pooled usage, not its data.
- **Tax and invoices** through Stripe Tax if the owner chooses.

## Free tier

None. Self-hosting is the free option and stays free forever.

## What the control plane stores

Workspace id, name, origin, plan, Stripe customer id, credit ledger, flags (texting, limits), usage counts, an audit log of
operator actions on a workspace. It stores **no** workspace content and no credentials, so it can be read for support and billing
without opening anyone's data.

## Decisions needed (owner)

- Prices, then (only if a pooled service is offered) credit pack sizes. The meter and quotas wait for these.
- Business entity, tax handling, and the Stripe account to use.
- Which, if any, social networks to pool (see [credentials](MANAGED-CREDENTIALS.md#a-pooled-social-service-only-where-it-pays)).
- The operator-access policy (who may open a workspace, when, logged).
