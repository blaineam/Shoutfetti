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
| A database file and a folder for each workspace | **Built** (`src/server/managed/`), tested in `test/managed.test.ts`. |
| Keys held by the customer, not the server | **Built** (decision of 2026-12-11): each workspace is the self-hosted passphrase vault; see [Keys](#keys). The earlier server-held design (`LocalKeyService`) is kept only as legacy code and is not used by the hosted service. |
| Send queue for scheduled posts while locked | **Built and tested against the pretend networks; not yet tried against a real network.** Social posts only. See [the send queue](#the-send-queue-scheduled-posts-while-locked). |
| A mode flag, off by default | **Built** (`SHOUTFETTI_MODE=managed`, `src/server/managed/mode.ts`). |
| Texting only on the customer's own phone or carrier; operator off switch | **Built** (a policy on the database handle), see the [texting policy](MANAGED-TEXTING-POLICY.md). |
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

**The service holds no key that opens a workspace.** This is the owner's rule (2026-12-11): the operator must not be able to read customer data by design.

```
customer passphrase --Argon2id--> key --unwraps--> data key (32 random bytes, made in the workspace)
recovery key / key file / passkey (PRF) are further slots that unwrap the same data key
data key --HKDF--> database | files | secrets            (exactly the self-hosted vault, src/server/vault/)
```

- Each workspace runs the **same passphrase vault as a self-hosted install** (`keystore.json` beside its data holds only the wrapped data key). The
  control plane never receives the passphrase's key, and a workspace process is started with **no key at all** (one opt-in exception, [below](#keeps-working-while-locked)).
- A new workspace is empty and **waits for its customer to choose a passphrase** (the app's first-run page). It cannot be left unprotected.
- A workspace is **locked** whenever its process is not running or its customer has locked it. Idle shutdown, a crash, an operator suspend/resume, adding a hostname, or a
  restart all lock it; the customer unlocks it by typing the passphrase (or tapping a passkey) in their session. While locked, the workspace sends nothing,
  and the operator has no route in: no read API, no impersonation, no export, no "log in as". The operator can suspend, delete (crypto-shred), and see counters.
- The **operator master key** (if kept at all) protects only the control plane's own metadata database (accounts, plans, audit). It wraps no workspace key
  and derives none. A test opens every workspace file with the master key and with every key the old design would have derived: nothing opens.
- A lost passphrase **and** recovery key means the data is gone; nobody, including us, can recover it. That is the point.

### Keeps working while locked

An owner can let their workspace do its own work while they are away: release campaigns, scheduled texts and emails, and access tokens with set permissions, with no unlock after a restart, an update or a quiet hour. It is **off by default** and offered only to the operators' own accounts, or to the addresses in `SHOUTFETTI_CP_KEEP_OPEN`, because the terms promise every other customer that the service holds no key to their workspace.

- **Turning it on takes the passphrase**, once, on the account page. The control plane makes a random 256-bit key, the passphrase adds it to the vault as one more slot, and the key is kept in the control plane's own encrypted database, never in the workspace's folder. The passphrase is not kept.
- The key goes into the workspace's process at start, over standard input like its proof secret. That process is started with the service, started again if it stops, and not stopped for being idle.
- **People still meet the lock.** A browser session, or a device's token, gets the lock screen until the passphrase is typed, and again after the idle time. An emailed sign-in link alone shows nothing. **Lock** locks the screens; the work goes on.
- **Access tokens** can be held to *read and edit*, or *read, edit and send*, and only those work behind locked screens. Making one, or giving a token that reach, takes the passphrase. They cannot open the vault's or the account's own pages.
- Scheduled posts still go out only through the send worker, so nothing is posted twice.
- **What it costs.** Without it, a locked workspace cannot be opened by anyone who holds the server. With it, whoever has both the data and `secrets/master.key` can open that workspace. A copy of the data folder without that file still opens nothing. A leaked token can do what its permissions say until it is withdrawn.
- **Turning it off** destroys the key and removes its slot. Suspending stops the workspace, and deleting destroys the key with it.

### Release campaigns with a token, with nothing unlocked

The same owners (the operators' own accounts, or the addresses in `SHOUTFETTI_CP_KEEP_OPEN`) need no unlock at all for release campaigns. Their access token hands a campaign in at `/cp/line/api/social/…`, the same calls as in a workspace, and the send worker's side takes it from there (`src/server/managed/sendline.ts`). For the tools that means `SHOUTFETTI_URL=https://<the service>/cp/line` and the token they already have.

- **The workspace is not opened** and nothing in it can be read or changed this way. The control plane checks the token, seals the call for the send worker with the public key, and marks it with `worker.key`, so a call from anywhere else is dropped. It cannot open what it sealed.
- **The accounts** are the ones the workspace has already sealed for the send worker: those its waiting posts go to and, once the workspace has been open with this version, all it has. A sign-in the worker renews is shared by both.
- **An account the worker holds no sign-in for** is connected by its owner at `/cp/campaigns`, signed in to the service with a browser, at Facebook or Instagram itself. No passphrase is asked for and the workspace stays locked: it is a fresh sign-in, taken in by the line's own process and kept in its encrypted store, and what the workspace holds is not touched. An access token cannot do this. The return address is the same `/api/social/<network>/callback` as a workspace's. The next time the workspace is open, the accounts it has are the ones that count again.
- **The campaigns** wait in a store of their own in the send queue (`sendqueue/<id>/line`), encrypted with a key worked out from the send key, clips included. The line looks at the stores, keeps clear of the workspace's own posts, and puts each post in a queue of its own that the send worker empties. It runs as its own process beside the worker, so looking at a store never holds up a post.
- **A yes is still a yes.** A campaign waits until it is approved. A token held to *read and edit* cannot approve. One made for *all*, or that may post, can.
- **The owner's word wins.** Switching posting off in the open workspace stills the line, and an account disconnected there is gone from it. A post it has scheduled can be taken back with `DELETE /cp/line/api/social/posts/<id>`.
- The campaigns it holds do not show in the workspace. `GET /cp/line/api/social/releases` and `…/posts` list them.
- **What it costs.** The service holds these owners' posting sign-ins for as long as they use this, and not only while a post is waiting. Whoever has `secrets/send.key` and the data folder could post as them. A leaked token can post to their accounts until it is withdrawn. Nothing else in the workspace is within reach of either.

## What the managed edition protects, and what it does not

Protects (data at rest, and casual or insider access):

- A stolen disk, snapshot or backup of the data folders: workspace files are encrypted under a key only the customer's secrets unwrap, and the service holds none.
- The operator, and any operator tooling, reading a **locked** workspace: there is no route that returns content, and the operator cannot unlock one.
- One customer reaching another's data (separate files, separate keys, separate processes, tests that fail when any breaks).
- Leftovers after delete: the wrapped key and the files are removed together, and the workspace's send queue is destroyed with it.
- Credentials of one workspace being usable from another.

Does **not** protect (we do not claim otherwise):

- **A malicious or compromised operator with root on the host.** While a customer has a workspace unlocked, its keys are in that process's memory and can be captured
  by someone who controls the machine. The same person can serve modified client code (the web app is delivered by the service) that records the passphrase as it is typed.
  We protect data at rest and from casual or insider access, and we block our own tooling from content. We do **not** claim protection from a compromised operator, and it is **not** end-to-end encryption.
- **Metadata:** accounts, email addresses, plan, usage counters, IP addresses, when a workspace is unlocked, how many posts are queued and when they are due.
- **The send queue** while a post is scheduled (below).
- Data in memory while unlocked, logs we write, and what we send to carriers, mail and social providers.
- A customer's weak passphrase or weak email account (the emailed link signs them in to the service; the passphrase opens the data).
- Availability. One host is a single point of failure until backups are designed.
- Legal use of the product. See the [compliance notes](COMPLIANCE.md).

### The send queue: scheduled posts while locked

A scheduled post must go out when nobody is signed in, which a locked workspace cannot do. So scheduling a post seals **only what that one post needs** (final text, its files,
the target account and the minimum posting credential) into an **envelope addressed to a send key**. The unlocked workspace can add an envelope but not read it back;
the control plane and every operator route hold only the public half of the send key and can count and delete envelopes but not open one. The **send worker**, a separate process, holds the
private half (a file now, a KMS or HSM interface later; never in the repository, a log or an API answer), opens an envelope at send time, posts, and deletes it (also on failure after three tries, on a cancel by the customer, 25 minutes after its time, and on workspace delete).
The result comes back as a receipt with a short code, never content.

What this means, plainly: **while a post is scheduled the service holds that post and its posting credential and could technically read them.** A compromised send worker, or
someone with root on its host, could read the queue. Everything else in the workspace stays locked. Customers see what is queued and can remove any item.
Use the narrowest token each network offers ([scopes](MANAGED-CREDENTIALS.md#least-privilege-scopes-per-network)).

**Status:** built, and tested against the pretend networks (`test/managed-sendqueue.test.ts`, `test/managed-lockedsend.test.ts`). It has
not been tried against a real network yet. It covers scheduled social posts: straight to the customer's own accounts on every network,
and posts queued for SmartPost. **Not in the queue:** texts, email campaigns, and "schedule drafts as room opens" (a draft becomes a
scheduled post only while the workspace is unlocked). Those still need the workspace unlocked.

How a post travels:

- **One envelope holds one post.** When a workspace is unlocked (and again just before it locks) it seals each waiting post for the
  send worker: its words, the rows that say how far each account has got, and the sign-ins of the accounts that post goes to. No other
  account's sign-in and no other post is in it. Its pictures and videos sit beside it, each encrypted with a key of its own that
  travels only inside envelopes.
- **The send worker is the only publisher.** With a send queue, a workspace never publishes a scheduled post itself, locked or not, so a
  post cannot go out twice. The worker (`src/server/managed/sendworker-main.ts`, the `sendworker` container) opens an envelope at its
  time and runs the very same publishers a workspace runs, against a small database that holds only that post. That database is how it
  remembers how far a post has got across a restart; it is encrypted with a key worked out from the send key.
- **What happened comes back sealed to the workspace.** Each workspace has a key pair of its own (the private half is inside its
  encrypted database). After each step the worker writes an answer only that workspace can open: the state of each account, the link,
  any problem, and a sign-in it had to renew. The workspace reads its answers when it is unlocked, before anything else.
- **A changed post is taken back first.** Editing, moving, cancelling, putting on hold, or switching posting off removes the envelope
  before the change is made. If the worker is publishing that post at that very moment, the change is refused ("It is being sent right
  now") and nothing is altered.
- **Renewed sign-ins.** Some networks end a sign-in each time it is renewed. The worker keeps the newest one for an account, sealed so
  only it can read it, and uses it for later envelopes that still hold an older one. The workspace takes the newest one when it unlocks,
  unless its customer has connected the account again since.
- **Pictures a network fetches itself** (Instagram, Threads) are put in the queue's `public` folder for that post and served by the
  control plane at the same `/m/` address; they are public by nature, and are deleted when the post is out.
- **The service's own developer apps:** the worker asks the control plane for allowance and for token requests exactly as a workspace
  does, proving itself with `worker.key`. That key lets its holder spend any workspace's allowance and have a token request relayed; it
  opens nothing.
- **If the worker is stopped,** posts wait. One that is more than 25 minutes late is not posted, and its customer is told and can move
  it. After five quiet minutes with posts waiting, an unlocked workspace shows a notice.
- **Switching it on:** the control plane needs `secrets/send.key.pub` and `secrets/worker.key`, and the `sendworker` container must run
  (`make-keys.sh` makes the keys; the compose file has the service). Without the public key, nothing is sealed and posts go out only
  while a workspace is unlocked, as before. Run exactly one send worker.

What the operator can and cannot see is unchanged: counts, times and short codes. An envelope, an answer, a file and the worker's own
notes are all ciphertext to the control plane and to anyone reading the disk without `send.key`. Whoever holds `send.key` can read the
posts that are waiting and use the sign-ins of the accounts they go to, and nothing else in any workspace.

## Dogfooding: the owner's own instance

The owner's instance moves in as an ordinary tenant (see [the cutover runbook](MANAGED-CUTOVER.md)). They keep their **passphrase**: the move file is read with it and the workspace
is then protected by a passphrase of their choosing, exactly like a self-hosted install. The operator, who is also the owner, has **no more access to this workspace than to anyone's**: locked unless
the owner unlocks it. Their scheduled posts use the same send queue as everyone's. Texting is open on the customer's own phone or carrier account; the operator can switch it off for one workspace with a written reason (audited).
Self-hosting remains available and unchanged.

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


## What is kept, and for how long

- **A deleted workspace** is gone at once: its wrapped key is destroyed first (so no stray copy can ever be opened), then its folder is removed, including its send queue and the safety backup a move-file restore saves inside it. The customer's address is replaced by an anonymous placeholder, their sign-in sessions and any licence record are removed, and their address is replaced in the operator's action log as well (the entries stay, as "customer-N").
- **Backups:** the service makes none of its own, for customer workspaces or for its metadata database. A copy exists only if whoever runs the server sets up backups of the server's disk; the operator must say so truthfully on the privacy page (a deleted workspace may live on in those copies until they expire).
- **Logs:** the containers' logs are capped at about 3 MB each (the newest lines only, three files of 1 MB) and are discarded when the container is replaced. They hold request paths and status codes and error traces, never message content, email addresses or visitors' network addresses. The cap is by size, not by days.
