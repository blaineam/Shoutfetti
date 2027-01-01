# Installing

> **Most people should [install the desktop app](DESKTOP.md)** instead: download it, open it, and it runs on your computer with no Terminal, Docker or Node. This page is the **advanced instance** path: Terminal, Docker, a NAS or a server.

> **New here?** The [step-by-step guide](guide/01-start-here.md) covers installing in plain words, one short step at a time: [this part](guide/02-install.md). This page is the full reference.

## One line

On a Mac or Linux computer, copy this into Terminal and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/blaineam/Shoutfetti/main/install.sh | sh
```

It gets Node.js if you do not have it (checked against Node's published checksums), downloads
Shoutfetti into `~/Shoutfetti`, installs its parts and starts the [setup command](#the-setup-command),
which asks a few questions and does the rest. It never uses `sudo`. Run the same line again to
update. To read it first, open
[install.sh](https://github.com/blaineam/Shoutfetti/blob/main/install.sh). The installer has been
run for real only from a local copy, with and without Node.js already installed.

To do it by hand, or for Docker, see further down.

Real texting and email need a **public https address**, so Twilio and your customers can reach
Shoutfetti. The easiest is [Cloudflare Workers](CLOUDFLARE.md), which hosts the public pages for
you, free, and keeps them up when your computer is off. Or a Cloudflare Tunnel on your own
domain. Social posting works without either.

> **How well this is tested.** The app is tested on macOS. The setup command's questions and
> commands are tested against a pretend computer, and its this-computer-only path is run for real.
> The background service's steps are tested the same way; the Linux one has never run on a real
> Linux computer. **Setup has never created a real Cloudflare tunnel or deployed a real Worker.**
> Those steps follow Cloudflare's documentation. The Docker files have **not been built or run**.

## The setup command

You need [Node.js](https://nodejs.org) 24 or newer (the one-line install gets it for you), and for
real use a free Cloudflare account. For the tunnel choice you also need a domain name
[set up on Cloudflare](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/).

**On a Mac that will run Shoutfetti all the time,** first [prepare the Mac](#1-prepare-the-mac).

```sh
npm install
npm run setup
```

Double-clicking `setup.command` on a Mac does the same.

It asks:

1. **This computer only, Cloudflare Workers, or your own web address?** Sign-ins belong to the
   address you open Shoutfetti at, so use the one you will keep.
2. For **Cloudflare Workers** (recommended), it signs you in to Cloudflare, makes a small database
   and storage, deploys the public pages and gives them a secret key. See
   [Public pages on Cloudflare Workers](CLOUDFLARE.md). Shoutfetti itself stays at
   `http://localhost:8787`.
3. For **your own address through a tunnel**, it:
   - offers to install `cloudflared` with Homebrew, if it is missing;
   - opens your browser to sign in to Cloudflare, if this computer has not before;
   - creates a tunnel called `shoutfetti` and points your address at it. **It never replaces a DNS
     record that already exists**, so a live website is safe;
   - writes `~/.cloudflared/shoutfetti.yml`. Your other tunnel settings are not touched.
4. It saves your choice in `config.json` in the data folder, and builds the app.
5. On a Mac, it offers to run Shoutfetti and the tunnel in the background, starting when you sign in.
6. It checks the address, then opens your browser with the setup code filled in.

If you do not use the background service, keep the window open. With a web address, also run the
tunnel command it prints, in a second window.

Then [save the backup key](#4-save-the-keys). The [setup guide in the app](USER-GUIDE.md#the-setup-guide)
does the rest.

## Running in the background

```sh
npm start
```

This builds the app and sets it to run **in the background**: it starts when you sign in, restarts
if it stops, and needs no Terminal window. Run it again after every update. It remembers the
address and port.

| Command | Does |
|---|---|
| `npm start` | Install or update the background service |
| `npm run status` | Say whether it is running, and where its log is |
| `npm run stop` | Stop it, and keep it from starting again. Your data stays |
| `npm run serve` | Run it in this window instead, until you press Control-C |

If it is already running in a window, press Control-C there first. To use another data folder or
port, set them the first time:

```sh
SHOUTFETTI_DATA="$HOME/.shoutfetti-two" SHOUTFETTI_PORT=8795 npm start
```

Later, give the same `SHOUTFETTI_DATA` to `start`, `status` and `stop`. Each data folder gets its
own service.

- **On a Mac**, it runs a copy of the app kept in `~/Library/Application Support/Shoutfetti`,
  because macOS may block background programs in Documents or iCloud. So your folder can be
  anywhere, and changes to it take effect only after `npm start`. It holds off sleep while plugged
  in. It starts when you **sign in**, not before.
- **On Linux**, it installs a systemd user service that runs from your folder. Run
  `loginctl enable-linger` to keep it running while you are signed out.
- **On Windows**, there is no background service: use `npm run serve`.

## The public address

Choose it **first**. Passkeys are tied to the address: if it changes, you must create new ones
(use a recovery code). You need a domain name set up on Cloudflare. Cloudflare's free
[Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) get a new
address each time and are meant for testing, so do not use one.

In the Cloudflare dashboard,
[create a tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/):

1. **Networking > Tunnels > Create a tunnel**.
2. Pick your system and run the install command the dashboard shows. It contains a secret token:
   treat it like a password.
3. Add a **published application** route: your address (for example `desk.example.com`) with the
   service URL `http://localhost:8787`. With Docker, use `http://shoutfetti:8787`.

Do not put a Cloudflare Access login in front of the whole address. Twilio and your customers
must reach the sign-up pages, pictures and webhooks. Shoutfetti requires a passkey for the rest.

## On a Mac, by hand

### 1. Prepare the Mac

- **FileVault on.** The database is not encrypted by itself, and it holds your customers' data.
- **Never sleep** while plugged in (System Settings, under Energy or Battery). Keep it plugged in.
  A closed laptop lid normally means sleep.
- **After a power cut or update**, expect a FileVault Mac to wait at the sign-in screen.
  Shoutfetti starts when you sign in, not before. Try a restart and see.
- Consider turning off automatic restarts for updates, and installing updates when you are there.

### 2. Start it

Install [Node.js](https://nodejs.org) 24 or newer. In the Shoutfetti folder:

```sh
npm install
SHOUTFETTI_ORIGIN=https://desk.example.com npm start
```

See [running in the background](#running-in-the-background).

### 3. Sign in

`npm start` shows a **First-time setup code**. Open your public address and enter it. Keep the
recovery codes.

### 4. Save the keys

Copy `~/.shoutfetti/backup.key` somewhere safe that is **not** this Mac (a password manager is
good). Without it, backups cannot be opened. See [backups](OPERATIONS.md#backups).

## On Linux with Docker

Not yet built or tested; expect to adjust.

```sh
cp .env.example .env
```

Edit `.env`: your address, the tunnel token and your time zone. Then:

```sh
docker compose up -d --build
docker compose logs shoutfetti
```

The log shows the setup code. No ports are published; only the tunnel reaches the app. Data lives
in the `data` volume, **including the backups and their key**: copy them off the machine.

```sh
docker compose cp shoutfetti:/data/backup.key ./backup.key
docker compose cp shoutfetti:/data/backups ./backups
```

Run server commands inside the container:

```sh
docker compose exec shoutfetti node bin/shoutfetti.js admin backup
```

`.env` holds the tunnel token. It is ignored by Git; keep it private.

## Settings

Set as environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `SHOUTFETTI_ORIGIN` | `http://localhost:<port>` | The address people type. Must be `https://` unless localhost. |
| `SHOUTFETTI_PORT` | `8787` | Port to listen on. |
| `SHOUTFETTI_EDGE_URL` | none | The address of your [Cloudflare Worker](CLOUDFLARE.md), when the public pages live there. Needs `edge.key` in the data folder. Setup saves it in `config.json`. |
| `SHOUTFETTI_REDIRECT_BASE` | the address above | An `https://` address (with a path, if you like) that networks send people back to after they sign in, when they will not take your own address. The desktop app's relay page uses it ([Desktop app](DESKTOP.md#networks-that-need-https)). |
| `SHOUTFETTI_PUBLIC_ORIGIN` | the address above | Managed edition only, set by the control plane for a workspace that has its own hostname: the `https://` address its public pages and links use. Self-hosted installs leave it alone ([control plane](MANAGED-CONTROLPLANE.md)). |
| `SHOUTFETTI_WORKSPACE_ID` | unset | Hosted edition only, set by the control plane for each workspace process (never by hand): the workspace's number, so the address a network fetches a picture from names the workspace. Unused when self-hosted. |
| `SHOUTFETTI_CP_LICENCE_URL` | none | Control plane: the shared licensing service's address (https; plain http only for localhost, a docker service name such as http://licensing:8787, or a private LAN address). Also where `POST /v1/webhooks/stripe` on the control plane's own address is forwarded (raw body, `Stripe-Signature` only; 503 while this is blank). Blank: nobody is ever paused for payment. Customers who paid and then lapsed (expired, refunded, revoked) are paused, never deleted; trials are never touched; an unreachable service changes nothing. See [the control plane](MANAGED-CONTROLPLANE.md#licensing). |
| `SHOUTFETTI_CP_LICENCE_KEY_FILE` | none | Control plane: a file (0600) holding the licensing service key. Only its own hash is stored by the licensing service. |
| `SHOUTFETTI_MANAGED_MASTER_KEY_FILE` | none | Control plane: a file holding the master key (32 random bytes, base64), kept outside the data folder, mode 0600. It protects only the control plane's own metadata database and opens no workspace. Preferred over `SHOUTFETTI_MANAGED_MASTER_KEY`. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_ORIGIN` | none (required) | Managed edition control plane: its public `https://` address. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_HOST` | `127.0.0.1` | Control plane: the address it listens on. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_PORT` | `8800` | Control plane: the port it listens on. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SIGNUP` | `closed` | Control plane: `open` lets anyone sign up; `approval` lets anyone ask and makes nothing until an operator approves (invite only); `closed` lets only existing accounts sign in. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_DEFAULT_PLAN` | none | Control plane: a plan key every new workspace is comped onto until billing exists. Blank: new workspaces wait for the operator. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_OPERATORS` | none | Control plane: comma-separated email addresses allowed into the operator view. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_OPERATOR_CODE` | none | Control plane: `1` prints a new operator setup code in the log at start, for an operator who lost their passkey. See [the control plane](MANAGED-CONTROLPLANE.md#the-operator-view). |
| `SHOUTFETTI_CP_SMTP_HOST` | none | Control plane: the operator's mail server for sign-in links. Without it no link can be sent. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SMTP_PORT` | `587` | Control plane: that mail server's port. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SMTP_SECURITY` | `starttls` | Control plane: `tls`, `starttls` or `none`. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SMTP_USER` | none | Control plane: the mail server's user name. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SMTP_PASSWORD` | none | Control plane: the mail server's password (give it as a secret, not on a command line). See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_MAIL_FROM` | none | Control plane: the address sign-in links come from (required with a mail server). See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_MAIL_STUB` | none | Control plane: `log` prints sign-in links for operator addresses only (nobody else's) until a mail server is set. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_IDLE_MINUTES` | `20` | Control plane: minutes without a request before a workspace's process is stopped. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_CP_SITE_DIR` | `public-site/` next to the app | Control plane: the folder holding the built public marketing site (the site build writes `site/dist/`; the image copies it to `public-site/`). Visitors get it at the service's own address; `/join` and `/signin` are the sign-up and sign-in pages and are never taken by it. Blank or missing: the sign-up page is the front page. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_SEND_PUBLIC_KEY_FILE` | none | Control plane: a file holding the PUBLIC half of the send key (`send.key.pub`). With it, hosted workspaces seal scheduled social posts for the send worker, so they go out while a workspace is locked. Empty or missing: posts go out only while a workspace is unlocked. `SHOUTFETTI_SEND_PUBLIC_KEY` gives the same value outright. See [the send queue](MANAGED.md#the-send-queue-scheduled-posts-while-locked). |
| `SHOUTFETTI_SEND_PUBLIC_KEY` | none | Control plane: the public half of the send key as base64, instead of a file. The control plane also hands it to each workspace process together with `SHOUTFETTI_SEND_QUEUE`, that workspace's own folder in the queue; neither is set by hand there. |
| `SHOUTFETTI_SEND_QUEUE` | none | Workspace process: its own folder in the send queue, set by the control plane. |
| `SHOUTFETTI_SEND_KEY_FILE` | none | Send worker: the file holding the PRIVATE half of the send key (`send.key`). Only the send worker has it. |
| `SHOUTFETTI_WORKER_KEY_FILE` | none | Control plane and send worker: a file with 32 random bytes in base64 (`worker.key`) by which the send worker proves itself when a post goes through one of the service's own developer apps. |
| `SHOUTFETTI_BROKER` | none | Send worker: where it reaches the control plane (in the compose file, `http://controlplane:8787`). For a workspace process the control plane sets it itself. |
| `SHOUTFETTI_CP_SHARED_DIR` | `/run/secrets` | Control plane: the folder of root-only files `shared_meta`, `shared_instagram`, `shared_threads`, `shared_youtube` and `shared_x`, each `{"clientId": "...", "clientSecret": "..."}`: the service's own developer apps, used by every hosted workspace. An empty or missing file means that network is not offered. Never an environment variable. See [credentials](MANAGED-CREDENTIALS.md#the-hosted-edition-uses-the-services-own-apps). |
| `SHOUTFETTI_CP_CAP_YOUTUBE_PER_DAY` | `90` | Control plane: the most YouTube uploads the whole service makes in a day through its own app (Google's separate upload bucket is 100 a day). |
| `SHOUTFETTI_CP_KEEP_OPEN` | the operators | Control plane: whose workspaces may be set to keep working while locked, as email addresses separated by commas, or `off`. See [the managed notes](MANAGED.md#keeps-working-while-locked). |
| `SHOUTFETTI_CP_CAP_X_PER_MONTH` | `3000` | Control plane: the most X allowance units the whole service uses in a month (a post is 1 unit, a post with a link 14; a unit is planned at 1.5 cents, so 3,000 is $45). |
| `SHOUTFETTI_CP_CAP_X_PER_DAY` | `270` | Control plane: the most X allowance units the whole service uses in a day (the daily budget: 270 units is about $4). Reaching it refuses further X posts and logs an alert. |
| `SHOUTFETTI_CP_MIN_MARGIN` | `0.3` | Control plane: the margin level every plan must clear in the worst case (0.3 = 30%). A plan under it cannot be assigned. See [hosted prices](MANAGED-PRICING.md). |
| `SHOUTFETTI_CP_OWN_KEYS` | `0` | Control plane: `1` makes the cheaper own-keys plan assignable (storage only; the customer brings their own developer apps; no shared-app allowance). Off by default and not on the pricing page. See [hosted prices](MANAGED-PRICING.md). |
| `SHOUTFETTI_CP_BILLING_OPEN` | `0` | Control plane: `1` lets customers start checkout and open the billing portal (both are the licensing service's hosted pages; this service holds no payment key). Needs the licensing address and key set. See [billing](MANAGED-BILLING.md). |
| `SHOUTFETTI_CP_SCRATCH` | the managed root | Control plane: where workspaces keep short-lived decrypted copies; use a memory-backed mount in a container. See [the control plane](MANAGED-CONTROLPLANE.md#running-it). |
| `SHOUTFETTI_DESKTOP_TOKEN` | not set | Set only by the desktop app, which starts the server with a secret that only its own window has. Do not set it yourself ([Desktop app](DESKTOP.md#how-it-is-kept-safe)). |
| `SHOUTFETTI_HOST` | `127.0.0.1` | Interface to listen on. The default is this computer only. |
| `SHOUTFETTI_DATA` | `~/.shoutfetti` | Database and keys. |
| `SHOUTFETTI_BACKUPS` | `backups` in the data folder | Where backups go: another drive or synced folder is better. |
| `SHOUTFETTI_ENCRYPTION` | ask on first start | Set to `off` to start a new install without encryption (tests, guided setup). See [Encryption](guide/30-encryption.md). |
| `SHOUTFETTI_PASSPHRASE_FILE`, `SHOUTFETTI_PASSPHRASE`, `SHOUTFETTI_KEYFILE` | none | Opt-in unlock at start. Supply from outside the data folder; weaker if the secret is on the same machine. |
| `SHOUTFETTI_NOTICE_URL`, `SHOUTFETTI_NOTICE_SMTP`, `SHOUTFETTI_NOTICE_TO`, `SHOUTFETTI_NOTICE_FROM` | none | Where to send a message when Shoutfetti restarts locked or something is overdue while locked. |
| `SHOUTFETTI_SCRATCH` | memory-backed folder | Where short-lived decrypted copies are made; use a `tmpfs`. |
| `SHOUTFETTI_MODE` | unset | Leave it out for your own install. `managed` is only for someone running Shoutfetti for other people: see [Managed edition](MANAGED.md). |
| `SHOUTFETTI_MANAGED_ROOT` | none | Managed edition only: the folder that holds every workspace. |
| `SHOUTFETTI_MANAGED_MASTER_KEY` | none | Managed edition only: 32 random bytes, base64, kept outside the data folder. |
| `SHOUTFETTI_TWILIO_API` | Twilio | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_TELNYX_API` | Telnyx | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_META_API` | Facebook and Instagram | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_X_API` | X | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_NETWORKS_API` | LinkedIn, Pinterest, Threads | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_BLUESKY_API` | Bluesky | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_GOOGLE_API` | YouTube | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_TIKTOK_API` | TikTok | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_SMARTPOST_API` | SmartPost | Testing only. Accepts only a simulator on this computer. |

`npm start` keeps `SHOUTFETTI_DATA`, `SHOUTFETTI_BACKUPS` and `SHOUTFETTI_HOST` for the
background service, and saves the address and port in `config.json` in the data folder.

Next: [Going live](TEXTING.md).
