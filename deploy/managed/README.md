# Deploying the managed control plane

A separate stack from any self-hosted Shoutfetti: its own folder, data, key and tunnel. Never mount another install's data here.

1. Make a folder (for example `/volume1/Docker/ShoutfettiHosted`) and copy this repository's files into `app/` inside it. Then from `app/deploy/managed/`:
2. Create the key **outside the data folder, mode 0600, and never print it**:
   `mkdir -p secrets data && (umask 077 && head -c 32 /dev/urandom | base64 > secrets/master.key)`
   Back it up somewhere other than the data and salts. Lose it and every workspace is unreadable; leak it with the data and they are all open.
3. `cp .env.example .env` and fill it in yourself (the tunnel token, the public address, the mail sender, the operator's address).
4. `docker compose up -d --build`, then add the tunnel's public hostname in Cloudflare pointing at `http://controlplane:8800`.
5. Put Cloudflare Access (or similar) in front of `/cp/admin*` before opening sign-up.

Details and limits: [docs/MANAGED-CONTROLPLANE.md](../../docs/MANAGED-CONTROLPLANE.md#running-it). The master key and data folders are separate from the repository by design; nothing here contains a secret.
