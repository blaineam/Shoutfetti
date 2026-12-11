# Moving Shoutfetti from a NAS to a cloud server

This moves **your own single instance** (not the [managed edition](MANAGED.md)) from a computer or NAS at home to a small always-on cloud server, with one command: `npm run migrate`. The data is **copied exactly as it is, still encrypted**. The script never asks for, sees or stores your passphrase, and it never changes or deletes anything on the old machine, so the old one is your rollback.

> **Not yet run against a real provider.** Everything the script decides is tested offline (arguments, the plan, the files it writes, and a whole run against a fake shell and a fake Hetzner). The first real run is where the provider's own surprises will show up. Do the first run with `--dry-run`, then for real, and keep the old one stopped but intact until you are happy.

## Which host

Shoutfetti is **one Node process with a SQLite file and a folder of pictures and videos**. That decides what is sensible:

| | Hetzner Cloud (scripted) | Any Debian or Ubuntu VPS (scripted, `--provider ssh`) | Fly.io (not scripted) |
|---|---|---|---|
| What you rent | A small virtual server, 2 vCPU, 4 GB memory, 40 GB disk (`cx23`) | The same idea at DigitalOcean, Vultr, Linode, a home lab, anything you can `ssh` into | One Machine plus one volume |
| Monthly cost (approximate, check the live price) | About €4 to €6. The script reads the live price from Hetzner and asks before it spends anything. Daily backups add 20%. | About $6 to $12 for 1 to 2 GB | About $6 to $10 for 1 GB, plus about $0.15 per GB of volume. The tunnel needs a second small Machine or a process manager inside the image. |
| Same as the NAS setup | Yes: Docker Compose, the app plus `cloudflared`, a folder as the volume | Yes | No. No Docker Compose, a volume belongs to one Machine in one region, and the app and the tunnel become two things to run. |
| Keeping it online | Restarts itself (`restart: unless-stopped`); security updates automatic; one disk, so use backups | Same | The platform restarts a failed Machine; one volume is still a single point of failure |
| Honest weak spot | One server: if its host fails you restore from a snapshot or backup, minutes to an hour | Same | Single volume per Machine, so no real scale-out either, for more moving parts |

**What scales and what does not.** Shoutfetti writes to one SQLite file, and its scheduler, sending and posting run in one process. So it scales **up** (a bigger server, a few clicks, a reboot) and not **out** (two copies on one database would double-send texts). Memory matters more than cores: decrypted temporary files for ffmpeg are kept in a memory-backed folder of up to 1 GB, so choose 2 GB at the very least, 4 GB if you upload video. The [managed edition](MANAGED.md) scales differently, by one process and one file per customer, and that is a separate project from this one.

**Recommendation: Hetzner.** It is the cheapest way to get the same Docker Compose setup you already run, with real storage (40 GB), a full API the script can drive, and automatic security updates. Choose a region near your customers, turn on Hetzner's backups (`--hetzner-backups`) and also keep your normal Shoutfetti backups ([Operations](OPERATIONS.md#backups)). Pick Fly.io only if you would rather not manage a server at all and accept two components and a bit more per month. Use `--provider ssh` for any other VPS.

## Before you start

1. **A Hetzner account and an API token** with read and write rights (Cloud console, your project, Security, API tokens). Put it in `HCLOUD_TOKEN` in your shell, or let the script ask (typing is hidden). It is never written to a file and never sent on a command line.
2. **A Cloudflare tunnel token.** In the Cloudflare dashboard, Networking, Tunnels, create a tunnel for the new server and copy **only the long token**. Put it in `TUNNEL_TOKEN` or let the script ask. You type it; it never goes in chat or in this repository.
3. **Docker, ssh and rsync on the computer you run this from**, and an ssh key (`~/.ssh/id_ed25519`, or pass `--ssh-key`).
4. **Decide the address.** If it is the same address as now, passkeys keep working. If it changes, passkeys cannot carry over (they belong to the address), and the last step uses a recovery code. Pass `--old-origin` so the script can say which applies.
5. **Know the old container's name** on the NAS: `ssh nas docker ps` (Compose names it like `shoutfetti-shoutfetti-1`). On a Synology the docker command usually needs `--from-docker "sudo docker"`.

## Run it

Look first. Nothing is created, copied or changed, and no network is used:

```sh
npm run migrate -- --provider hetzner --origin https://desk.example.com --old-origin https://shoutfetti.example.com --from-container you@nas.local:shoutfetti-shoutfetti-1 --dry-run
```

It prints each step, the exact `compose.yaml` and `.env` (the token shown as a placeholder), the route to add in Cloudflare, and what you still do afterwards. Then run the same line without `--dry-run`.

What it does, in order:

1. Checks this computer, and reads your two tokens.
2. **Copies the data out of the old container** with `docker cp` (a read), into a private folder on this computer (`~/.shoutfetti-migrate/staging`). It asks you to confirm the old one is stopped, so the copy is consistent and **two copies never send**. Stop it with `docker stop` (reversible), not by deleting. Refuses if the copy looks like a running one (a non-empty `shoutfetti.db-wal`), is missing `keystore.json` or `shoutfetti.db`, or is not an encrypted install.
3. Fingerprints every file (sha256).
4. **Makes the server** at Hetzner (the only step that spends money; it shows the live price and asks first). First boot installs Docker, closes every port except ssh, and turns on security updates.
5. Builds the current image for the server's processor and sends it with `docker save | ssh docker load`. No registry, nothing public.
6. Sends the data folder with `rsync`, byte for byte, and **checks every file on the server against the fingerprints**. If anything differs it stops before starting the app. If the server already holds data it leaves it alone unless you pass `--replace-remote-data`, so running it again cannot erase newer data.
7. Writes `compose.yaml` and `.env` (mode 600) on the server, and starts the app and `cloudflared`. No port is published: only the tunnel reaches the app.
8. Checks, from inside the server: `/healthz` answers, the app is **locked** (it waits for your passphrase, which this script never has), the lock page is served, and the tunnel reports a connection. Then it tries `https://your-address/healthz` and tells you plainly if the route does not exist yet.

If it stops, it says why, nothing at the old one has changed, and it is safe to run again (it reuses the server it made, remembered in `~/.shoutfetti-migrate/`, which holds no secrets).

## What you do after

The script prints this with your real addresses. In short:

1. **Add the route in Cloudflare:** your hostname to `http://shoutfetti:8787`, type HTTP, on the tunnel whose token you used. No Cloudflare Access login in front.
2. **Stop the old one** if you have not (never both): `docker stop`, not delete.
3. **Open your address and enter the passphrase.** That is the only time it is typed, and it goes from your browser to your server.
4. **If the address changed**, make a recovery code on the server and use it on the sign-in page ("Lost your passkey?") to create a new passkey. The script prints the exact command:

   ```sh
   ssh root@SERVER 'cd /opt/shoutfetti && docker compose exec shoutfetti node bin/shoutfetti.js admin recovery-code'
   ```

5. **Check Texting, Email and Social** show connected, and that scheduled items are still there. Update Twilio, the Cloudflare Worker and your iPhone shortcut if the address changed ([Move to another Shoutfetti](guide/28-move-to-another-instance.md#what-to-do-after)). Anything that came due while it was stopped is yours to resend or reschedule.

The in-app [Move to another Shoutfetti](guide/28-move-to-another-instance.md) file is a different tool: it re-packs your data under a new passphrase and cannot carry passkeys, scheduled posts or the encrypted vault itself. This script is the better fit for an encrypted install because it moves the sealed files unchanged. Use the in-app move instead if you are not encrypted yet, or want to move to a machine where you cannot copy a folder.

## Updating later

Rebuild and send a new image to the same server, without touching data:

```sh
npm run migrate -- --provider ssh --host SERVER --origin https://desk.example.com --only-image
```

It needs `TUNNEL_TOKEN` only so the checks can run; nothing is rewritten. The app restarts locked: unlock it again (or see [automatic unlocking](guide/30-encryption.md)).

## Rollback

Nothing at the old one was changed or deleted, so rolling back is turning it on again:

1. Stop the cloud copy so two never send: `ssh root@SERVER 'cd /opt/shoutfetti && docker compose stop'`.
2. Start the old container (`docker start shoutfetti-shoutfetti-1` on the NAS) and unlock it with the same passphrase.
3. In the Cloudflare dashboard point the route back to the old tunnel (or turn the old tunnel back on).

**Work done on the cloud copy since the move is not on the old one.** If you used the cloud copy for a while and then go back, first copy its data folder home, as-is, while it is stopped:

```sh
rsync -a root@SERVER:/opt/shoutfetti/data/ ./data-from-cloud/
```

and put that folder where the old container keeps `/data` (with the old container stopped), keeping a copy of the folder you are replacing. Delete the cloud server only when you are sure: it is billed by the hour and is easy to delete in the provider's console, and impossible to bring back.

## What is not tested, and what to watch

Untested against a real provider (it needs your accounts and spends money): creating a real Hetzner server and reading its price, cloud-init finishing on first boot, `docker buildx` building the other processor (an Apple silicon Mac building for an Intel server uses emulation and is slow, the first time several minutes), the real `docker cp` from a Synology, and `cloudflared` registering against your tunnel. Server type names change over time (`cx23` today): if Hetzner no longer sells it the script says so and lists what it does. The script never opens a port, but it does trust the host key on first connection (`accept-new`), so run it from a network you trust.
