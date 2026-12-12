#!/bin/sh
# Owner-run, on the NAS, from deploy/managed/. Connects the control plane to the licensing service in Stripe TEST mode and opens billing.
#   sh connect-licensing.sh --dry-run    read-only: runs the checks, shows what it WOULD change, changes nothing
#   sh connect-licensing.sh              does it, then prints the one restart command and the checklist
# It never prints a secret. The service token is made inside a container, caught in a shell variable and written straight to
# secrets/licence.key; it is never an argument of any command, never in the environment, never in a log.
# It does NOT restart anything: the licensing restart and the control-plane restart are yours to run.
set -eu
cd "$(dirname "$0")"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
DOCKER="${DOCKER:-docker}"; command -v "$DOCKER" >/dev/null 2>&1 || DOCKER=/usr/bin/docker
LICDIR="${LICENSING_DIR:-/volume1/Docker/Licensing/deploy/nas}"
LICENV="$LICDIR/.env"
CP="${CP_CONTAINER:-managed-controlplane-1}"
LIC="${LICENSING_CONTAINER:-licensing}"
URL="${LICENCE_URL:-http://licensing:8787}"
NAME=shoutfetti-cp
TS=$(date +%Y%m%d-%H%M%S)
say() { printf '%s\n' "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
# skip "what": in a dry run, says what would happen and returns 0 (so the caller skips the real work); otherwise returns 1.
skip() { [ "$DRY" = 1 ] || return 1; say "   [dry-run] would: $*"; return 0; }

[ -f compose.yaml ] && [ -f .env ] && [ -d secrets ] || die "run this from deploy/managed/ of the hosted stack (needs compose.yaml, .env, secrets/)"
[ -f "$LICENV" ] || die "no licensing .env at $LICENV (set LICENSING_DIR)"
[ "$DRY" = 1 ] && say "DRY RUN: checks only, nothing is written."

# 1. Licensing: reachable from the control plane's network, and in Stripe TEST mode.
say "1. Checking licensing ($URL)"
"$DOCKER" ps --format '{{.Names}}' | grep -qx "$CP" || die "the control plane container $CP is not running"
"$DOCKER" ps --format '{{.Names}}' | grep -qx "$LIC" || die "the licensing container $LIC is not running"
HZ=$("$DOCKER" exec "$CP" node -e "fetch('$URL/healthz',{signal:AbortSignal.timeout(5000)}).then(r=>r.text()).then(t=>console.log(t)).catch(e=>{console.log('ERR '+e.message);process.exit(1)})" 2>&1) || die "licensing did not answer healthz from the control plane's network: $HZ"
case "$HZ" in *'"ok":true'*) say "   healthz from the control plane: ok";; *) die "unexpected healthz answer: $HZ";; esac
LISTEN=$("$DOCKER" logs "$LIC" 2>&1 | grep '"msg":"licensing listening"' | tail -n 1 || true)
[ -n "$LISTEN" ] || die "no 'licensing listening' line in the licensing log; cannot tell its Stripe mode"
case "$LISTEN" in *'"stripe":"test-mode"'*) say "   Stripe mode: test-mode";; *) die "licensing does not report \"stripe\":\"test-mode\" (it says: $(printf '%s' "$LISTEN" | sed -n 's/.*"stripe":"\([^"]*\)".*/\1/p')). This script is for TEST mode only.";; esac
grep -q '^STRIPE_ALLOW_LIVE=.\+' "$LICENV" && die "STRIPE_ALLOW_LIVE is set in licensing's .env; this script is for TEST mode only"
grep -q '^SHOUTFETTI_CP_OWN_KEYS=.\+' .env && die "SHOUTFETTI_CP_OWN_KEYS is set in .env; Own keys must stay off"

# 2. The control plane's service token for licensing.
say "2. Service token ($NAME)"
HASH_OF() { printf '%s' "$1" | sha256sum | awk '{print $1}'; }
CUR=$(sed -n "s/^SERVICE_KEYS=//p" "$LICENV" | tr ',' '\n' | sed -n "s/^$NAME://p" | head -n 1)
HAVE=""; [ -s secrets/licence.key ] && HAVE=$(tr -d '\n\r ' < secrets/licence.key)
NEWTOKEN=0
if [ -n "$HAVE" ] && [ -n "$CUR" ] && [ "$(HASH_OF "$HAVE")" = "$CUR" ]; then
  say "   secrets/licence.key already matches licensing's $NAME entry: keeping it (nothing to restart in licensing)."
else
  NEWTOKEN=1
  [ -n "$CUR" ] && say "   licensing already has a $NAME entry that secrets/licence.key does not match: it will be REPLACED (the old token stops working)."
  if skip "back up $LICENV, drop any old $NAME entry, make a new token in a container, write it to secrets/licence.key (0600), register its hash in SERVICE_KEYS"; then :; else
    umask 077
    cp "$LICENV" "$LICENV.bak-$TS"; chmod 600 "$LICENV.bak-$TS" 2>/dev/null || true
    awk -v n="$NAME" 'BEGIN{FS=OFS="="} /^SERVICE_KEYS=/ {v=substr($0,index($0,"=")+1); m=split(v,a,","); o=""; for(i=1;i<=m;i++){ if(a[i]!="" && index(a[i],n":")!=1) o=o (o==""?"":",") a[i] } print "SERVICE_KEYS=" o; next} {print}' "$LICENV.bak-$TS" > "$LICENV.new" && cat "$LICENV.new" > "$LICENV" && rm -f "$LICENV.new"
    TOKEN=$("$DOCKER" run --rm --user 1000:1000 -v "$LICENV:/work/.env" -e LICENSING_ENV_FILE=/work/.env licensing:local node /app/scripts/keygen.ts token service "$NAME") || { cat "$LICENV.bak-$TS" > "$LICENV"; die "keygen failed; licensing's .env was put back"; }
    case "$TOKEN" in *[!A-Za-z0-9_-]*|'') cat "$LICENV.bak-$TS" > "$LICENV"; TOKEN=""; die "keygen gave an unexpected answer; licensing's .env was put back";; esac
    [ "${#TOKEN}" -ge 40 ] || { cat "$LICENV.bak-$TS" > "$LICENV"; TOKEN=""; die "the token is too short; licensing's .env was put back"; }
    [ -e secrets/licence.key ] && cp secrets/licence.key "secrets/licence.key.bak-$TS" 2>/dev/null || true
    if printf '%s\n' "$TOKEN" > secrets/licence.key.new && mv secrets/licence.key.new secrets/licence.key; then :; else cat "$LICENV.bak-$TS" > "$LICENV"; TOKEN=""; die "could not write secrets/licence.key; licensing's .env was put back"; fi
    TOKEN=""
    chmod 600 secrets/licence.key "$LICENV" 2>/dev/null || true
    say "   token written to secrets/licence.key (not shown); its hash is registered in $LICENV (backup: $LICENV.bak-$TS)"
    MODE=$(stat -c %a secrets/licence.key 2>/dev/null || echo '?')
    if [ "$MODE" != 600 ]; then
      say "   NOTE: this Synology reports secrets/licence.key as mode $MODE whatever chmod says (it did for every file here). The file is reachable only by NAS admin users and the container, but it is not a true 0600."
      say "   Safer where you can: keep deploy/managed/ out of every shared folder and out of File Station sharing, and keep NAS admin accounts few. synoacltool is not installed, so no ACL command was run."
    fi
  fi
fi

# 3. The control plane's .env: licence URL and billing open. Own keys stays off (checked above; this script never sets it).
say "3. Control plane .env"
setkv() { awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="; d=0} $1==k {print k "=" v; d=1; next} {print} END{ if(!d) print k "=" v }' .env > .env.new && cat .env.new > .env && rm -f .env.new; }
if skip "back up .env to .env.bak-connect-$TS, set SHOUTFETTI_CP_LICENCE_URL=$URL and SHOUTFETTI_CP_BILLING_OPEN=1"; then :; else
  umask 077; cp .env ".env.bak-connect-$TS"; chmod 600 ".env.bak-connect-$TS" 2>/dev/null || true
  setkv SHOUTFETTI_CP_LICENCE_URL "$URL"; setkv SHOUTFETTI_CP_BILLING_OPEN 1
  say "   set (backup: .env.bak-connect-$TS)"
fi

say ""
if [ "$DRY" = 1 ]; then say "Dry run finished: nothing was changed. Run it again without --dry-run to do it."; exit 0; fi
STACK=$(pwd)
say "DONE. Nothing was restarted. You run these, in this order (each recreates the container so it reads the changed file):"
if [ "$NEWTOKEN" = 1 ]; then
  say ""; say "  1) Licensing (it reads SERVICE_KEYS only at start):"
  say "     cd $LICDIR && $DOCKER compose up -d --force-recreate licensing"
  say "     then: $DOCKER logs licensing 2>&1 | tail -n 3   (expect \"stripe\":\"test-mode\")"
fi
say ""; say "  2) The control plane (one restart; it relocks every workspace until its customer unlocks it, as any restart does):"
say "     cd $STACK && $DOCKER compose up -d controlplane"
cat <<'TXT'

After the restart, check (test mode; use Stripe's test cards, never a real one):
  [ ] docker logs managed-controlplane-1 shows no errors; docker inspect reports healthy.
  [ ] Sign in to the dashboard, open Settings > Plan: the plan page shows the Starter and Pooled social choices, and for a paying account "Manage plan".
  [ ] Start a checkout for Starter monthly ($6.99): it opens Stripe's hosted page in Managed Payments (Stripe as seller of record), test mode banner visible. Pay with 4242 4242 4242 4242.
  [ ] Back in the dashboard the plan turns active within a minute or so (the control plane polls every 15 minutes and straight after checkout returns).
  [ ] Stripe Dashboard (test mode) > Developers > Webhooks > the shoutfetti.wemiller.com endpoint: recent deliveries show 200, not 503 or 502. (A POST to /v1/webhooks/stripe answers 503 "Not set up." until the licence URL is set, 502 if licensing is down.)
  [ ] Unsigned probe: curl -s -o /dev/null -w '%{http_code}' -X POST https://shoutfetti.wemiller.com/v1/webhooks/stripe -d '{}'   should be 400 (licensing refused the missing signature), not 503/502/404/401.
  [ ] Entitlement follows each event: purchase (active, right plan) -> switch plan in the portal (plan and price change) -> cancel (cancel_at_period_end shows; access stays until the period ends) -> refund in Stripe (status refunded, workspace paused, never deleted).
  [ ] Trial workspaces are not paused, and BILLING_OPEN stays off for anyone you have not told.
  [ ] Pricing page still shows $6.99/$74.99 and $14.99/$159.99; Own keys is not offered.
Not verified by this script (it never runs a checkout): everything on this list.

Rollback, one command (billing off, workspaces untouched; restarts nothing by itself, then run the restart it prints):
  sh billing-off.sh              billing off, licensing stays connected
  sh billing-off.sh --unlink     billing off AND the licence URL blank (the control plane never contacts licensing)
Backups kept: .env.bak-connect-*, secrets/licence.key.bak-* and licensing's .env.bak-*.
TXT
