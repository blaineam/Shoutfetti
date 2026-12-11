# Sign-up and billing for the managed edition (design only)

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
