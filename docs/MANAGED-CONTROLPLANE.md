# The managed control plane

Status (2026-12-11): **built and tested locally; not yet run in production.** It is the front door of the managed edition: sign-up,
sign-in, routing each request to exactly one customer's workspace, and the operator's view. Self-hosted installs never run any of it:
nothing here starts unless `SHOUTFETTI_MODE=managed`.

Related: [managed edition](MANAGED.md) (what the keys protect), [credentials](MANAGED-CREDENTIALS.md), [texting policy](MANAGED-TEXTING-POLICY.md),
[billing design](MANAGED-BILLING.md), [moving to the cloud](CLOUD-MIGRATION.md).

## The shape

```
browser / phone app ──https──> control plane (one process; holds NO workspace key)
                                   │  its own small encrypted database: accounts, workspace id, plan, status, audit
                                   │  resolves the tenant (session, token or hostname), then forwards over loopback with a proof
                                   ├──> workspace 1 process (no key: starts locked; own port, scratch folder, database file)
                                   ├──> workspace 2 process
                                   └──> ...
```

- **One process per workspace.** The media file key (`vault/storage.ts` `setFileKey`) is process-wide, so tenants cannot share a
  process. Each workspace process also has its own memory, its own scratch folder and its own database file, and it is stopped when idle.
- **The service holds no workspace key.** A workspace process starts locked, with only a proof secret on its standard input. Its customer's passphrase (Argon2id, or a passkey) unlocks it inside that process, and idle shutdown, a crash or any restart locks it again.
  The master key, if used, protects only `controlplane.db`.
- **The control plane holds no content.** Its database (`controlplane.db`, encrypted under the master key) has
  accounts, workspace ids and names, plan comps, API-token hashes, hostnames and an audit log. It never opens a workspace's database.

## How a request finds its workspace

The tenant is resolved **before any handler runs**, and a handler can only get a workspace from that resolution, never from the path,
query, body or a header.

| Request arrives on | Who it is | What reaches the workspace |
| --- | --- | --- |
| The service's own address, with the sign-in cookie | The customer, from the session | The customer's own workspace, signed in by the workspace's gate |
| The service's own address, with `Authorization: Bearer sfc_...` | The customer, from the token (for phone and desktop apps) | The same |
| A customer's own hostname (set by the operator) | A visitor, never a customer: **no session cookie is read there** | The workspace's public pages only, anonymously. Sign-in, vault, security and migration doors are shut to visitors |
| Any other hostname | Nobody | Refused (421) |

A workspace process listens on `127.0.0.1` only and answers nothing without a proof: an HMAC, made with a secret only that process and
the control plane know, over the workspace id, the mode (signed-in or anonymous), the method and the path, valid for a minute. A
proof for workspace B is useless on A's port; so is one for another path or an expired one. The control plane also checks that the
answer names the workspace it asked, and replaces the process on any mismatch.

Every control-plane route is declared in `router.ts` with a kind (`public`, `customer`, `admin`, `proxy`), and `test/managed-routes.test.ts`
fails if a route is added around it, if the public list changes without review, if customer or proxy code reads a workspace from the
request, if an operator route can open a workspace, or if any signed-in route answers a request that is not signed in.

## Sign-up and sign-in

- **Email link, one form.** The form asks for an email address and the terms; it answers the same whether or not the address has an
  account, and sends the mail after answering, so neither the reply nor its timing shows who is a customer. A link is a random
  token, stored hashed, valid 15 minutes, used once (atomically), and it travels in the URL fragment so it is not sent to any server
  or logged until the customer presses the button.
- **Customers sign in with the link alone.** The workspace's own passkey screens are not used in the managed edition (the
  gate signs the customer in), so sign-in strength is the strength of the customer's email account; their passphrase still guards the data.
  Operators need a passkey as well ([the operator view](#the-operator-view)).
- Sign-up is `SHOUTFETTI_CP_SIGNUP=open`; the default is `closed` (existing accounts only), so nothing is open by accident.
- **Invite only** is `SHOUTFETTI_CP_SIGNUP=approval`. A new address still proves its mailbox with the normal link, but then gets a *pending* account and nothing else: no workspace, session, process, plan or licence call. It is mailed "received, approved by hand, we cannot say how long"; every address in `SHOUTFETTI_CP_OPERATORS` is mailed a private link to `/cp/admin/review#<token>` (7 days, one use). That page only shows who is asking; a press on Approve or Decline is a POST, so mail scanners and prefetch cannot decide. Approve makes the workspace (with the default plan), and mails the requester a sign-in link good for 48 hours, once. Decline is silent (the requester is not told) and that address cannot ask again. The `/cp/admin` Requests list and `POST /cp/admin/api/accounts/:id/{approve,reject,revoke}` do the same; reject and revoke need a reason and are audited. **Revoke** suspends the account's workspaces and ends its sign-ins; nothing is deleted and approving again brings it back, and the licensing poll never resumes a revoked account. Limits: 3 new addresses per origin per day, 50 per day in all, at most 200 waiting, and a burst of more than 5 operator notices an hour collapses into one digest. Existing accounts are `approved` by the migration and are never touched. An older image reads `approval` as `closed`, so a rollback fails closed.
- Rate limits: 10 sign-in requests per address of origin per 15 minutes, and 5 an hour from one address of origin for one email address (in memory; a restart resets them). An email address asked for more than 5 times in an hour, by whoever, is not refused: it is sent no further link while one still works, and a new one once none does.
- Mail goes through the **operator's** SMTP settings (see [running it](#running-it)). With none set, no link can be sent (it logs that, never the link).

## Lifecycle

| Action | Who | What happens |
| --- | --- | --- |
| Create | Sign-up | A workspace row. Its folder, keys and database are made when its process first starts |
| Suspend | Operator (non-payment, abuse) | Status `suspended`, API tokens revoked, process stopped. Nothing is read or deleted. Requests get 503 |
| Resume | Operator | Back to `active` |
| Export | Customer | The app's own "Move to another instance" (a bundle sealed by a passphrase the customer chooses), reached through the proxy |
| Delete | Customer (types their email) or operator (types the id) | Process stopped, then the folder removed (the wrapped key goes with it) and the workspace's send queue destroyed, tokens and hostnames dropped; the account's address is scrubbed. The same address can sign up again for a new empty workspace |
| Comp | Operator | A plan with no payment behind it, with a recorded reason. New workspaces get `SHOUTFETTI_CP_DEFAULT_PLAN` until billing exists; with none set they wait for a comp |
| Idle stop | Automatic | After `SHOUTFETTI_CP_IDLE_MINUTES` (default 20) with nothing in flight. This **locks** the workspace: its customer types the passphrase again. Nothing is woken for scheduled work: with the send queue on, scheduled social posts were sealed for the send worker before the lock and go out without the workspace (see [the send queue](MANAGED.md#the-send-queue-scheduled-posts-while-locked)) |
| Health | Automatic | Checked every 15 s; two misses and the process is replaced on the next request |

**Quotas on real requests:** a workspace with no plan is held (402) and cannot use the app. Uploads to `/api/media` and
`/api/social/media` are counted against the plan's storage before they are forwarded and refused (413) past the limit; storage is also
re-measured from the disk every minute so deletions give space back. Each workspace is rate limited (900 requests a minute).
The pooled-social quotas exist in the meter and are not exercised because nothing is pooled.

## The operator view

`/cp/admin`, reachable only for the email addresses in `SHOUTFETTI_CP_OPERATORS`, by the same kind of emailed link, with its own
cookie and an 8-hour session. It lists workspaces (id, email, status, plan, storage, running), suspends, resumes, deletes (typing the id
again), comps, and shows the audit log. It has **no route that opens a workspace**, no content, and every action is written to the audit
log with who did it. Operators can read customer content only by the ordinary means any operator of a server has (the process
memory and keys are on the same machine): see [what the managed edition does not protect](MANAGED.md#what-the-managed-edition-protects-and-what-it-does-not).
After the link, an operator uses a **passkey**; the link alone opens only that step. The first passkey takes the `Operator setup code` the
service prints in its own log at start while an operator has none. An operator who lost theirs starts the service once with
`SHOUTFETTI_CP_OPERATOR_CODE=1`, which prints a new code; the code works once. A signed-in operator can add more at the bottom of the page.
A second door at the edge (for example Cloudflare Access on `/cp/admin*`) is still a good idea. The approval link mailed for one request
(`/cp/admin/review`) works by itself and decides only that request.

## Bring-your-own credentials

A customer enters their Twilio or Telnyx keys, mail server, SmartPost token and network apps in the app's own settings, exactly as a
self-hosting owner does. They are sealed with the workspace's own secrets key, which exists only while the workspace is unlocked. See
[what this protects](MANAGED-CREDENTIALS.md#what-customer-held-keys-protect-and-what-they-do-not).

A server a customer names (mail server, mailbox, Haven agent) has to be out on the internet: `src/server/outbound.ts` looks the name up once, refuses it unless every
address it has is public, connects to that address, and allows only the mail ports for mail. A self-hosted install has no such limit, and neither has an operator's own workspace.

## Running it

One container, configured by environment (no NAS-only assumptions):

| Variable | Meaning |
| --- | --- |
| `SHOUTFETTI_MODE=managed` | Starts the control plane instead of the single-owner server |
| `SHOUTFETTI_CP_ORIGIN` | The public https address (cookies and the apps inside use it) |
| `SHOUTFETTI_MANAGED_ROOT` | The data folder: control-plane database, `workspaces/<id>/`, scratch |
| `SHOUTFETTI_MANAGED_MASTER_KEY_FILE` (or `SHOUTFETTI_MANAGED_MASTER_KEY`) | A file with, or the value of, 32 random bytes in base64. The file is preferred (it stays out of the environment and `docker inspect`). **Supplied from outside the data folder** (a 0600 file read by the compose project, or a secrets manager), never printed, never in the repository |
| `SHOUTFETTI_CP_SIGNUP` | `open`, `approval` (invite only: anyone may ask, an operator approves) or `closed` (default) |
| `SHOUTFETTI_CP_DEFAULT_PLAN` | A plan key every new workspace is comped onto until billing exists (blank: they wait) |
| `SHOUTFETTI_CP_OPERATORS` | Comma-separated operator email addresses |
| `SHOUTFETTI_CP_OPERATOR_CODE=1` | Prints a new operator setup code at start, for a lost passkey |
| `SHOUTFETTI_CP_SMTP_HOST`, `SHOUTFETTI_CP_SMTP_PORT`, `SHOUTFETTI_CP_SMTP_SECURITY`, `SHOUTFETTI_CP_SMTP_USER`, `SHOUTFETTI_CP_SMTP_PASSWORD`, `SHOUTFETTI_CP_MAIL_FROM` | The operator's sender |
| `SHOUTFETTI_CP_SCRATCH` | Base for decrypted scratch copies; use a tmpfs mount in a container |
| `SHOUTFETTI_CP_SITE_DIR` | The built public site (see below); default `public-site/` |
| `SHOUTFETTI_CP_IDLE_MINUTES`, `SHOUTFETTI_CP_HOST`, `SHOUTFETTI_CP_PORT` | Idle limit; bind address (default loopback); port (default 8800) |

`npm run controlplane` starts it. A ready compose project (control plane and tunnel, no published ports, tmpfs scratch, the key mounted read-only) is in `deploy/managed/`. Behind Cloudflare, only the tunnel reaches it, and rate limits key on `cf-connecting-ip` as in the
self-hosted server. Back up `workspaces/` and `controlplane.db` **separately from the master key** (a stolen backup of `workspaces/` is still sealed under each customer's passphrase),
and test a restore.

## Sign-up, trial and limits (owner decisions, 2026-12-11)

- **One shared hostname.** Customers sign in on the service's own address and the session picks the workspace. There are no
  per-tenant subdomains or custom domains; the hostname hook (`cp_hosts`, public pages only) exists and is not offered.
- **Open sign-up on a trial plan.** `SHOUTFETTI_CP_SIGNUP=open` and `SHOUTFETTI_CP_DEFAULT_PLAN=trial` give a new account a usable workspace at
  once, under a small hard ceiling (512 MB of storage, nothing pooled). Billing is design only, so "billing clears" today means the
  operator comps a larger plan; later a paid entitlement replaces it.
- **Hard limits mirror the existing SmartPost behaviour:** a count against a ceiling, checked before the work is taken; past the limit
  the answer is "no, with a plain reason" and the count is not taken; work is never accepted now and billed later. The difference: the
  self-hosted app queues posts as "Waiting to send" when SmartPost is full, while an upload past the storage ceiling is refused so
  the customer can delete something or change plan.
- **Mail** comes from `noreply@wemiller.com` through the operator's SMTP or transactional provider. For delivery the owner must publish,
  for the sending domain: an **SPF** record that includes the provider, **DKIM** signing with the provider's key, and a **DMARC**
  record (start at `p=none`, then tighten); use the provider's own instructions for the exact values. Until a sender is set, `SHOUTFETTI_CP_MAIL_STUB=log` prints sign-in links for
  operator addresses only, never for customers.

## Importing a self-hosted install

A signed-in customer first chooses a passphrase for the new workspace, then uses the normal "Restore from a move file" screen (the same code as [Move to another instance](guide/28-move-to-another-instance.md)).
Nothing is special in a hosted workspace: the file is read with the old passphrase, which is used once and not kept, everything is stored under the workspace's own passphrase vault, and
the Cloudflare Worker is not carried. Contacts, settings, schedules, social posts and tokens, and media survive; email, posting and live texting arrive switched off (the customer switches them back on themselves).
`npm run sample:move` makes an invented move file for rehearsal and `npm run cutover:import` drives the same web calls from a terminal.
Texting is open to every workspace (their own phone or carrier account); the operator can switch it off for one workspace with a reason (audited), from the admin list or `POST /cp/admin/api/workspaces/:id/texting`.

The full runbook (rehearsal, swap, rollback, pre-flight) is [MANAGED-CUTOVER.md](MANAGED-CUTOVER.md).

## Licensing

With `SHOUTFETTI_CP_LICENCE_URL` and a key file set, the control plane asks the shared licensing service (product `shoutfetti-managed`) every 15 minutes whether each customer account has paid. It sends only `cp:<account id>`, never an email address or any content.
A customer who had an active or grace entitlement and is now expired, refunded or revoked has their workspace **suspended (paused, never deleted)** and is resumed when active again; a trial is never touched; a network failure changes nothing. Deleting a customer's last workspace asks the service to erase them. Checkout and licence issue are not wired yet.

## What is not built (stated plainly)

- **Passkeys for customers' control-plane sign-in**; today it is the emailed link.
- **Per-workspace hostnames in the UI**: the operator adds one by API (`POST /cp/admin/api/workspaces/:id/host`) and creates the DNS/tunnel route by hand. Until a workspace has a hostname, its public pages (sign-up forms, unsubscribe links, short links) have no address, so email links that need them do not work. With one tunnel hostname, the signed-in app works and the public pages do not.
- **A customer-facing account screen inside the app's own UI** (`/cp/account` is a separate page; the app has no link to it).
- **The app's own Security and Vault settings** still show in the interface; in a managed workspace they refuse with "The service looks after this for you."
- **A full access token (`sfc_`, "All") acts as the signed-in customer.** Tokens can be held to preparing, or preparing and posting, and can have an end date (a year unless another is chosen; tokens made before that choice have none). The account page shows when each was last used.
- **Billing**: a plan field and a manual comp, nothing else. No payment code.
- **Master-key rotation, KMS-backed keys, cross-host failover** ([managed edition](MANAGED.md#operating-it)).
- **Meter wiring beyond storage**: pooled posts and pooled media are metered by the meter but nothing pooled exists to meter.
- **The send queue covers social posts only, and has not been tried against a real network**: texts, email campaigns and automatic scheduling of drafts in a hosted workspace still happen only while their customer has it unlocked ([the send queue](MANAGED.md#the-send-queue-scheduled-posts-while-locked)).
- **Customer-facing list of queued posts and the "keep sending" wording in the app** are not built.
- **Texting runs only on the customer's own phone or carrier account**, and the operator can switch it off per workspace ([policy](MANAGED-TEXTING-POLICY.md)).

## The public site and the front pages

The service's own address is a marketing site for visitors, built ahead of time (the site build writes `site/dist/`; the image copies it to `public-site/`) and served as plain files with a policy that allows only its own same-address script file. The folder is listed once at start, so a request can only name a file that was listed, and `/api`, `/cp`, `/join`, `/signin` and `/healthz` can never be taken by it. Pages are `<dir>/index.html` (the no-slash form redirects), files are limited to web types (hidden files and everything else are ignored), and a `404.html` in the folder is the page for unknown addresses.

- `/` is the site for a visitor and the customer's own workspace once they are signed in. Other site pages are public to everyone.
- `/join` is sign-up (it needs the terms ticked) and `/signin` is sign-in for an existing account (no terms again; a new address is not sent a link and has to join first). A signed-in customer who opens either goes to their workspace. Both are the control plane's own pages and share the site's look.
- With no built site, the sign-up page is the front page.
