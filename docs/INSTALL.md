# Installing

The easy way is the [setup command](#the-setup-command). To do it by hand, or for Docker, see
further down.

Real texting and email need a **public https address**, so Twilio and your customers can reach
Shoutfetti. A Cloudflare Tunnel provides one without opening your router. Social posting works
without one.

> **How well this is tested.** The app is tested on macOS. The setup command's questions and
> commands are tested against a pretend computer, and its this-computer-only path is run for real.
> **It has never created a real Cloudflare tunnel or installed a real background service.** The
> tunnel steps follow Cloudflare's documentation. The Docker files have **not been built or run**.

## The setup command

You need [Node.js](https://nodejs.org) 24 or newer. For a web address, you also need a domain name
[set up on Cloudflare](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/)
(their free plan works).

**On a Mac that will run Shoutfetti all the time:** put the folder somewhere like `~/shoutfetti`,
**not** Documents, Desktop, Downloads or iCloud Drive, and [prepare the Mac](#1-prepare-the-mac).

```sh
npm install
npm run setup
```

Double-clicking `setup.command` on a Mac does the same.

It asks:

1. **This computer only, or your own web address?** Sign-ins belong to the address, so use the
   address you will keep.
2. For an address, it:
   - offers to install `cloudflared` with Homebrew, if it is missing;
   - opens your browser to sign in to Cloudflare, if this computer has not before;
   - creates a tunnel called `shoutfetti` and points your address at it. **It never replaces a DNS
     record that already exists**, so a live website is safe;
   - writes `~/.cloudflared/shoutfetti.yml`. Your other tunnel settings are not touched.
3. It saves your choice in `config.json` in the data folder, and builds the app.
4. On a Mac, it offers to start Shoutfetti and the tunnel by themselves when you sign in.
5. It checks the address, then opens your browser with the setup code filled in.

If you do not use the background service, keep the window open. With a web address, also run the
tunnel command it prints, in a second window. Start later with `npm start` plus that command.
On Linux, setup does not install a background service: use your system's service manager, or
Docker.

**Running it again** is safe. It reuses its own tunnel. To change the address, you will need a
[recovery code](OPERATIONS.md#locked-out) to sign in at the new one.

To stop starting by itself (your data and your Cloudflare tunnel stay):

```sh
npm run install-mac -- --uninstall
```

Then [save the backup key](#5-save-the-keys). The [setup guide in the app](USER-GUIDE.md#the-setup-guide)
does the rest.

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
