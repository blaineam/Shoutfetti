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

### What customer-held keys protect, and what they do not

A credential is sealed (AES-256-GCM) with the workspace's secrets key, which comes from the customer's passphrase and exists only while the workspace is unlocked.

Protects: a stolen disk or backup (sealed under a key we do not hold); another customer's workspace (separate file, key and process); a locked workspace (no operator route returns a credential); a deleted workspace.

Does **not** protect: a compromised or malicious operator with root, who could read keys from the memory of an unlocked workspace or serve modified client code; credentials in memory while unlocked or sent to a provider; **a credential placed in the send queue** for a scheduled post (the service holds it until the post is sent, then deletes it, and could technically read it meanwhile).
Give each key only the rights Shoutfetti needs, and revoke it if you leave.

#### Least-privilege scopes per network

Ask for, and document to customers, only what publishing needs, so a leaked queue entry does the least harm. These are the intended minimums; confirm each against the network's current developer terms before launch.

| Network | Intended minimum |
| --- | --- |
| Facebook Pages / Instagram | A Page access token with page publishing only (no ads, messaging or insights), for the one Page; Instagram content publishing for the one account |
| X | OAuth 2.0 user token with post-write and offline access only (no direct messages, follows or likes) |
| Bluesky | An app password (never the account password) |
| LinkedIn / Pinterest / Threads / TikTok / YouTube | Only the publish scope each offers (post/share, pin write, content publish, video upload); no analytics, messaging or account management |
| SmartPost | A token limited to creating and following posts |

## The hosted edition uses the service's own apps

Changed by the owner on 2026-12-11. For the hosted edition the service runs **one developer app per network: Meta (Facebook), Instagram,
Threads, YouTube and X**, and every workspace signs in through them. The Social accounts screen shows only *Connect* and the connection's
state: there is no client ID or secret form. Text, email, Bluesky, LinkedIn, Pinterest, TikTok and SmartPost stay the customer's own
(texting is open on the customer's own phone or carrier account). **Self-hosted keeps bring-your-own for every network**, unchanged.

### Where the secrets are, and who can read them

* Each app's secret is a root-only file on the host: `deploy/managed/secrets/shared_<network>`, with `{"clientId":"...","clientSecret":"..."}`.
  Compose mounts them read-only under `/run/secrets/`. They are never an environment variable, a command line, a log line, a workspace folder or chat.
* A workspace process is told only the public client IDs. It never has a secret: its settings hold the stand-in `shared:<network>`, and its
  fetch sends the one request that needs a secret (a token exchange or refresh) to the control plane, which checks it is that network's own token
  address, swaps the real secret in, and returns the answer with any echoed secret removed. Everything else (posting, uploads) goes straight from the workspace
  to the network with the customer's own token.
* The workspace proves itself to the service with its own secret (a proof for calling, which the workspace's own door refuses, and the
  service refuses a proof made for entering). Calls are accepted only over loopback.

### Tokens and sign-in

The sign-in return address is the workspace's own `/api/social/<network>/callback` on the service's public address, one per network (listed in
the [release notes for the owner](MANAGED-PRICING.md#shared-apps-what-the-owner-must-do)). State and the PKCE verifier are stored in the workspace
that started the sign-in, so a return only works for the workspace that is signed in. Tokens are sealed under the customer's key like any
credential, so while a workspace is locked the operator cannot read one. **Honest limit:** while a workspace is unlocked, the operator's own
code runs it, and the control plane sees the code and token in transit during an exchange. This is not end-to-end encryption.

One exception, for the owners who may use the token line (see [release campaigns](MANAGED.md)): a sign-in they start at `/cp/campaigns` is taken in
by the send worker's side and sealed there, because it is meant for posting while the workspace is locked. The control plane relays only the two
requests that need the app's secret, so it sees that sign-in's code and first token, and no Page's own token.

### Limits, switches and abuse

* Every plan, the trial included, has a monthly allowance per network (`pooledPosts:<network>`); a post uses 1 unit, an X post with a link 14.
* Whole-service ceilings protect the developer accounts: YouTube uploads per day, X units per month (`SHOUTFETTI_CP_CAP_YOUTUBE_PER_DAY`, `SHOUTFETTI_CP_CAP_X_PER_MONTH`).
* An operator can switch a network off for everyone, or off for one workspace (admin routes, audited). A switched-off, capped or
  out-of-allowance post fails with a plain message and nothing is sent.
* Caps are kept by the operator's own workspace code and the service, not by a network proxy: this is a guard against accidents and
  abuse by ordinary customers, not against someone who has modified the code, which only the operator can run.
* Token requests are limited to 30 an hour per workspace and network.

### Network approval

Meta needs the app in **Live** mode with **Advanced access** to each permission, app review and business verification before anyone but the
developers can sign in. YouTube needs Google's OAuth verification and a YouTube API audit or uploads stay private; the default quota is
10,000 units a day. X pay-per-use bills the developer account for every post. The service cannot ship these networks to customers until the
owner has those approvals.

## Historical: the bring-your-own decision of 2026-12-10

This section is the earlier decision, kept as the record. **For the hosted edition it is replaced by the section above**; self-hosted still works this way.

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

## Keeping a shared app ready (not built)

Nothing about launch has to change when a shared app is switched on for a network later:

- **Where an app's keys come from is a field, not a code path.** Each network's app details are already a small record in the workspace's
  own sealed database (client ID and secret, today always the customer's). A later `source: 'own' | 'shared'` on that record, missing
  meaning `own`, needs no data migration (the records are JSON). For `shared`, the client ID is ours, the **secret never enters a
  workspace file**: it lives only in the control plane's secret store, and the workspace's process asks the control plane to use it.
  Account tokens obtained through a shared app are stored in the workspace's database exactly as today.
- **One meter key per network.** The usage meter keys on text, so `pooledPosts:meta`, `pooledPosts:youtube` and so on are separate
  quotas on a plan with no schema change (`test/managed-usage.test.ts` proves it). A quota with no known unit cost is refused by the
  margin check, so a shared network cannot be put on a plan without its cost being entered first.
- **The callback address** for a shared app is one fixed address on the managed domain, with a signed workspace in `state` (see
  [request routing](MANAGED.md#request-routing)). A customer-owned app keeps using the workspace's own origin. Both can exist at once.
- **A customer can switch between own and shared** by reconnecting their accounts; nothing else moves.
- Not built: the control-plane secret store, the callback router, any `shared` record, and any plan that includes a shared network.

## Status of the owner's developer apps (read from the dashboards, 2026-12-09 and 2026-12-10)

This comes from the *Social media API access audit* session, which read the owner's own developer pages. Re-check each in the dashboard
before relying on it; approvals change and this is a snapshot.

- **Meta ("Shoutfetti" app, Business type): the owner reports access is now Live (2026-12-10).** That is the owner's word; this
  repository's sessions have not seen the dashboard, so confirm which permissions are at Advanced access and whether business
  verification passed before launching a shared app. What follows is the earlier snapshot, from before that approval. It was in **Development mode**, business verification
  **Unverified**, 0 required actions, and **all six permissions Shoutfetti asks for at Standard access**. Standard access is enough for
  the owner's own Pages and Instagram account, and nothing more. It was **not** in Live mode with Advanced access. If the owner has
  since switched it Live or been approved, that has not been seen by this repository's sessions. The Basic-settings privacy URL, icon and
  contact email had appeared empty, which Meta needs before Live. A separate Instagram Login app ("Shoutfetti-IG") exists, with only the
  owner as a tester.
- **Google / YouTube:** a public YouTube Short uploaded through the owner's Google Cloud project showed in YouTube's public lookup, which
  suggests the project passes Google's audit for uploads. That is inferred from one video, not read from an audit letter. It also covers
  only that project: a shared app for customers is a bigger OAuth verification of the same project and its scopes.
- **X:** a post with a video went out live through the owner's own app (pay-per-post).
- **TikTok, LinkedIn, Pinterest, Threads:** not checked.

## Checklist: what a shared Shoutfetti app needs for each network

Everything here is *to confirm* against each network's current program pages before the owner applies; the dates and wording change.
Tick a box only when it has been seen in the dashboard.

| Network | Needed before other people's accounts can sign in | Where we stand |
| --- | --- | --- |
| **Meta (Facebook, Instagram)** | Business verification; the app switched to Live (privacy URL, icon, contact email, data-deletion URL); **App Review for Advanced access** to each permission used (the six Pages and Instagram publishing permissions) with a screencast and test steps; Meta's annual data-use check-up; a login configuration if the app uses Facebook Login for Business | [ ] business verification: was Unverified. [x] Live: reported by the owner 2026-12-10. [ ] Advanced access per permission: confirm in the dashboard. |
| **Instagram Login** (separate app) | The same app review and Live mode for the Instagram business-login permissions | [ ] Not started; owner is the only tester. |
| **Threads** | App review and Live mode for the Threads permissions (a separate use case) | [ ] Not started. |
| **YouTube / Google** | OAuth consent-screen verification (brand, privacy page, scopes), and a YouTube API compliance **audit** so uploads are not forced private for customers; quota extension if volume needs it | [~] Owner's own project appears audited from one public upload; verification for other users unconfirmed. |
| **X** | A developer app with pay-per-use credit. **X bills each post to the app owner**, so a shared app means we pay for every post and must pass the cost on at cost through prepaid credit, never on a flat plan. | [~] Works for the owner. Not pooled by decision. |
| **TikTok** | App approval for Login Kit and Content Posting, and the **audit** before direct public posts (unaudited is private only); a live website and privacy page | [ ] Not checked. |
| **LinkedIn** | Product access (Share on LinkedIn, and a partner program for anything more) | [ ] Not checked. |
| **Pinterest** | Standard access approval after trial | [ ] Not checked. |
| **Bluesky** | None (customer's app password) | Not applicable. |

Common to all: public terms and privacy pages for the managed edition, a data-deletion route, a business entity the network can verify, and
a way to answer a network's review questions within its deadline.

