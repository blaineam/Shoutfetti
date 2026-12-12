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

- **Who does what.** The shared licensing service (`blaineam/Licensing`) owns checkout, the payment webhook and every entitlement write, and holds the only payment key. This service holds **no payment key and no card**, and its only webhook part is a pass-through (`POST /v1/webhooks/stripe` on its own address is forwarded byte for byte to the licensing service, which checks the signature; the body is never parsed or logged here): it shows the entitlement and sends the customer to the licensing service's hosted pages. Test mode is enforced at the licensing service.
- **What they see:** plan, state (`trial`, `active`, `grace`, `expired`, `refunded`, `store`), the period end, monthly or yearly, whether it is set to cancel, and usage against the plan's limits (storage, each network's allowance), from the usage meter. Every plan screen carries the optional-support note and "nothing is deleted when a plan ends" (paused and read-only; export and move stay available).
- **What they can do:** `POST /cp/api/plan/checkout {plan, period}` asks licensing `POST /v1/checkout` for plan id `<plan>-<monthly|yearly>` and returns the hosted checkout address; `POST /cp/api/plan/portal` asks `POST /v1/portal` for the Customer Portal, where **switching plan, cancelling, resuming, payment method and invoices all happen** (there is no call of our own for them, so the screen shows one "Manage subscription" button). Delete-workspace and export are linked from the same screen.
- **Quota check:** checkout for a plan whose storage is smaller than what the workspace holds is refused with a plain 409 before licensing is asked. A switch made in the portal cannot be pre-checked; the view reports `overQuota` and uploads stop until the workspace is under the new plan's storage (nothing is deleted).
- **Entitlement is the source of truth** (`GET /v1/accounts/:id/entitlement`: status, plan, tier, interval, cancel_at_period_end, manage_url, source stripe/apple/play/comp). Polled every 15 minutes and straight after checkout returns; an active or grace entitlement for a sold tier assigns that plan (a paid assignment beats a comp); a lapsed customer who had paid is paused, never deleted. App Store and Google Play customers get `state: "store"`, a `manageUrl`, and every web action refused server-side.
- **Switch:** `SHOUTFETTI_CP_BILLING_OPEN=1` lets customers start checkout and the portal; it is `0` until the owner has set up test mode at the licensing service. Prices live in the payment provider (set by the owner per plan id), so the offers shown here must match them: the plan table in `usage.ts` is what the margin check cleared.
- **Operator:** the admin view keeps showing plan, status and usage only.
- **Owner steps, in order** (the licensing service's own list is its docs/OPERATIONS.md, "Stripe test-mode setup"): (1) deploy the licensing service (not deployed anywhere yet; the owner chooses where: the NAS, on the same docker network as this stack so `SHOUTFETTI_CP_LICENCE_URL=http://licensing:8787`, or its LAN address; everything stays private: the public webhook address is this service's own `/v1/webhooks/stripe`, which forwards it, so no separate public route or tunnel entry is needed for licensing); (2) in Stripe TEST mode create four recurring prices (Starter $6.99 a month and $74.99 a year; Pooled social $14.99 and $159.99, the same in the stores) and put each id into that plan's `stripePriceIds` in its `catalog.json` (`starter-monthly`, `starter-yearly`, `pooled-social-monthly`, `pooled-social-yearly`); (3) at the licensing host's `.env` (0600): `STRIPE_SECRET_KEY` = the test key (`sk_test_`/`rk_test_` only), `CHECKOUT_ALLOWED_ORIGINS=https://shoutfetti.wemiller.com`; (4) make a service token there (`node scripts/keygen.ts token service shoutfetti-cp`, printed once) and put it in this stack's root-only `deploy/managed/secrets/licence.key`; (5) add the Stripe test webhook endpoint `https://shoutfetti.wemiller.com/v1/webhooks/stripe` (this service forwards it) with the events listed in its docs and copy the signing secret into its `.env`; (6) in the Stripe test-mode Customer Portal enable cancel at period end, payment method update and plan switching between those prices, and save once; (7) set `SHOUTFETTI_CP_LICENCE_URL` and `SHOUTFETTI_CP_BILLING_OPEN=1` here and deploy; (8) one test purchase with a Stripe test card, a cancel and a refund, and check the plan follows. Nothing has run against real Stripe yet.

## Sign-up

- **Open sign-up, paid from the start** (owner decision, 2026-12-10). There is no free managed tier; the free option is self-hosting.
  Email address, then a link, then a passkey on the new workspace's own origin, then a plan. Passkeys only, as today.
- Texting is open on the customer's own phone or carrier account, with the operator's per-workspace off switch ([texting policy](MANAGED-TEXTING-POLICY.md)). Open sign-up also needs the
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

## Taking a complimentary plan away

A complimentary plan (the owner's own workspace, a gift, or `SHOUTFETTI_CP_DEFAULT_PLAN`) has no subscription behind it, so the plan page shows it as active with no checkout. The operator list shows **Remove complimentary plan** on such a workspace (API: `POST /cp/admin/api/workspaces/:id/uncomp` with a `reason`, operator only, audited as `plan.uncomp`). The workspace goes back to the free trial; nothing is deleted and it is not paused. It never touches a paid assignment and is refused (409) for an account with an active or grace Stripe, App Store or Play licence. A workspace with no complimentary plan, or already on the trial, is a no-op. The same effect without the button: `POST /cp/admin/api/workspaces/:id/comp` with `{"plan":"trial","reason":"..."}`.
