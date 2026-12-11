# Sign-up and billing for the managed edition (design only)

Nothing here is built. It is written so the owner can decide and so the code, when written, has one place to follow. Self-hosting
stays free forever; the managed edition charges for **running it for you**, not for the software.

## Every paid surface says this

Every place that asks for money (pricing page, sign-up, checkout, the credits screen, store or site copy, the invoice email) carries
the optional-support note, in all nine languages the app supports:

> Paid features are completely optional. Paying funds new features and the fixes each new device or operating system update
> requires. Shoutfetti is made and kept up by one person, in spare time, alongside more than twenty other apps, and it does not
> earn enough to live on. If you find it useful, your support is appreciated. The free, self-hosted app stays free either way.

Reuse the portfolio wording and translations; do not write new copy per page. For the managed edition add one line that is true for
it: **you can leave at any time and take your data with you (export, or move to your own copy: [moving](guide/28-move-to-another-instance.md))**.

## Sign-up

- **Invite-only first.** An invitation is a single-use link made by the owner in the control plane; it creates the workspace and lets
  the person register a passkey. No open registration until the social approvals and the [texting policy](MANAGED-TEXTING-POLICY.md)
  allow it. This is the whole pilot (the owner's mother first).
- **Later, open sign-up** on the managed site: email address, then a link, then a passkey on the new workspace's own origin.
  Passkeys only, as today. No passwords.
- Terms and privacy accepted at creation, with the text of [what operator access means](MANAGED.md#what-the-managed-edition-protects-and-what-it-does-not).
- A workspace without a payment method stays on the free tier (below) or is suspended; never silently deleted. Deleting is the
  customer's action, and it shreds the keys.

## Billing, on the web

Billing happens on the web only (Stripe), never inside an iOS or Mac App Store app, so store billing rules do not apply. The apps may
link to the site; check each store's current rule before adding a link inside an app. *To confirm.*

- **Stripe Checkout** for the first purchase and **Stripe Customer Portal** for changing, cancelling and invoices. Shoutfetti stores
  only the Stripe customer id and the plan, never a card. Webhooks (signature checked, replay-safe, idempotent by event id) are the only
  thing that changes a plan.
- **A monthly plan** that covers the workspace itself (storage, scheduled posting, email to a stated number of contacts, the calendar,
  flyers). Prices are an owner decision; do not publish numbers from this document.
- **Usage-based credits for sending.** Sending costs us money per message (mail provider) and, for X, per post. So sending draws from
  a **prepaid credit balance** bought in packs through Checkout:
  - one ledger per workspace in the control plane (append-only: purchases, spends, refunds, adjustments), never in the workspace file;
  - the sender reserves credit before sending a batch and releases the unused part afterwards, so a crash cannot bill twice or send free;
  - an empty balance **pauses sending with a plain message**; it never sends and bills later, and it never deletes anything;
  - posting through the customer's own SmartPost, mail or developer-app account costs no credits (their provider bills them);
  - texting has no credits yet because texting is off ([policy](MANAGED-TEXTING-POLICY.md)).
- **Refunds and disputes** are handled by the owner in Stripe; a dispute pauses sending, not the workspace's data.
- **Tax and invoices** through Stripe Tax if the owner chooses; a business entity and tax registration are owner decisions.

## Free tier

A free managed tier is **not** assumed. The free option is self-hosting, which is complete. A small free managed allowance is an owner
decision because every managed workspace costs us a process, storage and support time.

## What the control plane stores

Workspace id, name, origin, plan, Stripe customer id, credit ledger, flags (texting, limits), invitation state, an audit log of
operator actions on a workspace. It stores **no** workspace content and no credentials, so it can be read for support and billing
without opening anyone's data.

## Decisions needed (owner)

- Prices and credit pack sizes; whether any free managed allowance exists.
- Business entity, tax handling, and the Stripe account to use.
- Whether open sign-up ever happens, and the conditions (see the texting policy and the social approvals).
- The operator-access policy (who may open a workspace, when, logged).
