# Deploying the managed control plane

A separate stack from any self-hosted Shoutfetti: its own folder, data, key and tunnel. Never mount another install's data here.

1. Make a folder (for example `/volume1/Docker/ShoutfettiHosted`) and copy this repository's files into `app/` inside it. Then from `app/deploy/managed/`:
2. Make the keys **on this machine, mode 0600, never printed**: `sh make-keys.sh`. The master key protects only the control plane's metadata database (it opens no workspace); back it up somewhere other than the data. The send key (`secrets/send.key`) is the send worker's private key for queued scheduled posts.
3. `cp .env.example .env` and fill it in yourself: the address, the mail sender, the operator's address (see the file's comments). The tunnel token is only needed for the public door. Put the licensing service key (if you use it) in `secrets/licence.key` yourself.
4. **Rehearsal (no tunnel, no public hostname):** set `SHOUTFETTI_CP_ORIGIN=http://localhost:8800` (the default `SHOUTFETTI_LAN_BIND=127.0.0.1` keeps it on the server), `docker compose up -d --build`, then from your computer `ssh -N -L 8800:127.0.0.1:8800 <server>` and open `http://localhost:8800`. Any other plain-http address is refused.
5. **Public:** `docker compose --profile tunnel up -d --build`, with the tunnel's public hostname in Cloudflare pointing at `http://shoutfetti:8787` (the control plane answers to that name and port inside the compose network, so a tunnel that already routes there needs no change; the host-side port stays `SHOUTFETTI_LAN_PORT`, default 8800) and `SHOUTFETTI_CP_ORIGIN` set to that https address. Put Cloudflare Access (or similar) in front of `/cp/admin*` before opening sign-up.

Details and limits: [docs/MANAGED-CONTROLPLANE.md](../../docs/MANAGED-CONTROLPLANE.md#running-it). Nothing here contains a secret.

## Connecting billing (Stripe TEST mode, owner-run)

`sh connect-licensing.sh --dry-run` runs the checks (licensing reachable from the control plane's network, its log says `"stripe":"test-mode"`, Own keys off) and shows what it would change; without `--dry-run` it makes the control plane's service token inside a container, writes it to `secrets/licence.key` (not shown), registers its hash in licensing's `.env` `SERVICE_KEYS`, and sets `SHOUTFETTI_CP_LICENCE_URL=http://licensing:8787` and `SHOUTFETTI_CP_BILLING_OPEN=1` in `.env` (backups kept). It restarts nothing: it prints the licensing recreate and the one control-plane restart for you to run, then a verification checklist. It refuses a licensing service that is not in test mode. On a Synology, files show as 777 whatever `chmod` says; the script says so and no ACL tool is installed to fix it. Rollback: `sh billing-off.sh` (billing off) or `sh billing-off.sh --unlink` (also blank the licence URL), then the restart it prints. This is separate from the cutover `rollback.sh`, which puts the old stack back.

