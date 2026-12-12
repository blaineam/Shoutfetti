# Cutover runbook: moving the owner's instance into the hosted service

Goal: `https://shoutfetti.wemiller.com` is served by the hosted stack (`/volume1/Docker/ShoutfettiHosted`), the owner is the first workspace and an operator.
The old stack (`/volume1/Docker/Shoutfetti`) is **stopped, never deleted**, and is the rollback. Nothing below touches the old stack until the step marked **SWAP**.

What changes for the owner: nothing about who can read the data. The owner keeps a passphrase and the workspace is **locked until they unlock it** ([the model](MANAGED.md#keys), [dogfooding](MANAGED.md#dogfooding-the-owners-own-instance)). Sign-in to the service is the emailed link (the old passkeys are not carried), and after each idle stop the owner types the passphrase again. Email, social and texting arrive switched off. Scheduled posts go out only while the workspace is unlocked until [the send queue is bound to the publishers](MANAGED.md#the-send-queue-scheduled-posts-while-locked): **do the swap only when that is acceptable, or after it ships.**

## 0. Before anything
- Hosted stack deployed with `deploy/managed/.env` filled in by the owner (tunnel token typed by them, never pasted in chat), the operator email set, and mail working (the SMTP settings in `deploy/managed/.env.example`, or the log stub).
- Owner types every passphrase. Nobody else needs to see one.

## Mail sender (iCloud+ custom domain)
iCloud+ lets you send only **from your own address**, not `noreply@`. So `SHOUTFETTI_CP_MAIL_FROM` is your own address (for example `you@yourdomain.com`), and sign-in links come from it. Settings in `deploy/managed/.env`:
`SHOUTFETTI_CP_SMTP_HOST=smtp.mail.me.com`, `SHOUTFETTI_CP_SMTP_PORT=587`, `SHOUTFETTI_CP_SMTP_SECURITY=starttls`, `SHOUTFETTI_CP_SMTP_USER` = your Apple ID email, `SHOUTFETTI_CP_SMTP_PASSWORD` = an **app-specific password** (account.apple.com › Sign-In and Security › App-Specific Passwords › generate one called "Shoutfetti"; your normal Apple password does not work). Type both into the file yourself. Customers' replies would go to that real mailbox, and iCloud has daily sending limits, so this suits the owner and a handful of trial customers, not open sign-up at scale: move to a transactional sender (with SPF/DKIM for `noreply@`) before opening sign-up widely.

## 1. Rehearsal (live instance keeps running)
1. Start the hosted stack for a rehearsal, side by side, overriding the public settings for this run (nothing is written to `.env`): `SHOUTFETTI_CP_ORIGIN=http://localhost:8800 SHOUTFETTI_LAN_BIND=127.0.0.1 SHOUTFETTI_CP_DEFAULT_PLAN=starter docker compose up -d --build controlplane`. It listens on the server's own loopback only; from your computer run `ssh -N -L 8800:127.0.0.1:8800 <server>` and open `http://localhost:8800` (a plain-http address that is not localhost is refused, because workspaces need a secure origin). With a mail server set, the sign-in link is emailed; add `SHOUTFETTI_CP_SMTP_HOST= SHOUTFETTI_CP_MAIL_STUB=log` to print it for an operator address in `docker compose logs controlplane` instead. Do not reuse the live tunnel. The trial plan's 512 MB ceiling is smaller than a real move file, so the rehearsal workspace uses `starter` (2 GB); for the real workspace the operator comps `starter` or larger first.
2. Make a **copy** of a backup. In the live app: Move to another instance, **untick "Switch everything off here when I download"**, set a passphrase, download. Never point the hosted stack at the live data folder.
3. Sign in to the hosted rehearsal as the owner, choose a passphrase for the new workspace (typed by them), then Restore from a move file, upload, type the passphrase, apply. Or from a terminal: `SHOUTFETTI_CP_URL=... SHOUTFETTI_CP_LINK='<sign-in link>' npm run cutover:import -- --file backup.sfmove` (hidden passphrase prompt).
4. Check: contacts, settings, schedules, social drafts and tokens, pictures. Everything is switched off, texting included (live texting is the customer's own switch).
5. Dry practice of the whole file path without real data: `SHOUTFETTI_MOVE_PASSPHRASE=... npm run sample:move -- sample.sfmove`.
6. Delete the rehearsal workspace afterwards (operator view: delete, which crypto-shreds it).

## 2. Pre-flight (right before the swap)
`SHOUTFETTI_URL=https://shoutfetti.wemiller.com SHOUTFETTI_TOKEN=<read-scope token> npm run cutover:preflight`
Exit 0 means nothing is due in the next hour (posts, runs, schedules). Exit 1 lists what is due: wait or move it. Exit 2 is a usage error.

## 3. SWAP (only after the owner says go in chat)
1. In the live app: Move to another instance with **"Switch everything off here" ticked**, download. This cancels waiting texts and scheduled posts: re-schedule them after.
2. Stop the old container (`docker stop`), do not remove it or its data.
3. Import the file into the hosted workspace (step 1.3): the owner chooses the workspace passphrase first. Verify as in 1.4.
4. Point the existing tunnel/service to the hosted stack (or move its token to the hosted compose). Check `https://shoutfetti.wemiller.com/healthz` and sign in with the emailed link.
5. Switch email and social back on in the workspace. Texting needs no operator step: pair the phone or add the carrier account, then confirm it.
6. Re-schedule anything cancelled in step 1.

## 3b. The one-step swap script
`deploy/managed/swap.sh` runs the gates (keys exist, the hosted stack answers, `.env` filled in, https), asks you to type SWAP, stops the old containers (not removed), copies the stopped data folder, starts the hosted tunnel, and checks the public address; if it does not answer it tells you to run `rollback.sh`. It does not import your data: do that first (step 1.3 style) in the hosted workspace on its LAN port, and keep the old tunnel's hostname and token the same.

## 4. Rollback
Point the tunnel/service back to the old stack and `docker start` the old container. Its data was never changed. Anything created in the hosted workspace since is not in it.

## Not covered / untested
Not yet run on the NAS. The Cloudflare Worker from the old install is not carried. Passkeys for the control plane are not built.


## Restoring a big move file

**In the browser (the normal way).** Settings, then Restore from a move file. The file is sent in pieces of 8 MB, so no proxy in front (Cloudflare takes at most 100 MB per request) can refuse it. Each piece goes to an exact position and is retried after a pause if the connection drops; the page carries on from where the server says it has got to, even after a reload (choose the same file again). You can pause, resume or cancel, and see percent, MB and speed. The page works out the whole file's SHA-256 first, and the service checks it before the file can be opened. The plan's storage allowance is charged when the upload starts, so a file that would not fit is refused before a byte is sent. Opening the file and putting it in (which can each take minutes for a big file) run in the background: the page shows what stage it is at and a progress bar, asks the service again every second or two, carries on through a dropped connection, and picks the work up again after a reload. The service is never stopped for being slow while that goes on. A file that arrived whole stays on the data volume until it has been put in, so if the workspace is restarted meanwhile (it then needs its passphrase again) opening it again needs only the file's passphrase, not another upload. Pieces are written to the workspace's folder on the data volume (never to the small in-memory scratch area), pieces cut short are trimmed, and an upload nobody touches for three hours is deleted.

**On the server (the fallback; no proxy, no size limit).** Put the file in the `import` folder next to `app/` (the compose file mounts it read-only at `/import`; `SHOUTFETTI_IMPORT_DIR` changes the folder). Ask for a sign-in link at `/signin` as usual, then run, on the NAS:

```
docker exec -it managed-controlplane-1 node --disable-warning=ExperimentalWarning scripts/cutover-import.ts --file /import/<the move file>
```

It asks, at hidden prompts, for the emailed sign-in link, the workspace passphrase (it unlocks the workspace, or sets it up if it is new) and the move file's passphrase. Nothing secret is an argument, an environment variable or printed. It then uploads, opens, applies, and prints the counts it restored (everything stays switched off).
