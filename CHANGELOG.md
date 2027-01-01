# Changelog

## Unreleased

## 1.2.1 (2027-01-01)

### Fixed
- Hosted edition: limits on paths, uploads and visitors are applied however an address is written; visitors have request counts of their own and never put out a workspace its owner is using.
- Hosted edition: a renewed licence lifts only a pause that licensing put on, and refused sign-in tries no longer lengthen the wait.
- Hosted edition: mail servers, mailboxes and Haven agents must be on the public internet, except in an operator's own workspace. Routes open before sign-in take small requests only.
- A bare domain such as example.com now counts as a link for X's allowance.
- The Docker image and the desktop app carry the license and third-party notices. The desktop app's Node.js and D-Bus libraries are updated, and its build hands signing secrets only to the steps that sign.

## 1.2.0 (2026-12-31)

### Signing in and access
- The operator page asks for a passkey as well as the mailed link. The first time, the setup code from the service's log adds it.
- Access tokens can have an end date.
- Wrong tries are counted per caller, and sign-in links are steadier.

### New: a hosted workspace can keep working while it is locked
- **Your account, then Keep working while locked**: release campaigns, scheduled texts and emails, and access tokens carry on with nobody there, also after a restart, an update or a quiet hour. Turning it on takes the passphrase once. Screens still ask for it, as before.
- It is off by default and offered only to the operators' own accounts (or `SHOUTFETTI_CP_KEEP_OPEN`), because for this the service holds a key. `docs/MANAGED.md` says exactly what that costs.
- **Access tokens** on the account page are listed, can be withdrawn, and can be held to *prepare* or *prepare and post*. Only those work behind locked screens. A new token is shown when it is made.
- Tools that use an access token can write as well as read.
- An existing workspace is brought up to date with the posts it has waiting left as they are (`test/managed-keepopen.test.ts`).

### New: release campaigns, one yes for all the posts of a new version
- **Social, then Releases** shows the posts that came with a new version of an app, with their clips, their words for each network, and what each one waits for. **Approve all** is one press for the whole campaign. A post then goes on the calendar once every platform it waits for really has the version: the App Store, Google Play, the Microsoft Store or GitHub Releases, read every half hour from their public pages, or marked by hand or by the release pipeline. Test builds (`-rc`, `-beta`, pre-releases) never count.
- The yes covers exactly what was shown (words, files, accounts, platforms, times). Anything that changes takes it back, and so does switching posting off. A token with only Read and Edit can bring a campaign (`POST /api/social/releases`) and cannot approve it.
- Posts of different apps are spaced out, first posts go before follow-ups, and a post that found no room for three weeks is let go. A newer version's yes stops what is left of the older one.
- `shoutfetti social releases` lists them. New table `social_releases` (migration 15); nothing that schedules drafts by itself reads it. Nine languages, tests in `test/releases.test.ts`.

### Add: hosted scheduled posts go out while the workspace is locked (the send queue is now connected)
- A hosted workspace seals each waiting social post for the send worker (one post per envelope: its words, its files, and the sign-ins of the accounts it goes to, nothing else), and the worker publishes it at its time with the same publishers a workspace uses. Covers posts straight to every network and posts queued for SmartPost. Texts, email campaigns and automatic scheduling of drafts are not in the queue and still need the workspace unlocked.
- With a send queue the worker is the only publisher, so a post cannot go out twice. What happened comes back sealed to a key only the unlocked workspace holds. A post is taken back before it is changed, moved or cancelled; one that is going out at that moment answers "It is being sent right now". Sign-ins the worker renews are kept for later posts and handed to the workspace at unlock.
- New `sendworker` service in `deploy/managed/compose.yaml`, new `worker.key` (made by `make-keys.sh`), and the control plane reads `send.key.pub`. Without the public key nothing changes. New tables `send_sealed` and `send_media`. One new phrase in all 9 languages.
- Tested against the pretend X network (9 new tests); not yet tried against a real network. See `docs/MANAGED.md`, the send queue.

### Add: invite-only sign-up (`SHOUTFETTI_CP_SIGNUP=approval`)
- Anyone can ask for a hosted account; nothing is made until an operator approves. A request becomes a *pending* account (no workspace, session, process, plan or licence call), the requester is mailed "received, approved by hand, we cannot say how long", and the operators get a private single-use link to a confirm page whose Approve and Decline buttons are POSTs, so mail scanners cannot decide. Approve makes the workspace and mails a 48-hour sign-in link; Decline is silent and blocks the address; Revoke suspends an approved account (sessions end, nothing is deleted, approving again restores it, the licensing poll never resumes it). Operator list/approve/reject/revoke endpoints and a Requests section in `/cp/admin`. The request form answers the same for every address. Limits: 3 new addresses per origin per day, 50 a day in all, 200 waiting, burst notices collapse into one digest. Existing accounts become `approved` by a column default and are not touched; the default mode is unchanged, and an older image treats `approval` as closed. Wording matches the Lightpost approval flow (requester "received", approved mail, owner notice, "while we test the service"), in all 8 languages. 10 new tests.

### Fix: file races closed in the vault scratch wipe, the send key and the hosted site loader (code scanning)
- Scratch-file wipe (`wipeFile`) now opens the file once (refusing a link where the system supports it) and takes its size from that open file, instead of checking the path and opening it afterwards.
- Creating the send key no longer checks whether the key exists before writing: it creates the file exclusively (`wx`, 0600) and treats "already exists" as the answer. The on-disk format is unchanged.
- The hosted-site folder loader checks and reads each file through one open handle. Dead code removed in the lock page, the vault encryption journal, the move confirmation pass and one test. No behaviour change.

### Fix: switching to another licensing service no longer strands existing accounts
- The stored licensing account ids (`cp_accounts.lic_id`) only mean something to the service that minted them. When the licensing service answers 404 for a stored id (a sync, checkout or the portal), the control plane now mints the account again from its own reference (`cp:<id>`), stores the new id, forgets the old status, plan, period and manage link, and retries once. A customer with a live licence on the new service is picked up by that same sync.
- What a former test subscriber sees: a paid assignment from the old service is removed (it only ever came from the licence poll), so the workspace falls back to a complimentary plan if it has one, and otherwise to the free trial (a trial comp is written so it never ends up with no plan and no quota). A complimentary plan is never touched. Nobody is paused by this (no licence is never a reason to pause), a workspace the old licence had paused is resumed, and nothing is deleted. Data over the trial's storage stays; only new storage is refused until they pick a plan. Each rebind is audited as `licence.rebound`.

### Fix: plan end and renewal dates showed as January 1970
- The licensing service reports the end of a paid period in Unix seconds (Stripe's way); the plan page formats milliseconds, so "Your plan ends" read Jan 21, 1970 and every renewal date was wrong. The control plane now converts in one place (`periodEndMs`, used by the plan view); a value already in milliseconds is left alone, so rows saved before the fix read right too without a migration. `endsAt` is the only consumer of the stored period end: grace, pausing, meter windows and usage periods do not read it (the licensing poll keys on status). The old test fed milliseconds into the fake licensing service, which hid it; it now feeds seconds, plus a unit test with realistic values.

### Fix: the plan page now follows a checkout to the end
- Back from the payment page (`#/settings/plan?paid=1`) the page used to refresh five times over 15 seconds with nothing on screen, and the provider's events can take longer (13 seconds in the first test). It now says "Payment received. Finishing setting up your plan. This page updates by itself.", refreshes every 2 seconds until the plan is no longer the trial, and after a minute says plainly that the payment is taking longer than usual and nothing is lost. The timer no longer restarts on every render. Two new strings, all 8 languages.
- `/cp/page.js` is now requested as `/cp/page.js?v=<content hash>`: that exact address is cached for a year (immutable), any other address is rechecked every time, so a deploy can never leave a browser on an old script. (The previous header in this tree was five minutes, not a year; the year-long header seen live is the web app's hashed `/assets/` files, which are safe because their names change with their content.) Test added.

### Fix: operator sign-in no longer asks for terms
- The operator page (`/cp/admin`) sent its hidden `acceptTerms` field as the string "yes", the service wanted `true`, so the link was never sent ("Accept the terms and the privacy notice to continue."). An operator is not a customer: the terms check now applies to customer sign-up only, the hidden field is gone, and the reply is still the same for an operator and a stranger. No other form posts a string where a boolean is required (the only other string flag, the customer `signin`, accepts both). Test added.

### Operator: Remove complimentary plan
- A workspace on a complimentary plan (for example from `SHOUTFETTI_CP_DEFAULT_PLAN`) shows **Remove complimentary plan** in the operator list (`POST /cp/admin/api/workspaces/:id/uncomp`, reason required, audited). It goes back to the free trial so checkout can be tested again; it never touches a paid assignment, is refused for an account with a paid licence, deletes nothing and pauses nothing. Nine languages; tests added.

### Owner-run script to connect billing in Stripe test mode
- `deploy/managed/connect-licensing.sh` (with `--dry-run`) checks licensing from the control plane's network and refuses unless it reports test mode, makes the service token without printing it, registers it, and sets the licence URL and billing open in `.env`, with backups; it restarts nothing and prints the restart commands and a verification checklist. `deploy/managed/billing-off.sh [--unlink]` turns billing back off. Tested against a stub `docker`, never against the real NAS.

### Final prices: one price per plan, the same on the web and in the stores (owner decision)
- **Starter $6.99 a month or $74.99 a year; Pooled social $14.99 or $159.99.** X allowances stay 70 and 200. The store price points equal the web prices (`STORE_PRICE_POINTS` and the plans' `store` fields; a test checks both). Every channel clears the 30% level with these allowances: lowest cells are the store yearly prices at 32% and 33%. The pricing page's numbers are read from these plan definitions, so they follow.
- The margin test now also runs the cloud lines (`CLOUD`, `CLOUD_COSTS`, `cloudFixedCents`, sourced and assumed inputs in [docs/CLOUD-MARGIN.md](docs/CLOUD-MARGIN.md)) at launch, growth and scale: the same prices clear 30% there too.
- **Own keys is unpriced and not offered** (the earlier price approval is withdrawn): its price and store fields are gone, billing cannot assign it, and the operator can still comp it behind `SHOUTFETTI_CP_OWN_KEYS=1`.
- `docs/MANAGED-PRICING.md` regenerated from the plan definitions.

### Cloud margin analysis (docs only)
- [docs/CLOUD-MARGIN.md](docs/CLOUD-MARGIN.md): the flat 100-cent server share replaced by named cloud lines (compute, shared fixed, storage, backups, egress, mail), every input labelled as an assumption or a cited published price; margins for the candidate price sets at the 30% store cut, the 15% small-business cut and the web fee, break-even workspaces, and the smallest fixes. Nothing enforced or changed.

### Scaling analysis for the hosted edition (docs only)
- [docs/SCALING.md](docs/SCALING.md): where one NAS, process-per-workspace and one tunnel run out (measured and from-the-code numbers, estimates labelled), a path to cloud nodes that keeps customer-held keys, cost per workspace as formulas (no vendor prices), whether infrastructure should become a term in the margin model, and the first steps in order with the owner decisions marked. Nothing built or changed.

### Hosted: the payment webhook is forwarded by the control plane
- `POST /v1/webhooks/stripe` on the service's own address is passed to `SHOUTFETTI_CP_LICENCE_URL` (`/v1/webhooks/stripe`) with the raw body byte for byte and the `Stripe-Signature` header; the licensing service checks the signature. The body is never parsed, re-encoded or logged, no cookie or credential is forwarded, the body is capped at 256 KB, the wait is 10 seconds, and there is no rate limit so a retry always gets through. Answers 503 while the licensing address is unset and 502 if it does not answer. Only that exact path and POST; named in the route guard test. The Stripe webhook endpoint is therefore `https://shoutfetti.wemiller.com/v1/webhooks/stripe` and needs no Cloudflare route. `test/managed-webhook.test.ts`.

### Hosted: texting is open on the customer's own phone or carrier; the operator has an off switch
- Owner decision: the service never sends a text and has no carrier of its own. A hosted workspace texts from the customer's own phone (Shortcuts) or through their own Twilio or Telnyx account, with their own registration and responsibility, so there is **no operator approval step**. Before this the whole texting area (settings, phone shortcuts, carrier credentials, going live) was refused for every hosted workspace, so neither path worked. Nothing goes live until the customer sets up their number or account and confirms it. Self-hosted is unchanged.
- The operator's kill switch stays: a **Turn texting off** button per workspace in the admin list (a reason is required and audited; it restarts the workspace and locks it until its owner unlocks it). Putting it back is the admin API only. A workspace switched off says so. New database column `texting_off`; the old opt-in column is no longer read.
- The terms now say what is true: your own phone or carrier, no texts from the service, the opt-in and imported-list rules, and no texting for direct-sales or multi-level-marketing sellers. The texting policy and the other hosted docs agree. `test/managed-controlplane.test.ts`.

### Hosted: pictures and videos a network fetches (Instagram, Facebook) no longer fail with 401
- A scheduled Instagram post on the hosted service gave up with "Instagram could not fetch the picture just now". The address Instagram fetches (`/m/<name>`) is on the service's own address, where a request without a sign-in is turned away, and a network sends no cookie. The address now names the workspace (`/m/<id>.<name>`); the control plane passes that one read-only path to that workspace without a session (it never reads one) and the workspace answers from its own public pictures, or 404. Every other path without a sign-in is still 401, and a workspace on its own hostname and a self-hosted install are unchanged. Posts to every network that fetches from this address (Instagram pictures and reels, the Facebook photo) use the same address. Texting pictures use another address and texting is off on the hosted service, so they are not changed. `test/managed-controlplane.test.ts`.

### Interface polish: Social accounts, Settings and shared pieces (no behaviour or security change)
- **Social > Accounts:** one list of connected accounts grouped by network with a status and next step each, one **Connect an account** button and a picker; each network's steps with a progress strip appear only once chosen; limits, auto-fill and move tools under Advanced. In the hosted edition it says shared posting is not available yet.
- **Settings** is now sections with a left nav (tabs on phones): Account, Security and keys, Business and messages, Connected accounts, Texting, Email, Data, and Plan and billing (hosted only, with the optional-support note). Texting and email setup moved here from Inbox (old links redirect). Save bar and unsaved-change guard on the business form; token form folded; revoking a token asks first; restore marked as a danger action.
- Hosted edition: no developer-app form (client ID or secret) is ever shown. Networks whose app the service provides (`shared`) say so and show just a log in button; a network the service has not set up yet also shows only the log in button, and the server's plain error if it cannot yet. Self-hosted keeps its own-app forms.
- **Plan and billing** is wired to the control plane's `GET /cp/api/plan` and its checkout, portal, change, cancel and resume actions: a first plan is chosen with plan buttons (only when checkout is allowed), and everything after that (change, cancel, resume, payment method) is one **Manage subscription** button into the provider's portal; an over-storage note explains paused uploads; usage is shown per network (X as an allowance, a link counting as 14); store-managed plans link to the store; plans with nothing to pay have no buttons; billing off still shows everything as "Available when billing opens". Built from a typed `PlanView` (`web/src/plan.ts`) with a fixture for each state (trial, active, grace, expired, refunded, managed in a store): usage bars, changes listed as "Available when billing opens" (never buttons), data and close-workspace entry points, and the optional-support note. Today it is filled from `/cp/api/me`; only `fromControlPlane` changes when the billing API exists.
- Shared `EmptyState`, `Section`, `Steps`, `SaveBar`, `Loading`; consistent page headers on History and Import; 44px touch targets; warnings are orange-red instead of amber. `/api/auth/status` now says `hosted`.
- Nine languages for 106 new phrases (machine translated, unreviewed). Audit in [UI-POLISH-AUDIT](docs/UI-POLISH-AUDIT.md); `test/ui-structure.test.ts`. Nothing was viewed in a browser.

### Managed control plane (no change for self-hosted installs)
- Plan and billing for hosted customers: one plan view (plan, state, period end, usage against limits, optional-support and nothing-is-deleted notes), checkout and a 'Manage subscription' portal that are the licensing service's hosted pages (it owns payments, the webhook and entitlements; this service holds no payment key), licensing as the source of truth, App Store / Play customers shown their store, a plan that does not fit stored data refused at checkout. `SHOUTFETTI_CP_BILLING_OPEN` switches it on; off by default.
- One named margin level (`MIN_MARGIN`, 30%, `SHOUTFETTI_CP_MIN_MARGIN`) now decides every plan: web monthly and yearly, App Store and Play prices after the store's cut, a 4% refund/chargeback/tax reserve, X as a first-class cost. A plan under the level fails the tests and cannot be assigned. X allowances lowered (Starter 70, Pooled 200), whole-service X day budget with an alert, and "X allowance this month: 40 of 70 used" messages. The operator view shows the level and each plan's headroom.
- The container health check sends the service's public Host header, so a healthy service no longer shows as unhealthy.
- Hosted workspaces sign in to X, YouTube, Facebook, Instagram and Threads through the service's own developer apps: root-only secret files (`secrets/shared_<network>`), only the token exchange relayed by the control plane to that network's own address, per-network monthly allowances on every plan, whole-service daily/monthly ceilings, an off switch per network and a block per workspace, honest errors when a limit is hit. The Social accounts status carries `shared: true`. Self-hosted is unchanged. See `docs/MANAGED-CREDENTIALS.md`, `docs/MANAGED-PRICING.md`.
- Hosted service pages redesigned to match the marketing site (header, hero, cards, footer with privacy/terms/pricing, light and dark, phone to desktop). The emailed-link page now says who the link is for and when it expires, offers a different address, and the getting-started steps show only for a new account.
- Hosted plan prices set (Starter $5.99 or $59.99 a year; Pooled social $12.99 or $129.99 a year; trial free), each checked against a 30% worst-case margin on documented planning costs (docs/MANAGED-PRICING.md). No billing yet: sign-ups still get the trial.
- **A real multi-tenant front door** (`src/server/managed/controlplane/`, started only with `SHOUTFETTI_MODE=managed`, `npm run controlplane`): sign-up and sign-in by one-time emailed link (same answer for every address, hashed single-use tokens, rate limits, operator's own SMTP), a small encrypted control-plane database that holds who the customers are and never their content, and a reverse proxy that maps each request (session, `sfc_` API token, or a customer's own hostname for public pages) to exactly one workspace.
- **One process per workspace**, started with **no data key** (it starts locked; only the customer's passphrase opens it), listening on loopback only and answering only requests that carry a short-lived proof for that workspace, method and path. Idle shutdown (which locks the workspace), health checks, crash replacement, and a check that every answer names the workspace asked.
- **Lifecycle and operator view:** suspend, resume, delete with crypto-shred (the wrapped key and files, and the send queue, are removed), manual plan comp with a reason, hard storage quota counted on real uploads, per-workspace rate limit, an operator page that lists metadata only and has no route into a workspace, and an audit log of every operator action.
- **Tests:** `test/managed-controlplane.test.ts` (17 end-to-end tests with real workspace processes: cross-tenant reads, writes, ids, paths, cookies, hostnames, tokens, forged headers, direct port access, wrong proofs) and `test/managed-routes.test.ts` (fails if a route skips tenant resolution, is added around the router, reads a workspace from the request, or lets an operator route open a workspace).
- **Customer-held keys (owner rule, 2026-12-11: the operator must not be able to read customer data).** A hosted workspace is the self-hosted passphrase vault (Argon2id, recovery key, key file, passkey): it starts locked, the customer chooses a passphrase on first run (cannot skip), and the service holds no key that opens it. The master key protects only the control plane's metadata. Honest limits (a compromised operator with root can capture keys while unlocked or serve changed client code; metadata is visible) are in docs/MANAGED.md.
- **Onboarding pass:** the hosted first-run page no longer shows a setup code or a skip-encryption link (the emailed link already proved who you are); the sign-up, sign-in and passphrase pages share the app's look (light and dark) with a four-step progress strip; after the recovery key you choose a blank start or restore from a move file; errors say what happened and what to do instead of "Something went wrong"; the sign-up copy no longer claims the service holds your keys. Nine languages.
- **Send queue** (`src/server/managed/sendqueue.ts`): envelopes sealed to a send key (X25519 + AES-GCM) that only the send worker can open; deleted after send, failure, cancel, expiry and workspace delete; the operator sees counts, times and failure codes only. The binding to the networks' publishers is not built yet.
- The `Runtime` takes a hosted-workspace option: protection required, texting off unless the operator allowed it. `src/server/index.ts` now dispatches between the single-owner server (`standalone.ts`, unchanged) and the control plane.
- Owner decisions 2026-12-11: open sign-up on a `trial` plan (512 MB hard storage ceiling, nothing pooled), one shared hostname (session picks the workspace; no per-tenant domains), mail from `noreply@wemiller.com` with SPF/DKIM/DMARC documented, and a mail stub that prints links for operator addresses only.
- Nine languages for every new phrase. Docs: [the control plane](docs/MANAGED-CONTROLPLANE.md) (what is and is not built), and what server-held-key storage protects in [credentials](docs/MANAGED-CREDENTIALS.md). Not run in production yet; no billing code; sign-in strength is the customer's email account until passkeys are added.

### Managed: licensing adapter and LAN-only deploy
- Licensing adapter for the shared licensing service (`shoutfetti-managed`): pulls entitlements every 15 minutes, pauses (never deletes) a customer who paid and lapsed, never touches a trial, keeps the last status on an outage, erases the customer there when their last workspace is deleted. Key from a 0600 file; no checkout or licence issue wiring yet.
- `deploy/managed`: LAN-only port (no tunnel unless `--profile tunnel`), `make-keys.sh` makes the master and send keys on the machine without printing them. Plain http accepted for private addresses, for rehearsal only.

### Import a self-hosted install into the managed service (dogfooding)
- The normal "Restore from a move file" flow works in a hosted workspace (the upload passes the proxy); the owner keeps a passphrase and the workspace is locked until they unlock it.
- **Per-workspace texting policy:** off by default; the operator can switch it on for one workspace with a reason (audited, restarts the worker). Customer default unchanged.
- `npm run cutover:preflight` (nothing due in the next hour), `npm run sample:move`, `npm run cutover:import`; [cutover runbook](docs/MANAGED-CUTOVER.md).
- Tests: a seeded self-hosted dataset imported through the proxy and read back after a restart and unlock, preflight window logic.

### Move to a cloud server with one command (no change for installs that do not use it)
- **`npm run migrate`** moves a running, encrypted Shoutfetti (for example on a NAS) to a small cloud server: it makes a Hetzner server (or uses any Debian or Ubuntu server over ssh), installs Docker with only ssh open, sends the current image, copies the **encrypted data folder byte for byte** (it never needs the passphrase), checks every file by sha256 on the server, starts the app behind `cloudflared`, and verifies `/healthz`, that it is locked and that the lock page is served. Then it prints exactly what is left: the Cloudflare route, unlocking, and a new passkey by recovery code if the address changed.
- Safe by construction: `--dry-run` changes nothing and needs no network; the old copy is only read (`docker cp`), never stopped, changed or deleted by the script, so it is the rollback; a rerun cannot overwrite data already on the server; secrets come from the environment or a hidden prompt, never from options, files or a command line.
- Docs: [Moving Shoutfetti to the cloud](docs/CLOUD-MIGRATION.md) compares Hetzner, other VPSes and Fly.io with honest costs and limits, and documents the rollback. Not yet run against a real provider.

### Managed edition foundation (no change for self-hosted installs)
- **The workspace is now a value on the database handle, not a global.** `WORKSPACE = 1` and every `workspace_id = 1` are gone; about 130 queries on the eight workspace tables that did not name `workspace_id` (they relied on there being one workspace) now do. A self-hosted install always has workspace 1 and behaves as before.
- **Tests that keep it that way.** `test/workspace-guard.test.ts` reads the schema and every SQL string in `src/server` and fails on a query that omits `workspace_id` or hard-codes a workspace. `test/workspace-isolation.test.ts` puts two workspaces in one database and proves, table by table, that one cannot read, change or delete the other's rows.
- **A database, folder and keys for each workspace** (`src/server/managed/`), with keys derived from a server-held master key and a per-workspace salt, and deletion that destroys the salt first. Behind `SHOUTFETTI_MODE=managed`; unset (the default) reads nothing of it.
- **A texting policy on the handle.** A managed workspace has texting off whatever its data says: `isLive` is false, turning it on and every texting setting change are refused, incoming texts and phone-shortcut calls are ignored.
- **A usage meter with hard quotas and a plan table** (`src/server/managed/usage.ts`): atomic per-tenant limits for what costs us money, and a margin check that refuses a plan whose worst case is unprofitable. No prices are set; nothing is billed.
- Docs: [Managed edition](docs/MANAGED.md) (what it does and does not protect), [credentials and developer apps](docs/MANAGED-CREDENTIALS.md), [texting policy](docs/MANAGED-TEXTING-POLICY.md), [sign-up and billing design](docs/MANAGED-BILLING.md). Design only for routing, sign-up and billing.

## 1.1.1 (2026-12-10)

Fixes, and the first desktop release that can update itself.

- **Desktop: signed updates.** The installers now carry a signing key for updates, so from this version on the app can check for a newer release and install it. 1.1.0 cannot update itself: install 1.1.1 by hand once. Mac and Windows installers are still not code-signed, so the first-launch warnings stay.
- Fixed: the text outline thickness slider had almost no effect, because the outline was drawn about twenty times too thin. It now matches the number shown, and a test counts the outline's pixels to keep it that way.
- Fixed: when Instagram could not fetch a post's picture for a moment, the post was marked failed for good. It is now asked again a few times, since nothing was posted.
- Added: a "Try the failed accounts again" button on a post where some accounts failed. It asks again for only those accounts and leaves the ones that went out alone.
- Docs: the Facebook and Instagram guide explains that Instagram pictures need a public web address (a Cloudflare Worker is enough), and what to do about "The media could not be fetched".
- Build: Node 26 (LTS) for the Docker image and CI.

## 1.1.0 (2026-12-10)

The desktop app, encryption at rest, direct publishing to more networks with several accounts each, and a big flyer update. Download the app from the release page; Docker stays as the advanced way to run it.

### Flyers: outline and shadow, live preview, themed decorations, half-page print
- **Text outline and shadow (owner's request, 2026-12-09).** Words can have a colored outline and a soft shadow, each with its own size. Drawn in the one renderer, so previews, downloads, texts and posts all match. Optional fields, so every saved flyer draws exactly as before; validated like every other color (plain hex only, sizes kept in range).
- **Live feedback while dragging or sliding.** The picture used to redraw only after you stopped moving (each change restarted the wait, so it never fired mid-drag). It now redraws steadily, one request at a time, showing only the newest answer, and the flyer itself changes as you drag. An item that has moved or been resized shows a cut-out of the last picture at its new place until the new one arrives, so you no longer guess where it will land. Releasing the size slider is not needed to see the result.
- **Click words to place the cursor.** In every words box (flyers, messages, email subjects) a click on text always sent the cursor to the end, because text is not an element and the click reports the box itself. Now only a click on empty space below the words does that.
- **New decorations.** Scenes along the edges and bottom: Fireworks, Palm trees, Tropical, Summer, Beach, Mountains, Camping and Forest; and scattered Football, Soccer, Basketball and Dice (a soccer ball with proper pentagon patches). All drawn in code (no stock art), use the decoration colors, repeat for the same seed, and fit banners and squares. Unit test covers every kind on a wide banner and a small page (no bad numbers).
- **Half-page print, two per sheet.** New size "Print, half page" (5.5 × 8.5 in, 825 × 1275). **Two per sheet** downloads one landscape letter page (3300 × 2550, 300 dpi) with two copies and a dashed cut line, only for half-page flyers (the server rejects it otherwise).
- 21 new phrases in all 8 languages. 3 new tests (581 pass); browser steps added for the click, outline and shadow, and the held slider (run in CI).

### Typing in the flyer Words box in Safari
- **Fixed (owner report, 2026-12-09):** in Safari the Words box on the flyer editor let you delete text but would not take typing. The owner's Safari console log showed the letters were delivered and nothing blocked them, so the cause was elsewhere; the safety net added here (an announced letter that never arrives is put in by hand) stays, and the owner reports typing works better. The click-to-place-cursor bug above was found in the same pass. Browser test added.

### Encryption at rest
- **New (owner's request, 2026-12-09):** everything Shoutfetti stores can be encrypted with a key that is **not on the disk**, so a copy of the disk, the data folder, a Docker volume or a backup cannot be read. The database, its write-ahead log and journal (SQLite3 Multiple Ciphers, ChaCha20-Poly1305 per page, so search and sorting work and tampering is detected), social pictures and videos (chunked ChaCha20-Poly1305, so videos still play and seek), backups, and the keys that used to be files (`secrets.key`, `backup.key`, `edge.key`, now rows inside the encrypted database).
- **Keys:** a random data key wrapped by an Argon2id key from the owner's passphrase, a printable recovery key, and optionally a key file. Changing the passphrase or making a new recovery key only re-wraps the key. `keystore.json` holds nothing that opens anything on its own.
- **Locked by default.** An encrypted install starts locked after every restart; the app serves only the unlock page. The scheduled-post publisher, texting and email cannot run while locked, and posts whose time passes are held as missed, never sent late. Unlock in the browser or with `shoutfetti unlock`. Optional: `SHOUTFETTI_NOTICE_URL` / `SHOUTFETTI_NOTICE_SMTP` tell the owner it restarted locked and when something is overdue; auto-lock after idle; opt-in unlock at start with `SHOUTFETTI_PASSPHRASE_FILE`, `SHOUTFETTI_PASSPHRASE` or `SHOUTFETTI_KEYFILE`, documented as weaker when the secret sits on the same machine.
- **Existing installs** move in place from Settings › Data protection: an encrypted copy is built and every row read back and compared, media is encrypted file by file and read back, then the old files are overwritten. A journal makes a crash at any point resumable with the passphrase. Old backups are re-made under the new key. A banner on every screen says when data is not encrypted.
- **Passkey unlock (one tap).** In Settings › Data protection, add the passkey you already sign in with (Touch ID, iCloud Keychain, a security key). It derives a secret with the WebAuthn PRF extension that opens its own slot in `keystore.json`. On the lock page one tap opens the data and signs you in; it works from a phone, and several passkeys can each hold a slot. Nothing secret is stored: the server sees the PRF secret only for the moment it unlocks. The passphrase and recovery key stay as the fallback for browsers and keys without PRF, and for losing every passkey. 2 more tests, one with a real software passkey assertion.
- **Honest limits** are in the new guide page and in `docs/COMPLIANCE.md`: data in memory while unlocked, what was already sent to carriers and providers, metadata, swap, and old plaintext blocks and snapshots on copy-on-write filesystems.
- Moves between computers (`.sfmove`) work from and into encrypted installs without leaving plaintext on the data disk. Temporary decrypted copies live in memory (`/scratch` tmpfs in Docker) and are overwritten after use. `admin` commands ask for the passphrase. New guide page, OPERATIONS and COMPLIANCE updates. 17 tests, including a scan of the whole data folder, WAL included, for planted markers, tampering, a crash at three points of the move, range-request playback, lock/unlock, the paused publisher and the overdue notice. Guided setup on a personal computer still starts unprotected (with the banner), Docker and `serve` ask for a passphrase first.

### Desktop app (macOS Apple silicon, Windows x64 and Linux x64/arm64)
- **Shoutfetti now runs as a Tauri desktop app**, the main way to use it: download, open, sign in. No Terminal, Docker or Node. The
  server runs on the person's own computer as a managed child process (a bundled, checksum-verified Node 24 plus the server's own code,
  so `node:sqlite`, sharp's native library and the Docker image's exact runtime are the ones used), bound to 127.0.0.1 on a fixed port,
  with the data in the system's per-user app-data folder. The Docker and NAS deployment is unchanged and is now called the advanced
  instance. See [docs/DESKTOP.md](docs/DESKTOP.md).
- **Only the app's own window can talk to the local server.** The shell starts it with a random per-launch secret; every request needs it
  (as an HttpOnly, SameSite=Strict cookie or the shell's header), the Host must be the server's own name and port (DNS rebinding), and a
  browser request marked cross-site is refused. A network's sign-in return and the passkey page in the default browser are the only
  doors for a normal browser, each with its own single-use check. Tauri's permissions are limited to ten commands of the shell's own.
- **Passkeys in the person's own browser.** macOS app windows usually cannot use a passkey for `localhost`, so sign-in and first-run
  passkey creation can be done in the default browser; the app window collects the session from it, and the browser is never signed in.
- **Sign-in return addresses per network**, shown on each card: `127.0.0.1` for X, this computer for YouTube and Pinterest, development
  mode only for Facebook and Instagram, and an https **relay page on the Cloudflare Worker** (`/oauth-relay/<port>/…`, only ever
  forwards to localhost) for Threads, TikTok and LinkedIn. New setting `SHOUTFETTI_REDIRECT_BASE`.
- **Background**: tray or menu-bar icon, closing the window keeps it running, optional launch at login, the computer is kept awake only
  from ten minutes before a post is due until five minutes after, and notifications for missed posts and a locked app. Single
  instance, `shoutfetti://` links that only bring the window forward, links open in the default browser, clean Quit, crash and server logs
  in the app-data folder, no telemetry. Menus and notifications in all nine languages.
- **Takes over a Terminal install by itself**: on first launch it stops the old background service, copies `~/.shoutfetti` into the app's
  folder (leaving the old one with a note), and, if the old passkey was for another address, asks for a new one at first sign-in.
- **Linux**: AppImage (self-updating), `.deb` and `.rpm`, x64 and arm64. Tray through AppIndicator with a minimize-instead-of-hide fallback when the
  desktop has none, XDG autostart, data in the XDG data folder, the Secret Service for the optional remembered unlock (clear message when none
  runs), `systemd-inhibit` while a post is due, and, because WebKitGTK has no passkeys, the passkey in the default browser as the main button.
  CI installs the `.deb` and launches it under a virtual display to check it serves the UI.
- **Updates and releases**: Tauri updater with signed manifests on GitHub Releases. The `desktop` workflow builds both installers on a
  tag, attaches them with `SHA256SUMS.txt` and `latest.json` to a draft release, and signs and notarizes only when its secrets exist.

## 1.0.0 (2026-12-09)

The first release. Shoutfetti is a marketing dashboard for one small business: texts, email, social posting, flyers and labels,
short links and live chat, in nine languages, running on your own computer or NAS, with everything off until you switch it on.

**Tried against real services** (by the owner): texting, email, SmartPost, Facebook and Instagram through Meta, X and
YouTube (social on 2026-12-01 and 2026-12-08). See [docs/SOCIAL.md](docs/SOCIAL.md#first-live-test) for what was run.

**Beta, built from each network's published documentation and a pretend server, not yet tried on a real account:** LinkedIn,
Pinterest and Threads (marked Beta in the app), and also Bluesky and TikTok. Send your first real messages to yourself anyway.

### Setup links and what works before approval
- Every direct network's card now has links beside each field to the exact page where the value is found, a numbered "Get set up" list
  with a Copy button for the redirect address, and two short lists: what works right away, and what needs the network's approval first,
  each with a source link. One file, `src/shared/networkLinks.ts`, drives the cards and the guide pages (a script writes the guides' blocks
  and a test fails if they drift). Links to Meta, X and TikTok pages could not be fetched when this was written and are marked **not verified**.
- Google's current page says videos from unverified YouTube projects are not forced private. The YouTube guide and card say so.

### LinkedIn, Pinterest and Threads, directly (beta)
- **Beta:** built from each network's published API and a pretend server, **not yet tried on a real account**. Marked Beta on the connection card, in the account picker, and with a warning on each post.
- **LinkedIn** (text, up to 20 pictures or one video; pages when LinkedIn approves them), **Pinterest** (picture, 2 to 5 pictures or video pins on a chosen board) and **Threads** (text, pictures, videos, carousels; 500 characters). Each uses the owner's own developer app, a sealed token, and posts only what was scheduled.
- Guides for each say honestly where the network needs approval or app review first. 44 phrases in all languages. Tests for sign-in, sealed tokens, each kind of post, limits, renewal and disconnecting.

### Closing the gaps in posting directly
- **Instagram:** a carousel may now mix pictures and videos, and a GIF is turned into a short video (with ffmpeg, now in the Docker image) before it goes out. Without ffmpeg a GIF is still refused, and says why.
- **YouTube:** videos waiting for their time are listed under Accounts with their title and a made-for-kids box. Titles can be edited and the answer set per video or for all, until the video is sent.
- **If the computer is off:** Facebook already holds its posts itself (20 minutes to 29 days ahead), so they go out even then. Shoutfetti now also notes when it was not running and says so under Missed, with the missed-post email as before. Instagram, X and YouTube have to be sent from here, so they cannot be held.
- **Bluesky, directly:** connect with an app password (free), post pictures and words, links become links, 300-character limit checked. LinkedIn, Pinterest and Threads are not built: each needs its own developer app and approval from the network, which cannot be done from here.
- Tests for each, 30 phrases in all languages.

### More than one account on X, YouTube and TikTok
- **New (owner's request, 2026-12-08):** connect several accounts on each platform, like Facebook and Instagram already allowed. The developer app's keys are shared, so nothing new is set up: on the connection page press **Add another account** and sign in as the other one. Each account is listed by name, picked by name when posting, and disconnects on its own without touching the others or the app's keys. Signing in to one that is already connected reconnects it instead of adding a copy.
- **Safe for what is already saved:** the single account saved by earlier versions is moved to the new list the first time it is read. A sign-in that stops working marks only that account for reconnecting, and posts to one account never use another's sign-in. YouTube's Google sign-in now opens its account chooser.
- Guides for X, YouTube and TikTok explain adding another account. Two phrases, nine languages. Tests for X and YouTube (add, post as the chosen one, reconnect, disconnect one) and for the old single-account format.

### SmartPost and your own accounts stay apart
- **Fixed (owner's report, 2026-12-08):** with accounts connected directly, auto-fill kept feeding drafts into SmartPost (25 posts, ids 336-360) and SmartPost's cap raised "SmartPost's limit is reached" over the calendar. Now drafts go straight to the direct accounts (SmartPost accounts swapped for their matching direct ones, no slot limit), and only drafts with no direct stand-in use SmartPost.
- SmartPost's slow answers, limits and errors are isolated from the direct publisher; with nothing routed through SmartPost no call is made to it in the background (its own list is read about every six hours), and its problems show only under Accounts. People with only SmartPost see no change.
- **Send through my own accounts** on a failed or held post that was routed through SmartPost (X's 280 characters are handled by saving a draft with the real length). The SmartPost move also picks up posts still waiting to be sent there. Six phrases in nine languages; tests in `test/smartpost-apart.test.ts`.

### Missed posts: shown, and moved with one press
- **Added (owner's request, 2026-12-08):** when Shoutfetti misses a direct post's time (computer off, restarting, or unable to send within 25 minutes), the post no longer just fails quietly. It is listed as **Missed posts** on Home and Social with the reason, and **Reschedule to the next open slot** (or **Reschedule all missed**) moves it to the soonest time that passes the time rules and keeps 30 minutes clear of other posts on the same accounts. Accounts that already published stay as they are.
- The owner is emailed once per missed post through the mail server and address already set up for the iPhone wake-up, with no post text. Nine phrases in nine languages; tests in `test/missed.test.ts`.
- The SmartPost move now stops at its first error instead of carrying on (SmartPost's rate limit had it hammering the cancel call); a later press continues.

### Move every post out of SmartPost
- **Added (owner's request, 2026-12-08):** a card under **Accounts**, and `/api/social/move`, that moves everything scheduled in SmartPost into the accounts connected directly, so SmartPost is no longer needed. Three steps, none automatic: **check** (reads SmartPost, copies the files, matches each account, runs the usual checks; nothing scheduled or cancelled), **schedule** (exactly the list that was looked at, by digest), and **cancel in SmartPost** (only posts whose copy is scheduled here; irreversible, so it asks).
- Handles both posts made in SmartPost itself and the ones Shoutfetti sent there, which keep all their own settings. A PNG for Instagram becomes a JPEG; a missing YouTube title is made from the first sentence and the app's name; a tall video of 3 minutes or less becomes a Short; made-for-kids defaults to No and says so. Posts that cannot move say why and stay in SmartPost. The X charge (1.5 cents, 20 with a link) is totalled first. Looking again never copies a post twice.
- SmartPost's per-account settings are now kept when its list is read, where it reports them. 35 phrases in nine languages; tests in `test/move.test.ts`; documented in [docs/SOCIAL.md](docs/SOCIAL.md#moving-everything-out-of-smartpost).

### YouTube: the "not audited" warning goes once a video has gone public
- **Found 2026-12-08 on a real account:** a direct YouTube post went public at its time, but Shoutfetti still warned that a project that has not been audited keeps videos private, because the warning was fixed text shown for every project.
- **Now it learns.** When a video is seen public at its time, Shoutfetti notes that the Google project is audited: the warning on the plan and the "Important" line on the YouTube card are replaced by "A video went public at its time, so Google has audited this app." A video held private never undoes an audit that was seen, and nothing is assumed before the first one. Three phrases changed, in nine languages; tests added.

### YouTube is scheduled in Shoutfetti, not on YouTube
- **Changed (owner's request, 2026-12-08):** a YouTube video is no longer uploaded ahead as private with a publish time. Like X, Shoutfetti keeps the video and the post until the time, then uploads it as public. The post can be moved or cancelled freely before then, and nothing is left on the channel.
- **Removes the take-back switch** added earlier the same day: Shoutfetti never needs to delete a video, so the sign-in asks Google only for `youtube.upload` and `youtube.readonly` and nobody has to re-approve anything. Once a video is already uploaded, a move or cancel says to use YouTube Studio.
- Now needs Shoutfetti running at the time, and a large video goes public a few minutes after it. The time needs only the usual 5 minutes ahead, not 15. A Google project that has not been audited is noticed right after the upload instead of half an hour later. A daily upload limit that lasts past the time now ends as a failed post. Guide, card text and phrases updated in nine languages; tests rewritten.

### Instagram signed in to directly (no Facebook Page)
- **Why:** Facebook Login finds an Instagram account only through a Page it is linked to, so an Instagram professional account that works in SmartPost (which signs in with Instagram Login) was invisible to the direct route.
- **New card under Social, Connection: "Instagram, directly".** Its own Instagram app ID and secret (the Meta app's Instagram product, not the Meta app's own), its own redirect address (`/api/social/instagram/callback`), and a sign-in with `instagram_business_basic` and `instagram_business_content_publish`. The code becomes a 60-day sign-in; Shoutfetti renews it when two weeks remain, whenever it posts or **Check again** is pressed, and asks to connect again only if Instagram refuses it. Publishing uses Instagram's own address with that token: pictures, carousels, Reels and Stories, ready ahead and published once at the time, exactly like the Page route.
- **Both ways live side by side.** Signing in one way never removes the other's accounts; disconnecting one leaves the other; an account reachable both ways is listed once, as the direct one. Same protections as the Facebook way back: single-use state, ten minutes, no cookie needed, and only a signed-in person with a passkey can save, start, check or disconnect.
- Tested against the stand-in in `scripts/fake-meta.ts` (new `FAKE_INSTAGRAM`) in `test/instagram-login.test.ts`. **Not tried against a real Meta app.** Guide: [Post to Facebook and Instagram directly](docs/guide/20-facebook-instagram.md#instagram-without-a-facebook-page). Nine languages for the ten new phrases (AI-translated).

### Move to another instance, in the app
- **Settings → Move to another Shoutfetti**: download everything as one `.sfmove` file sealed with a passphrase (scrypt, then AES-256-GCM in sealed megabyte pieces, each tied to its place so none can be cut, reordered or added; streamed both ways so a large social library does not fit in memory), and **Restore from a move file** on another instance, or on a brand-new one's first screen with its setup code. The file holds a consistent database snapshot, the key that opens the saved provider logins, optionally the Cloudflare Worker and the social library. Opening a file changes nothing and shows what is inside; putting it in is one transaction that keeps the new place's own sign-in, backs up what was there, switches everything off, cancels anything that was waiting, and keeps opt-outs the new place already had. A move stopped between the data and the key is finished or undone at the next start. Downloading switches this instance off by default, so two copies never both send. Guide: [Move to another Shoutfetti](docs/guide/28-move-to-another-instance.md).

### Sending from the iPhone through the Cloudflare Worker
- **It keeps working while the computer is off.** With a Worker, the iPhone's shortcut talks to the Worker (`edge/phone.ts`, Worker version 6: run `npm run setup` to update). The computer hands over approved texts, replies and tests; the Worker gives them to the phone inside sending hours and under the daily limit, takes its reports, honors a STOP at once with one confirmation, answers HELP once a day, and keeps everything else for the computer. Only a fingerprint of the phone's key is on the Worker; a disconnected phone is forgotten there. Unreported texts become *unknown* after 30 minutes and are never repeated.
- **The Worker wakes the iPhone itself** by email when texts are due and the phone has not come (at most one in 10 minutes, six an hour), using the mail server the owner lets the Worker use; the computer then stays quiet so there is never a second one. The Setup check still sees the phone answer.
- Tested against the real Worker code on a stand-in database and mail server, and end to end with the app: a campaign handed over, the computer away, the phone draining it from the Worker alone, then the computer collecting. **Not tried on a real Cloudflare account.**

### iPhone sending: pictures, false starts, echoes and the composer
- **Fixed: a test text went nowhere when sending from an iPhone.** "Send this one to my phone as a test" went to the forwarding cell, which is blank in phone mode, so the text was queued with no number and the shortcut failed at Send Message with "couldn't convert Text to Contact" (found by running the shortcut on a Mac, which shows the error the iPhone hides). It now goes to your own number, says so if none is set, and a text with no number is never handed to the phone.
- **Guide: [Set up the iPhone automations](docs/guide/27-iphone-automations.md)**: the five message automations, the email wake-up, how to read the Setup check, what to do when one does not run, and the optional extra triggers.
- **Setup check** on the iPhone card: a tick for the shortcut, for each message automation (STOP, JOIN, YES, HELP, START) and for the wake-up email, each shown only once Shoutfetti has seen it fire. iOS cannot create automations from a shortcut file, so they are made by hand; this shows which are missing.
- **A flyer goes as a picture, not a link.** The shortcut fetches the picture from Shoutfetti with its key and attaches it to the message, so it needs no public address (the address in testing was on a private network, which is why the link did not load). A second plain loop in the shortcut, not nested. A shortcut that does not announce it can do this is still given a link. Reinstall the shortcut for pictures.
- **Texts that merely contain a keyword are no longer kept.** A friend's "yes, see you at five" starts the Message automation; Shoutfetti now drops anything from someone who is not a customer unless it is a bare keyword.
- **Texting your own number is not a reply.** The echo Messages shows is recognised as Shoutfetti's own words and ignored, so a test no longer lands in the inbox flagged as a request to stop.
- **The message box takes typing after a chip.** With only a chip in it, a phone had nowhere to put the cursor, so typed words went nowhere. There is now always a place to type around a chip, and tapping empty space puts the cursor at the end. Reproduced and fixed in iPhone WebKit; checked in the browser test.

### Waking the iPhone by email
- The Email screen has **Fill in for Gmail / iCloud Mail / Fastmail** buttons for the sending server and for the optional mailbox (IMAP), with the app-password help beside them. The user name starts as your From address. Checked in the browser test.
- When texts are waiting and the iPhone has not been to get them, Shoutfetti emails a fixed-subject note (`Shoutfetti wake`) to the owner's own address, and an iPhone Email automation runs the shortcut at once. Never more than one in 10 minutes or six in an hour, held back outside sending hours, and the note says only how many texts wait. **Send a wake-up now** on the card tests it. Tested against a stand-in mail sender only; not tried on a real iPhone.

### Mac runner for iPhone sending
- `npm run phone-runner` makes a Mac run the Shoutfetti shortcut every minute (a launch agent, installed only with `--install`, removed with `--remove`), because an iPhone cannot run a shortcut on a short interval. Documented in the iPhone guide. The plist generator is tested; the first real send from a Mac is not yet tried.

### Haven circles
- **Publish to Haven circles on a schedule** ([guide](docs/guide/26-haven.md), [agent contract](docs/HAVEN-AGENT.md)): each circle is an account. Words can
  go to several circles; a picture or video to one (Haven seals media to one circle's key). Shoutfetti calls a Haven agent at the time with an
  idempotency key per post and circle, so a lost answer is asked again without a second post. The address must be https or loopback, the token is
  stored sealed, a rejected token asks to connect again, and disconnecting holds waiting posts. The real agent is now built in Haven's own
  repository (`core/haven-agent`) and the contract lists its extra error codes (400 and 422).

### Live chat
- **A phone and screen-reader pass on the chat widget.** Each message now says who wrote it to a screen reader ("You said", "{business} said"), a reply is announced while the chat is shut, and focus moves to the message box after the first message is sent. On a phone the chat keeps clear of the notch and home bar and fills the screen when the phone is on its side; high-contrast mode gets visible borders. Five new phrases, in all nine languages. Checked in headless Chrome at phone width and sideways with a stand-in website: send, close, a reply announced, reopen, no console errors. Not tried with a real screen reader or on a real phone.
- **Limits are now tested, and the sign-up API has examples.** Tests cover a flood of sends and polls from one address (the next address is not slowed), a conversation of 300 messages taking no more, a website's 200 new chats a day (yesterday's do not count), and the sign-up API asking one address once however often it is sent, with the same answer each time. [The reference](docs/CHAT-API.md#from-a-websites-server) gains a server example and a table of answers. No behavior changed.
- **Live chat for a website** ([guide](docs/guide/25-live-chat.md), [reference](docs/CHAT-API.md)): one script from the business's own
  address, no outside requests, accessible, light and dark, full screen on a phone, in all nine languages. Visitors chat in real time
  (long polling, which works through a tunnel); a new **Chat** screen shows conversations with unread counts, a browser notice, away mode, and
  blocking. When the owner is away, or no window is open, the widget takes a message and an email address instead. The Cloudflare
  Worker (version 5) serves the script and keeps left messages while the computer is off. Per-website allowed addresses (CORS) and a public key,
  rate and size limits, a honeypot, blocked emails, domains and words, retention (90 days unless changed) and deleting a conversation.
  A visitor's email is never a contact, and never a text opt-in, unless they ask for news and press the confirm link.
- **Find a conversation**: the Chat screen can show open, unread, left-message or closed conversations, and search by name, email, words, website or page. A closed conversation returns to Open when something new arrives.
- **Keep a conversation**: a button on each conversation saves it as a plain text file, oldest message first, for records or to send on.
- **Quick replies**: save answers you send often (up to 20) under Websites and rules, and drop one into a reply with a menu, to edit before sending.
- **Opening hours**: choose the days, times and time zone when you take chats. Outside them visitors are asked to leave a message, even with Shoutfetti open. Hours may run past midnight.
- **Chat look per website**: a button color and an optional first line, set in Shoutfetti and sent to the widget (also by the Worker while the computer is off). A `data-color` in the page's own tag still wins.
- **Save a chat visitor as a contact**: one button keeps their name and email with your other contacts, tagged Chat. Their email and text status stay unknown, so it never lets anyone be emailed or texted without their own opt-in. Chats from an address that is already a contact link to it automatically.
- **Newsletter sign-up API**: `POST /api/public/newsletter` with a token that has only the new **Newsletter sign-ups only** permission.
  It records the consent text, time, source and tags, sends the usual confirmation, and never opts anyone in itself. Tested.

### Code-scanning fixes
- Key files are created in one step that fails if they already exist (no check-then-write gap), the docs checker and `service` read files without a separate existence check, web links and picture addresses are encoded, only a plain word reaches a page as its action, the tests match web addresses exactly, and a dead statement is gone. No behaviour change; all tests pass.

### Short links
- **Short links on the business's own address** ([guide](docs/guide/24-short-links.md)): `https://your-address/l/abc123` goes to a long
  link, and clicks are counted. A **Short links** page makes, lists and deletes them. A text can have its long links made short as the
  message is made, so the preview and the length counted are what is sent; the social composer has a "Make the links short" button.
  They also work **while the computer is off**: the Cloudflare Worker (version 4) keeps them, serves them and counts clicks, which come
  back and are taken off the Worker so none is counted twice. Only a signed-in editor can make one, only web addresses are accepted
  (no user name or password in them), and anyone may follow one. Tested, including through the Worker.

### TikTok, directly
- **TikTok can be posted to without SmartPost** ([guide](docs/guide/23-tiktok.md)), with a TikTok developer app of the owner's own. Two
  ways: **send to my TikTok drafts** (the person taps Post in TikTok) or **post directly** (who can watch is chosen every time, comments,
  Duet and Stitch are off unless ticked, and TikTok is asked what the account may do first). TikTok cannot hold a post, so it is sent at
  its time. Until TikTok audits the app a direct post can only be private; this is said in the app and the guide. The whole file is sent
  in the pieces TikTok asks for, a post is never started twice, and a broken upload says nothing was posted. Tested against a
  stand-in (10 tests); **not tried with a real TikTok app**.

### YouTube and Shorts, directly
- **YouTube can be posted to without SmartPost** ([guide](docs/guide/22-youtube.md)), with a Google Cloud app of the owner's own
  (OAuth 2.0 with PKCE, single-use state). The video is uploaded ahead as private with a publish time, so YouTube makes it public
  at the time even if this computer is off; a broken upload carries on from where it got to and never makes a second video.
  **Shorts**: tick "Make this a Short" for a square or tall video of 3 minutes or less (YouTube decides from shape and length;
  `#Shorts` is added). **Google keeps every video from an unaudited project private**, and a Google app left in Testing ends
  the sign-in after 7 days: both are said in the app and the guide, and a video still private half an hour late fails with the
  reason. Tested against a stand-in (10 tests); **not tried with a real Google project**.

### Stories, directly
- **Facebook and Instagram Stories** can be posted directly: one picture or video, no words, made at its time (Meta cannot hold
  a Story). Facebook's picture Story uses a picture put up unseen first; its video Story is sent only to the upload address Meta
  names, and only if it is on Meta's own upload host. Instagram's are containers of the kind STORIES. Never asked for twice.
  Tested against a stand-in (5 tests); **not tried with a real Meta app**.

### Post to X directly
- **X can be posted to without SmartPost** ([guide](docs/guide/21-x.md)), with an X developer app of the owner's own.
  Log in with X (OAuth 2.0 with PKCE and a single-use state), then pick the account like any other. **X has no free plan
  since February 2026 and bills each post to the developer account** (about 1.5 cents, 20 cents with a link, as reported
  by third parties), so the app says so when a post is planned. X cannot hold a post for later, so Shoutfetti posts at the
  time and never late. The sign-in is renewed before it ends, and the new refresh token is saved first. Each post is asked
  for once. Direct accounts (Facebook, Instagram, X) may share a post; SmartPost's may not join them. Tested against a
  stand-in (9 tests); **not tried with a real X app**.

### Post to Facebook and Instagram directly
- **Facebook Pages and Instagram can be posted to without SmartPost** ([guide](docs/guide/20-facebook-instagram.md)), with a
  free Meta app of the owner's own. Log in with Facebook (single-use state, no cookie needed on the way back), then pick the
  accounts like any other. A post uses SmartPost accounts or direct ones, not both. Facebook holds a post made 20 minutes or
  more ahead for its time; everything else Shoutfetti publishes at the time, and a time missed while it was off is never
  published late. Each account has its own row, and anything that cannot safely be repeated is recorded before it is asked,
  so a crash or a lost answer never posts twice. No Stories, no Instagram GIFs, Instagram needs JPEG. Tested against a
  stand-in (18 tests); **not tried with a real Meta app**, and Meta's Live-mode requirements are the likeliest thing to differ.

### Send through Telnyx
- **Telnyx is a second texting service** ([guide](docs/guide/19-telnyx.md)), chosen under **How do texts get sent?** next to
  Twilio and the iPhone. Replies and delivery reports arrive at one signed address (`/hooks/telnyx`, Ed25519, five-minute
  window), also through the Cloudflare Worker (Worker version 3). Telnyx cannot list old messages, so a STOP missed while
  the computer was off cannot be caught up the way Twilio's can: the guide says so. Sending from the Worker is still
  Twilio-only. Tested against a stand-in (10 tests plus one Worker test); **not tried with a real Telnyx account**.

### Send from your own iPhone
- **Texts can go out from the owner's own iPhone** ([guide](docs/guide/18-send-from-iphone.md), [reference](docs/PHONE.md)),
  so they come from her real number with no texting service or registration. A signed Shortcuts file asks Shoutfetti
  what is ready, sends each text, and reports how it went; a Message automation passes replies and STOPs back.
  Every rule is checked again as each text is handed over, a text the phone never reports on becomes "unknown" and is
  never repeated, and switching on needs the phone to have heard a real reply. The computer side is tested
  (13 tests); the shortcut has **not yet run on a real iPhone**.

### Docs
- The guide's search only puts relative addresses into its results and script tag (code-scanning hardening).

### Drafts that schedule themselves
- **Optional "schedule my drafts as room opens"** ([docs](docs/SOCIAL.md#drafts-that-schedule-themselves)). Off by
  default; needs your SmartPost number. About every half hour, when nothing is waiting, it schedules your earliest
  drafts that fit, with the same checks as doing it yourself, and leaves a failing draft alone with the reason.
  Switch it on under Social > Accounts or with `social auto on|off`.
- Uploads from a newer Node no longer fail with "The upload was interrupted": SmartPost's upload grant carries a
  `Content-Length`, and ours was added a second time.

### Repeating sends
- **A message that goes out again by itself** ([guide](docs/guide/17-repeating-sends.md)). Every month
  (a day from 1 to 28, or the last), every week, a number of days before a holiday every year (21
  United States holidays and the first days of the seasons, with Easter and Thanksgiving worked out),
  or before a date of your own. A birthday message can go to people whose birthday is *this* or
  *next* month, counted at the time it goes out. Under Repeating sends; upcoming ones also show on
  the calendar. As chosen, they **send without asking**, so the care is around it: each time is a
  fresh, ordinary send (consent, STOP, sending hours, daily limit and the Worker all as usual); a
  time missed by more than a day and a half is skipped, not sent late; there is an optional end date,
  pause, and skip-the-next-one; every time is recorded (sent to how many, or why skipped); a time can
  be lost to a crash but never sent twice; and a warning appears when repeating texts could go out
  more often than the sign-up page promises. Creating or changing one needs a signed-in passkey
  session, not an API token. Not built: reorder reminders, and holidays outside the United States
  (use a date of your own).

### Sending while the computer is off
- **The Worker can send your approved texts** ([docs](docs/CLOUDFLARE.md#sending-while-your-computer-is-off)).
  Optional, switched on under Inbox > Texting setup. You still write and approve on the computer; the
  computer then hands the Worker only that batch, and a once-a-minute timer sends it through your own
  Twilio account inside your sending hours, with the same pauses, daily limit and waves. A signed
  STOP goes on a stop list at once and every waiting message is checked against it; opting someone
  out on the computer takes them off the waiting batch. Pause, resume and cancel are passed along,
  and results come back to History ("From Cloudflare") the next time the computer is on. The Worker
  holds the Twilio sign-in and each waiting message **sealed**, and wipes a message when it is sent.
  A send with no clear answer is never repeated and cannot be retried from History. Existing
  Workers need `npm run setup` to update. Tested
  end to end against a stand-in for D1 and on Cloudflare's local runtime (`wrangler dev`), never on
  a real Cloudflare or Twilio account. On the free plan it sends roughly 10 to 15 texts a minute.
- **The Worker can send your approved email too.** Same idea and the same switch, under Email setup. It
  sends through the mail server you already entered, over `cloudflare:sockets` (ports 465 and 587; not
  25), with a small SMTP client and message builder of its own, and the same protections: only the
  approved batch is handed over, the mail sign-in and every waiting message are sealed, the
  unsubscribe link in a waiting email takes that person off at once, a message the server took but
  never confirmed is never sent again, and a busy server is retried slower each time. A flyer picture
  is kept once, by its fingerprint. Bounce and spam reports, unsubscribe-by-reply and a click on an
  older email's link still need the computer, and are applied when it is next on. Verified against the
  pretend mail server, including on Cloudflare's local runtime; never against a real mail server, so
  real TLS and STARTTLS handshakes are untried.
- The sending hours, Twilio answer rules and STOP words now live in `src/shared`, so the computer's
  sender and the Worker's use one copy.

### Calendar and flyer colors
- **Plan texts and emails on the calendar.** The Social calendar now shows scheduled and sent texts
  and emails beside posts. The **+** on a future day offers a social post, a text or an email; a text
  or email opens with "Schedule it" already set to that day. (Scheduling a send already existed in
  the send box; this adds seeing and planning it on the calendar.)
- **Easier flyer colors.** Twelve ready-made color looks recolor a whole flyer in one tap, and "My
  style" starts from them too. Each color is shown in words, with a short list (your style, colors on
  the flyer, twenty named colors) and "Any other color" last. Words that are hard to read on their
  background are flagged with a one-tap fix. Translated into all nine languages.

### Documentation
- **Marketing pages updated** for sending texts and email while the computer sleeps: the "what you need" list, the
  "does my computer have to stay on" and "where is my data" answers, the pricing note and a new
  feature card, in all nine languages. A "Repeating sends" card was added and the birthday card now says only reorder reminders are not built. The "hosted mode" card now says only its first step is built.
- **A step-by-step guide site** ([docs/guide](docs/guide/01-start-here.md)): sixteen short pages for a
  non-technical owner, from "what do I need" through install, Cloudflare, Twilio registration,
  consent, the first text, email, social posts, flyers, safety and rules, to troubleshooting, an FAQ,
  a glossary, moving to a Worker and the planned hosted mode (described as design only). The older
  reference pages stay, and now point to the guide. The guide's screens for Twilio, Cloudflare,
  email and SmartPost come from their documentation, not from real accounts.
- **`npm run docs`** builds the guide into a static website in `dist-docs/` with no packages:
  sidebar, previous and next, search that works offline, copy buttons, light and dark, phone
  layout. It **fails on any broken link, missing heading anchor, missing picture or picture with no
  description**, and checks the finished pages again. `npm run docs:serve` shows it at
  http://localhost:8788. `npm run check` now runs the docs build too.
- **A GitHub Actions workflow** (`docs.yml`) builds the site and keeps it as an artifact when docs
  change. It deploys nowhere: hosting is not decided.

### Setup
- **Hosted mode design** ([docs](docs/HOSTED.md)): an optional way to run the whole app on Cloudflare,
  with customer data encrypted so only the owner's passkey opens it. Design and build order only;
  nothing built yet. Includes how passkeys are added, replaced and rolled.
- **Public pages on Cloudflare Workers** ([docs](docs/CLOUDFLARE.md)): a small dependency-free Worker
  serves the sign-up form, terms and privacy pages, holds pictures for Twilio, and keeps a mailbox
  of sign-ups, Twilio webhooks and email unsubscribes while the computer is off. The computer only
  dials out, replays each item into the app (so Twilio signatures and consent are checked at home)
  and holds all sending until the mailbox has been read. `npm run setup` choice 2 creates the
  database and storage, deploys it and gives it its key. Tried only on Cloudflare's local runtime,
  never on a real account. The app now separates the address you open it at from the address
  customers use (`publicOrigin`).
- **`npm run edge`** moves an existing install onto a Worker without changing its data, sign-in
  address or passkeys ([how](docs/CLOUDFLARE.md#moving-an-install-you-already-have)).
- **Text-to-join QR code and printable signs:** the Texting page shows a code that opens a text
  with JOIN filled in beside the sign-up code, and one button makes two sign flyers meeting
  Twilio's marketing-material checklist ([QR codes](docs/TWILIO-FORM.md#qr-codes)). A reply of `Y` now
  counts as YES, as in Twilio's example, and the sign-up button reads "Yes, sign me up!".
- **One-line install:** `curl -fsSL .../install.sh | sh` gets Node.js (checksum-checked) if
  needed, downloads Shoutfetti, installs it and starts the setup.
- **`npm run twilio-answers`** prints every answer for Twilio's registration screens from your own
  settings ([guide](docs/TWILIO-FORM.md)). The texting guide wrongly said to register a "marketing"
  campaign; a business without a tax ID uses the Sole Proprietor path, which has no such use case.
- Setup's first question now has three choices; the tunnel is choice 3 (was 2).
- `npm run setup` (or `setup.command` on a Mac): choose this computer or your own web address,
  create a Cloudflare Tunnel, build, start, and open the first sign-in with its code filled in.
- A setup guide in the app for business, contacts, social, email (with provider presets) and
  texting, which can be skipped and resumed.
- Finding your Twilio numbers and connecting incoming texts, without replacing another address
  unseen.

### Flyers
- **More than fifty designs** (was ten) in four kinds, searchable: seasons and holidays, celebrations,
  things for your business, and plain looks.
- **Every design in every size:** tall, square and wide posts, stories, a profile picture, a frame
  with a see-through middle (PNG), covers for Facebook, X, LinkedIn, YouTube, Bluesky and Pinterest,
  and letter paper. A guide shows what phones cut off.
- Change a flyer's size, make a matching set in other sizes, duplicate, rename, search and filter.
- New: rings and ovals, outlines, turning any item, duplicating an item, three new decorations
  (stars, flowers, bubbles) and fifteen more fonts.
- Flyers made before sizes existed are unchanged.

### Address labels
- Themed return address and shipping labels for Avery 5160, 5161, 5162, 5163 and 5164 sheets (and
  those with other box numbers but the same layout), or any sheet you measure, as a PDF at actual
  size, with a partly used sheet, outlines for a test print, a message, and your return address on
  each shipping label. From contacts, a typed address or a CSV file. Addresses are never stored.

### Fixed
- About one preview in 64 had an ID that the command line rejected after `--plan`.

### Running it
- **`npm start` runs Shoutfetti in the background:** it starts at sign-in and restarts if it stops,
  with no window to keep open. `npm run status`, `npm run stop`, and `npm run serve` for a window.
  This replaces `install-mac`. On a Mac it now holds off sleep only while plugged in.

### Social posting
- Scheduling through SmartPost, off until connected and switched on: calendar, drafts, per-account
  words, Stories, preview, and each network's rules checked before scheduling.
- **Video**: MP4, M4V, MOV and WebM up to 500 MB, kept as files on this computer; length and size
  read from the file to apply the limits SmartPost does not check.
- Picture and video library, flyers as posts, status tracking, change time and cancel.
- A post with an unclear outcome is never sent again automatically.
- Posts made in SmartPost itself appear on the calendar and Home, with their pictures and video.
- **Edit post:** change the words, files, accounts, settings or time of a scheduled post, including
  one made in SmartPost, by replacing it. Posts from SmartPost can also be cancelled.
- Bulk scheduling from CSV on the command line; running a file again does not repeat posts.
- A pretend SmartPost for practice and tests.
- **Room in SmartPost:** enter your plan's limit and posts wait for room instead of all being sent
  at once, earliest first.
- Bulk drafts from CSV (`social drafts`), and scheduling every upcoming draft at once
  (`social schedule --drafts`). A draft edited after the preview is not scheduled.
- A **Made for kids?** answer for YouTube, sent only when answered.

### Redesign
- A Home page, with Social as a main section.
- A sidebar on computers, a rail on tablets and a bottom bar on phones; new headings, cards,
  initials for contacts and a two-column writing view on wide screens.

### Email (2026-11-30)
- SMTP sending for Amazon SES, SendGrid and others, off until switched on; waves, scheduling, daily
  limit, pause and cancel; uncertain sends held for a decision.
- One-click and link unsubscribe; email sign-up with a confirmation button.
- Bounce, spam and unsubscribe reports from Amazon SNS, SendGrid, or a read-only IMAP mailbox.
- Email composer with subject, exact preview in light or dark, test sends; pretend mail server.

### Languages
- Nine languages for the app, public pages, automatic messages and flyer designs; per-contact and
  per-device language; Japanese, Korean and Chinese flyer text.

### Texting
- Twilio sending with waves, scheduling, quiet hours, a daily limit, pause and cancel, and
  automatic pauses. Off until switched on.
- STOP, HELP, JOIN then YES; a hold for plain-language requests to stop.
- Inbox, forwarding to the owner's cell, an occasional automatic reply, and test texts.
- Public sign-up page with QR code, terms and privacy pages.
- Missed-message catch-up before sending; uncertain sends are held for a decision.
- A Twilio simulator for practice and tests.
- Mac background installer; Docker files (not yet built or tested).

### Flyers
- Studio with ten designs, ten bundled fonts and uploads, photos, decorations, a style kit, undo,
  per-contact preview, and downloads for social, print and picture messages.

### Foundations
- Passkey sign-in, contacts with consent history, CSV and vCard bulk actions, message editor with
  fallbacks, practice sends, command line, encrypted backups.

### Appearance and docs
- Light and dark mode: follow the device or choose. Contrast checked on every screen.
- User, install, texting, command line, care, security and contributor guides with screenshots.

### Fixed during development
- Some labels on the Email and Texting setup screens, and the detail column after an import, stayed
  in English.
- A failed mail or Twilio connection test answered with a gateway error, which a tunnel could have
  replaced with its own error page.
- Switching posting off during an upload that then failed, or replacing the SmartPost token, could
  leave a post waiting to go out.
- Some notes in History, and several joined or filled-in messages, stayed in English or came out in
  the wrong order in other languages.
- File inputs that should be hidden were visible.
- The texting sender could have closed or held email sends.
- Automatic texts used a curly apostrophe in one reply, which would have doubled its cost.
- Two import rows for one contact could undo each other.
- Restore on a new computer did not keep the saved backup key, and failed over a damaged database.
- The app could refuse to start after a power cut or inside Docker.
- Deleting a contact left behind messages filed only under their number.
- Settings and the flyer editor were hard to use on a phone-sized screen.
