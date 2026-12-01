# Installing

Two ways to keep Shoutfetti running. Either way you need a **public https address**, so Twilio
and your customers can reach it. A [Cloudflare Tunnel](#the-public-address) provides one without
opening your router.

> **How well this is tested.** The app runs and is tested on macOS. The Mac installer's output
> has been checked, but it has not been installed on a computer. The Docker files have **not been
> built or run**. The tunnel steps follow Cloudflare's documentation and have not been tried.

Just looking? Follow [Try it](../README.md#try-it-in-a-few-minutes) instead.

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

## On a Mac

### 1. Prepare the Mac

- **FileVault on.** The database is not encrypted by itself, and it holds your customers' data.
- **Never sleep** while plugged in (System Settings, under Energy or Battery). Keep it plugged in.
  A closed laptop lid normally means sleep.
- **After a power cut or update**, expect a FileVault Mac to wait at the sign-in screen.
  Shoutfetti starts when you sign in, not before. Try a restart and see.
- Consider turning off automatic restarts for updates, and installing updates when you are there.

### 2. Put the code in a plain folder

Install [Node.js](https://nodejs.org) 24 or newer. Copy the Shoutfetti folder to somewhere like
`~/shoutfetti`. **Not** Documents, Desktop, Downloads or iCloud Drive: macOS may block background
programs there, so the installer refuses.

```sh
cd ~/shoutfetti
npm install
npm run build
```

### 3. Preview, then install

```sh
npm run install-mac -- --origin https://desk.example.com
npm run install-mac -- --origin https://desk.example.com --install
```

The first command only shows the settings file. The second saves it to
`~/Library/LaunchAgents/com.shoutfetti.server.plist` and starts it. It restarts if it stops,
starts when you sign in, and uses `caffeinate` to hold off sleep while plugged in.

### 4. Sign in

The log is `~/Library/Logs/Shoutfetti/server.log`. Find the **First-time setup code** in it, open
your public address, and enter it. Keep the recovery codes.

### 5. Save the keys

Copy `~/.shoutfetti/backup.key` somewhere safe that is **not** this Mac (a password manager is
good). Without it, backups cannot be opened. See [backups](OPERATIONS.md#backups).

To remove the background service (your data stays):

```sh
npm run install-mac -- --uninstall
```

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
| `SHOUTFETTI_HOST` | `127.0.0.1` | Interface to listen on. The default is this computer only. |
| `SHOUTFETTI_DATA` | `~/.shoutfetti` | Database and keys. |
| `SHOUTFETTI_BACKUPS` | `backups` in the data folder | Where backups go: another drive or synced folder is better. |
| `SHOUTFETTI_TWILIO_API` | Twilio | Testing only. Accepts only a simulator on this computer. |
| `SHOUTFETTI_SMARTPOST_API` | SmartPost | Testing only. Accepts only a simulator on this computer. |

The Mac installer keeps `SHOUTFETTI_DATA`, `SHOUTFETTI_BACKUPS` and `SHOUTFETTI_PORT` if they are
set when you run it.

Next: [Going live](TEXTING.md).
