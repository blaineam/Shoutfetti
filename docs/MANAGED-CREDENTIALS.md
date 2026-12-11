# Credentials and developer apps in the managed edition

Checked 2026-12-10 against this repository, not against the networks' current rules. Anything marked *to confirm* has not been
read from the network's own documentation for this purpose.

## Where credentials live

Every credential Shoutfetti uses is stored sealed in the database of the workspace that entered it: Twilio and Telnyx keys, the mail
server login, the SmartPost token, each network's client ID and secret, and each connected account's token. In the managed edition
each workspace has its own database and its own secrets key, so **credentials are per workspace by construction**: another workspace
cannot read or use them, and deleting a workspace destroys them (see [keys](MANAGED.md#keys)).

Two things were global and are not any more: the workspace id (now `db.workspace`) and, in managed mode, the passphrase vault
(replaced by the key service). Nothing else needed to move.

## The model: bring your own

Decided by the owner on 2026-12-10: **customers bring their own credentials**, texting, email and (by default) social. We never front a
variable cost. A managed social-API service exists only where it turns a profit, with a hard per-tenant quota (below).

## Two kinds of credential

1. **Account credentials**: the customer's Twilio or Telnyx account, mail server, SmartPost token, Bluesky app password. These are
   always the customer's own. We never lend ours.
2. **A developer app** that a network requires before anyone can sign in through it (the client ID and secret). The self-hosted
   guides have each owner make their own. In the managed edition a customer could do the same, or we could run **one Shoutfetti app
   per network** that every customer signs in through. A shared app needs the network's approval of *us*, which only the owner can
   apply for.

## Which networks could use a shared Shoutfetti app

| Network | What a developer app is for | Shared Shoutfetti app possible? | What the customer's own app means |
| --- | --- | --- | --- |
| Facebook and Instagram (Meta) | Sign-in and posting to Pages and Instagram business accounts | Yes in principle, but needs Meta **app review and business verification** for the permissions used, and Meta ties an app to one business. *To confirm.* | The customer makes a Meta app in development mode; only they and the people they add can use it, so no review. This is what the self-hosted guide does and it works for a managed customer too, with a longer setup. |
| Threads | Same (Meta, Threads API) | Same as Meta: app review for other people. *To confirm.* | A development-mode app with the customer as tester. |
| X | Pay-per-post API | A shared app is possible, but X bills posts to the **app owner's** developer account, so we would be paying for every customer's posts and must pass the cost on (it fits the credits in the [billing design](MANAGED-BILLING.md)). *To confirm.* | The customer's own developer account and credit; X bills them directly. |
| YouTube | Upload via Google Cloud OAuth | A shared project needs Google's **OAuth verification and a YouTube API audit** (an unaudited project's uploads stay private). | The customer's own Google Cloud project; videos stay private until *their* project passes the audit, which is not realistic for most customers. SmartPost is the practical route to public YouTube posts today. |
| TikTok | Content Posting API | Needs TikTok's app approval and audit; until then only private posts. | Same limits for the customer's own app. |
| LinkedIn | Share API | Needs LinkedIn product approval for the permission; a partner-style review. *To confirm.* | The customer's own app, subject to the same product access. |
| Pinterest | Pins API | Needs **standard access** approval; a trial app's pins may be visible only to its owner. | The customer's own app has the same trial limit. |
| Bluesky | none: the customer's app password | Not applicable. | Works with no developer app. |
| SmartPost | the customer's SmartPost account and token | Not applicable: the customer's own subscription. | The simplest path to many networks, because SmartPost holds the approvals. It is what the owner uses today. |

### What this means for the first managed customers

- **Easiest, no approvals needed from us:** email, Bluesky, and SmartPost for everything else. Offer these first.
- **Possible without us applying for anything:** the customer's own developer app for Facebook, Instagram, Threads and X (they set it up
  once; the guides already exist). It is more setup than most customers will accept.
- **Needs the owner's decision and months of review:** one shared Shoutfetti app per network. The reviews want a public product,
  privacy and terms pages for the managed edition, a screencast, and a business entity. Start the Meta and Google applications only
  when the owner decides to; do not describe any network as "supported" in the managed edition until it has been used with a real
  account (the self-hosted docs already say none has been).

### If a shared app is chosen

- Redirect addresses are fixed at the app, so callbacks go to **one** address on the managed domain, not each workspace's origin. The
  sign-in `state` carries a signed workspace id and a nonce; the callback hands the code to that workspace's process.
- The client secret then belongs to us, not the workspace. It lives only in the control plane's secret store, and tokens obtained
  with it are stored in the workspace's own sealed database as today.
- Revoking one customer must not need revoking the app: tokens are per account.
- A policy is needed for what happens to every customer when a network suspends the shared app. State it in the terms.

## A pooled social service only where it pays

"Pooled" means we hold one developer app or one SmartPost-style account and many customers post through it. It is the exception, not the default.

Rules, enforced by `src/server/managed/usage.ts` rather than by hope:

1. **Never front a variable cost.** A network that bills per use (**X bills each post**) is customer-supplied or passed through at cost
   with prepaid credit. It is never pooled on a flat plan.
2. **A hard quota for each metered thing** (posts a month, media bytes a month, storage). The check and the count are one atomic step,
   so the last unit cannot be taken twice, and past the limit the answer is "no" (429), never "yes, and we bill later".
3. **A plan is sellable only if its worst case is profitable.** `planProblems` takes the quotas, our real unit cost for each and the
   fixed cost, and refuses a plan whose worst case (every quota used) leaves less than the required margin (30% by default). A plan
   with no confirmed price cannot be assigned; the shipped plan table has quotas and no prices.
4. **The meter is ours.** It lives in the control plane's own database, so a workspace cannot change its count or plan.
5. **Unit costs come from real invoices**, updated when a provider changes its price, and the check is run again then.

Which networks might ever be pooled is a business decision, and a pooled SmartPost-style account is the model to study first (it
holds the network approvals, so it avoids our applying to each). Until the owner chooses one, nothing is pooled and the
meter has nothing to meter beyond storage.
