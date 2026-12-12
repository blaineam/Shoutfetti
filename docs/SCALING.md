# Scaling the hosted edition

Analysis only. Nothing here is built, ordered or changed on the NAS. The owner's principle: **affordable and useful at the end, and able to
move to cloud infrastructure if it becomes popular.** The requirement that does not bend: **the operator cannot read customer data**
([what the managed edition protects](MANAGED.md#what-the-managed-edition-protects-and-what-it-does-not)).

How to read the numbers. **Measured** is something read from the live NAS on 2026-12-11 (one sample, one workspace). **From the code** is a
limit written in the source. **Estimate** is reasoning, with its assumption stated; none of it has been load-tested, and there is no
load test yet. No vendor price appears here: where cost matters, the page gives a formula and the ceiling a price must stay under.

## 1. Where the current design runs out

The shape today: one NAS, one control-plane container that spawns **one Node process per running workspace**, one encrypted SQLite file
and one folder of encrypted media per workspace on the NAS disk, one Cloudflare tunnel, one home internet connection.

| Thing | Number | Source |
|---|---|---|
| The NAS | 12 cores, 64 GB RAM (about 42 GB free), 12 TB volume with 2.3 TB free | measured |
| Control-plane container, with workspace 1 running | about 326 MiB total, 1.5% of one core idle | measured |
| One running workspace process (workspace 1, 651 MB of data, used) | about 280 MB resident | measured, one sample |
| The control-plane process | about 175 MB resident | measured |
| A stopped (idle) workspace | no process, no memory; its files on disk | from the code (idle stop after 20 minutes, `SHOUTFETTI_CP_IDLE_MINUTES`) |
| Most workspaces running at once | 40; the 41st request gets "the service is busy" (503) unless some running one is idle | from the code (`WorkerPool` max 40, `PoolFull`) |
| Decrypted working copies (uploads, video tools) | 2 GB for **all** workspaces together, in memory | from the code (`tmpfs /scratch:size=2g`) |
| Unlocking a workspace | one Argon2id derivation: 128 MiB, 4 passes, 4 lanes, per unlock | from the code (`DEFAULT_KDF`) |
| Plan storage ceilings | Starter 2 GB, Pooled social 5 GB, trial 512 MB, per workspace | from the code (`usage.ts`) |

What that means, in the order each limit is met:

1. **A deploy or restart relocks every workspace.** The customer's key lives only in the workspace process's memory, and the workspaces are
   children of the control-plane container. Restarting that container (every code deploy) locks everyone until each customer types their
   passphrase, and **nothing is posted for a locked workspace**. With a handful of customers that is a message; with hundreds it is the
   main operational problem, ahead of every performance limit. This is the model working as designed, and it is the first thing to engineer around.
2. **The 40-process pool and the 2 GB scratch.** Scheduled posts cluster (people pick 9:00). Every workspace with something due must be
   running, and an upload or a video conversion uses scratch memory. Estimate: a few hundred registered workspaces are fine on average and
   a few dozen due in the same minute are not. Memory is not what runs out first on this NAS (40 × 0.3 GB is about 12 GB); the fixed pool size and the shared scratch are.
3. **One control-plane process proxies everything**, including large upload bodies, on one Node thread. Not measured under load. Estimate:
   comfortable for hundreds of active customers, a real ceiling at thousands, and big uploads are the part to watch.
4. **Disk.** At plan ceilings, 1,000 workspaces would hold 2 to 5 TB. Real use will be far below the ceilings (the one workspace measured holds 651 MB),
   so the 2.3 TB free is roughly enough for hundreds of ordinary workspaces. Estimate. There is no quota enforcement beyond the plan's, and no backup of this data (see 2.5).
5. **CPU when many post at once.** Not measured. Posting is mostly waiting on the networks. Picture and video conversion for Instagram and
   reels is real CPU work, and Argon2id on a burst of unlocks (after a restart, everyone unlocks within the same few minutes) is a short heavy spike: 128 MiB and four lanes each.
6. **One host, one tunnel, one uplink.** The NAS, the tunnel program and the home connection are each a single point of failure, and media
   goes out over the home upload speed. The owner is the only person who can react, which is a staffing limit as much as a technical one.
7. **The control plane's own database** (SQLite, one writer) is not the limit for a long time: it holds accounts, plans, usage and the audit log, not content.
   It matters only when there is more than one control-plane process (section 2.4).

## 2. A path to cloud that keeps isolation and customer-held keys

The principle that makes this tractable: **the unit of placement is already a closed bundle.** A workspace is one folder (an encrypted
SQLite file, a wrapped key, encrypted media) plus one process that holds the customer's key in memory. The service holds no key that opens it.
Moving or backing up a workspace is moving ciphertext, which never needs the operator to read anything.

### 2.1 Workspace placement across nodes
- Add a `node` to each workspace record. The control plane routes by workspace id to that node (it already routes by id, session and hostname to one local pool).
- Replace the local `WorkerPool` with a small **node agent** on each worker machine that starts, stops and health-checks workspace processes. The control plane calls it over a private network with mutual authentication.
- The per-request proof (an HMAC over workspace id, mode, method and path, one minute lifetime) already stops a request meant for one workspace from opening another; keep it, and keep the per-workspace secret in the agent and the process only.
- A node holds each workspace's folder on its **local SSD**. Placement is sticky: a workspace stays on its node. Moving one is a deliberate copy of its encrypted folder while stopped.
- Capacity per node is memory over about 0.3 GB per running workspace, plus headroom for unlock spikes (estimate). The registered-to-running ratio is the number that sets cost, and it is not yet measured: it needs real usage (section 3).

### 2.2 Object storage for media, and the public picture path
- Media is already stored **encrypted** when the workspace is protected, so encrypted objects in object storage are consistent with the model. The unit would be the encrypted blob; the workspace process fetches and decrypts into its own scratch.
- Cost of that: every media read becomes a network fetch, so keep recently used media on the node's disk as a cache and treat object storage as the durable copy.
- **The public `/m/<id>.<name>` picture path** (what Instagram and Facebook fetch) is served by the workspace process from its own encrypted database today, and works only while that workspace is unlocked. That stays true with nodes: the control plane routes the path to the node holding workspace `<id>`. If that is ever too slow or too fragile, the alternative is to copy the one chosen picture, decrypted, to a public object-storage location with a short expiry at publish time. Be honest about that choice: **a published picture is public by definition and the operator's storage would hold a readable copy for those days.** It is the customer's chosen public post, but it is a readable copy, so it needs the owner's decision and a line in the privacy notice.

### 2.3 Backups, unlock and relock on node restarts
- **Backups:** copy each workspace's encrypted folder to object storage on a schedule (a stopped or quiesced copy, or SQLite's online backup). The copy is ciphertext and the service still cannot open it. Restore means the customer still types their passphrase. Nothing like this exists yet on the NAS: today's only copies are the ones taken by hand before each deploy.
- **Relock on restart is the hard constraint.** A node restart kills the processes that hold keys, so those workspaces lock and stop posting. Ways to live with it, in order of how much they preserve the model:
  1. Decouple deploys: the control plane (web, billing, admin) and the node agents are separate processes, so a control-plane deploy never touches workspace processes. This costs nothing in security.
  2. Roll node maintenance by draining: tell the customer ahead, restart a node at a quiet hour, and make unlock one tap with a clear banner. What happens to a post that comes due while its workspace is locked must be decided and stated plainly in the product (today it simply does not go out until the customer unlocks).
  3. Anything that lets a workspace come back unlocked by itself means the service holds a key it can use without the customer. That is a different security model (a compromised or curious operator could open workspaces) and it is an owner decision, not an engineering detail. It must not be done quietly, and the privacy notice would have to change.
- **Mass unlock** after an unplanned restart is a burst of 128 MiB Argon2id derivations. Cap concurrent derivations per node and queue the rest.

### 2.4 The control plane's own state, and when it moves
- SQLite is fine for one control-plane process. It becomes a problem only when you want **two** control-plane processes for availability, or want to deploy with no gap. At that point move it to a managed Postgres (or run a single primary with a replicated, read-only standby) and keep the audit log append-only.
- It holds no customer content: accounts, plans, usage counts, sessions, licence ids and the audit log. Back it up separately from the master key, as the control-plane guide already says.

### 2.5 Cloudflare tunnel versus a normal load balancer
- The tunnel is the right front door at this size: no port is opened at home. Its limits are that it is one connector on one connection and it fronts one origin.
- In the cloud, a normal load balancer with a certificate in front of two or more control-plane processes, and private networking between the control plane and the node agents, is the standard shape. The tunnel can stay in front of the NAS-hosted parts while both exist.
- The payment webhook is already forwarded by the control plane on its own address (`/v1/webhooks/stripe`), so it does not depend on the tunnel's route table.

## 3. Cost per workspace, and the margin model

A workspace's infrastructure cost has four parts. Each is stated as a formula, because the prices are the owner's to get quotes for:

- **Compute share** = (monthly price of a node) ÷ (workspaces one node carries). A node carries about (usable RAM ÷ 0.3 GB) *running* workspaces (estimate), and only a fraction *r* of registered workspaces run at any moment. So **registered workspaces per node ≈ (usable RAM ÷ 0.3 GB) ÷ r**. Today there is no measured value for *r*; the first real customers should be used to measure it (running count over time).
- **Storage share** = GB stored × (price per GB-month of the disk or object storage) plus a copy for backup (so about twice the GB).
- **Network** = media leaving the service to the networks, plus object-storage reads. Posting is small; video is the part to watch.
- **Fixed** = control plane, database, monitoring, mail, the tunnel or load balancer, divided over all workspaces.

**Break-even ceiling, no vendor price needed.** Today `usage.ts` assumes **100 cents per workspace per month** for "the share of the server and its upkeep" (`FIXED_CENTS` is 101 with the sign-in mail). So a node price *P* is acceptable only if **P ÷ (workspaces per node) ≤ $1.00**. For example, a node that carries 300 registered workspaces is within the current margin model if it costs no more than $300 a month all in; one that carries 100 must cost no more than $100. These are examples of the arithmetic, not quotes.

**Should infrastructure cost become a term in the margin model?** Yes. Today it is one lump constant (100 cents) that nothing checks. Recommended: replace it with named terms in `usage.ts`: a per-workspace compute share derived from *node price ÷ carried workspaces*, a per-GB storage cost (already there as the storage unit cost, but without the backup copy), and a per-GB network cost. They would be set from real quotes and from the measured *r*. The margin test then fails if a price change, a bigger allowance or a worse utilisation drops a plan below the 30% level, which is the same protection the quotas already have. The owner names the inputs; this document does not.

Two honest warnings about the margin at scale. First, the plans cap *quotas* but not *processes*: a customer who posts constantly keeps a workspace running, and the compute share assumes most do not. Second, free trials cost compute too: they run processes and hold disk, so their count is part of *r*.

## 4. The smallest first steps, in order

1. **Measure before building.** Record, per hour: running workspaces, unlocks, resident memory per process, disk per workspace, and the largest scratch use. Put it in the operator view. *No owner decision.*
2. **Back up the workspaces.** A scheduled copy of each encrypted workspace folder and of `controlplane.db` to a second place the owner controls (another disk, or object storage). It is ciphertext, so it needs no security trade. *Owner decides where the copies live and how many to keep.*
3. **Decouple deploys from key-holding processes.** Run the workspace processes under a small supervisor that a control-plane deploy does not restart, so shipping a fix stops relocking everyone. *No owner decision; this is the highest value step for the model as it stands.*
4. **Make the pool limits configurable and visible**, and degrade politely: queue due posts in order instead of returning 503, cap concurrent unlocks, size the scratch to the node. *No owner decision.*
5. **Put placement behind an interface** (`node` on the workspace record; the router asks "where is workspace *n*" rather than assuming this machine). One node today, so no behaviour change. *No owner decision.*
6. **Turn infrastructure cost into named terms in the margin model**, using the measurements from step 1 and real quotes. *Owner supplies the quotes and confirms the 30% level.*
7. **A second node on a cloud host** with the node agent, sticky placement, and a copy-while-stopped move. Use it first for new sign-ups only. *Owner decides the provider and the monthly budget.*
8. **Object storage for media and backups, then a second control-plane process with Postgres,** only when step 1's numbers say the first node is nearly full or one control-plane process is the bottleneck. *Owner decides the provider.*

**Decisions that are the owner's, not engineering's:** where backups live; whether a published picture may sit as a readable public copy in object storage (2.2); whether anything may let a workspace come back unlocked without its customer (2.3, which changes the privacy promise and must not be assumed); the provider and the budget for a cloud node; and the margin level the plans are held to.

**What this page does not claim.** It does not claim the design has been load tested, that the figures above hold at ten times the size, or that moving to cloud is free: the relock constraint and the need to hold the operator-cannot-read promise make it slower to scale than an ordinary web app.
