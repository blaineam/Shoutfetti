# Managed edition (foundation)

Status: **foundation built, not a product yet.** Self-hosting stays free and open source (AGPL) and nothing here changes how it
runs. The managed edition is a way for someone who does not want to run a server to use Shoutfetti on ours. It is **paid from the start, with open sign-up**, and customers **bring their own** texting, email and social-network credentials: we never front a variable cost. It is a different thing
from [Hosted mode](HOSTED.md), which runs your own copy in your own Cloudflare account.

Related: [the control plane](MANAGED-CONTROLPLANE.md), [credentials and developer apps](MANAGED-CREDENTIALS.md), [texting policy](MANAGED-TEXTING-POLICY.md), [billing design](MANAGED-BILLING.md).

## What exists today

| Piece | State |
| --- | --- |
| A workspace id carried by every database handle (`db.workspace`), never a global | **Built.** The old global `WORKSPACE = 1` and every `workspace_id = 1` are gone. |
| Every query on a table with a `workspace_id` names it | **Built and enforced** by `test/workspace-guard.test.ts` (reads the schema, reads every SQL string in `src/server`, fails on any miss or any hard-coded workspace). |
| One workspace cannot read or write another's rows | **Built and tested** by `test/workspace-isolation.test.ts` (two workspaces in one file, every workspace table through the real functions, and a check that the list of covered tables equals the schema's). |
| A database file, a folder and keys for each workspace | **Built** (`src/server/managed/`), tested in `test/managed.test.ts`. |
| Keys held by the server, not typed in | **Built** (`LocalKeyService`), see below. |
| A mode flag, off by default | **Built** (`SHOUTFETTI_MODE=managed`, `src/server/managed/mode.ts`). |
| Texting off for managed workspaces | **Built** (a policy on the database handle), see the [texting policy](MANAGED-TEXTING-POLICY.md). |
| Per-workspace credentials | **Already true** once each workspace has its own database; see [credentials](MANAGED-CREDENTIALS.md). |
| Per-tenant usage meter, hard quotas and a plan table | **Built** (`src/server/managed/usage.ts`, `test/managed-usage.test.ts`): a control-plane meter, atomic hard quotas, and a margin check. Not yet wired to a pooled provider, because none exists. No prices are set. |
| Control plane: sign-up by emailed link, customer sign-in, routing each request to one workspace process, lifecycle (suspend, delete with crypto-shred, comp), operator view, cross-tenant tests | **Built, tested locally, not run in production.** See [the control plane](MANAGED-CONTROLPLANE.md). |
| Billing | **Not built.** Design only; a plan field and a manual comp exist. |

## The decision: a database for each workspace

Only eight tables carry a `workspace_id` (`settings`, `contacts`, `suppressions`, `campaigns`, `media`, `flyers`, `social_posts`,
`schedules`). The other forty or so (texting and email credentials, inbox, outbox, passkeys, sessions, API tokens, chat, short links,
social accounts and media) were written for one owner and have no workspace column. Adding one to each and trusting every query to
use it would be a large change with one way to fail: a query that forgets. So:

- **Isolation is by file.** Each workspace has its own database file, folder and keys. A bug, an injection or a leaked file in one
  cannot reach another's data, because the other's data is not in the file.
- **`workspace_id` stays as a second fence** on the eight tables that have it, and the guard test keeps it honest. It is what keeps
  a handle for workspace 2 away from rows of workspace 1 if two ever share a file (tests do this on purpose).
- The workspace id and the policy travel with the handle: `db.forWorkspace(id)`, `db.withPolicy(...)`. A view never closes the
  connection. Only the code that opens a workspace (the store) chooses its policy.

Known limits of this, stated so nobody assumes more:

- Some uniqueness rules are global in the file (`social_posts.row_key`, `social_media.sha`). They are correct for one workspace per
  file and would wrongly collide between two workspaces in one file. Do not pool workspaces into one file without changing them.
- The file key for social media (`vault/storage.ts`, `setFileKey`) is a **process-wide** value. So a managed workspace runs in **its own
  process** (or the storage layer first gets per-handle keys). Process-per-workspace also gives memory isolation, a per-workspace
  resource limit and a clean restart. The cost is memory per active workspace; idle ones are stopped and the scheduler wakes the
  process when something is due.

## Customers bring their own credentials

Texting (Twilio, Telnyx), email (their own mail server or provider) and, by default, each social network's developer app are the
customer's own accounts and keys. So the cost of sending, and the carrier or provider relationship, registration and abuse
handling, sit with the customer's own accounts, not ours. What we charge for is running Shoutfetti. A managed social-API service is
offered only where it is profitable by construction: see [credentials](MANAGED-CREDENTIALS.md#a-pooled-social-service-only-where-it-pays) and the
meter in `usage.ts`.

Because customers hand us their keys, a managed workspace stores them sealed in its own database under its own key. What that
protects is in [the section below](#what-the-managed-edition-protects-and-what-it-does-not): it protects against theft of the disk
or a backup, and against one workspace reaching another's keys; it does not protect against us, since the server holds the master key
and must unseal a credential to use it. Tell customers that in the terms, and tell them to give each key only the rights Shoutfetti
needs (a restricted, revocable key where the provider offers one).

## Keys

```
operator master key (32 bytes, NOT in the data folder: environment, secrets manager or a KMS)
     --HKDF-SHA256(salt = this workspace's random salt, info = workspace id + purpose)-->  database | files | secrets
```

- The master key comes from `SHOUTFETTI_MANAGED_MASTER_KEY` (base64, 32 bytes). It is never written to disk by Shoutfetti. In
  production it should be unwrapped from a KMS or a secrets manager at start. That replacement is the `KeyService` interface; the
  local one is only the simplest correct implementation.
- Each workspace's salt (`workspace.salt`, 0600) sits beside its data. Different workspaces get unrelated keys.
- **Deleting a workspace deletes its salt first**, so a copy of its file in an old backup or snapshot cannot be opened any more
  (crypto-shredding). This only holds while backups contain no copy of the salt: back up data and salts separately, and never
  keep the master key with either.
- The database is encrypted with SQLCipher-style page encryption (ChaCha20-Poly1305), as in self-hosted mode.

## What the managed edition protects, and what it does not

Protects:

- A stolen disk, volume snapshot or backup of the data folders, without the master key.
- One customer's data being read through another customer's account, bug or file (separate files, separate keys, a second
  workspace fence, tests that fail when either breaks).
- Leftover data after a workspace is deleted (the salt is destroyed first).
- Social, email and other credentials in one workspace being usable from another (each workspace's secrets are sealed with its own key).

Does **not** protect:

- **Us.** The server holds the master key and runs the code, so the operator (and anyone who gets control of the running server) can
  read every workspace's data while it runs. This is the opposite of self-hosting, where only the owner's passphrase opens the data
  and we hold nothing. Say so in the terms and privacy page in plain words. It is **not** end-to-end encryption and must never be
  described as such.
- Data in memory while a workspace is running, logs we write, and what we send to carriers, mail and social providers.
- A customer's own weak sign-in (passkeys are required, as in self-hosted mode).
- Availability. One host and one master key are a single point of failure until the operator designs backups of data, salts and the key
  separately.
- Anything about the legal use of the product. See the [compliance notes](COMPLIANCE.md).

Operator access must be an explicit written policy (who can open a workspace, why, logged), not a convenience. That policy is a
decision for the owner (see the report that came with this change).

## Dogfooding: moving the owner's own instance in (accepted trade-off)

The owner's self-hosted install uses the **passphrase vault**: the owner holds the only key, and the server holds nothing that opens the data.
When that install is imported into a managed workspace (see [the cutover runbook](MANAGED-CUTOVER.md)), this changes, and it should be said plainly:

- The data is **re-encrypted under keys derived from the operator master key**, not the owner's passphrase. The passphrase of the move file
  is used once, to read the file, and is not kept.
- Because the operator is also the owner, the operator can technically read that workspace. For other customers the same is true of every
  managed workspace (see above). For the dogfood workspace it is **accepted** as the price of running one service instead of two.
- Sealed credentials (texting, email, social tokens) are opened with the old key and sealed again under the workspace secrets key. The old key
  is not stored. The Cloudflare Worker from the old install is not carried over, and passkeys are not carried (the owner signs in by the emailed link).
- **Self-hosting with the passphrase vault stays available and unchanged** for everyone who wants a copy only they can open. Nothing in
  the managed edition weakens it.
- Texting is off for every managed workspace by default. The operator can switch it on for one workspace, with a written reason, which is
  audited (`POST /cp/admin/api/workspaces/:id/texting`). The customer default stays off.

## Request routing

Built: see [the control plane](MANAGED-CONTROLPLANE.md). One process per workspace (this document's reason: the media file key is process-wide),
started by the control plane with that workspace's keys on its standard input, reached only over loopback with a per-process proof.
The control plane's registry (accounts, plan, status) is in its own database, never in a workspace's file, so a customer cannot change
their own plan or flags. Two changes to the first plan: customers reach the app on the **service's own address** (a session or token
chooses the workspace, so the passkey origin is not what separates tenants), and a customer's **own hostname** serves only their public
pages, anonymously. Still to do: inbound webhooks and OAuth callbacks carrying the workspace in a signed `state`.

## Operating it

- Back up each workspace folder and its salt separately from the master key. Test restores.
- Rotate the master key by re-deriving: new key, re-seal each workspace's database key (`PRAGMA rekey`), in a maintenance job. Not built.
- Limits per workspace: the meter and quotas are built (`usage.ts`) and live in the control plane's own file. Storage uploads are counted against the plan at the proxy and storage is re-measured from disk, and each workspace has a request rate limit; wiring to a pooled provider is not done because none exists.
- Abuse handling: **built**. Suspend stops the workspace's process and revokes its tokens without reading anything ([lifecycle](MANAGED-CONTROLPLANE.md#lifecycle)).
