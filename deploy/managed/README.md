# Deploying the managed control plane

A separate stack from any self-hosted Shoutfetti: its own folder, data, key and tunnel. Never mount another install's data here.

1. Make a folder (for example `/volume1/Docker/ShoutfettiHosted`) and copy this repository's files into `app/` inside it. Then from `app/deploy/managed/`:
2. Make the keys **on this machine, mode 0600, never printed**: `sh make-keys.sh`. The master key protects only the control plane's metadata database (it opens no workspace); back it up somewhere other than the data. The send key (`secrets/send.key`) is the send worker's private key for queued scheduled posts.
3. `cp .env.example .env` and fill it in yourself: the address, the mail sender, the operator's address (see the file's comments). The tunnel token is only needed for the public door. Put the licensing service key (if you use it) in `secrets/licence.key` yourself.
4. **LAN-only rehearsal (no tunnel, no public hostname):** set `SHOUTFETTI_CP_ORIGIN=http://<NAS address>:8800` and `SHOUTFETTI_LAN_BIND=<NAS address>`, then `docker compose up -d --build`. Plain http is accepted only for private addresses, and the sign-in link crosses your home network unencrypted, so use it for rehearsal only.
5. **Public:** `docker compose --profile tunnel up -d --build`, with the tunnel's public hostname in Cloudflare pointing at `http://controlplane:8800` and `SHOUTFETTI_CP_ORIGIN` set to that https address. Put Cloudflare Access (or similar) in front of `/cp/admin*` before opening sign-up.

Details and limits: [docs/MANAGED-CONTROLPLANE.md](../../docs/MANAGED-CONTROLPLANE.md#running-it). Nothing here contains a secret.
