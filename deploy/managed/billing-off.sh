#!/bin/sh
# Owner-run, on the NAS, from deploy/managed/. Turns customer billing off again in the control plane's .env (a backup is kept).
#   sh billing-off.sh             SHOUTFETTI_CP_BILLING_OPEN=0; licensing stays connected (paid customers who lapse are still paused)
#   sh billing-off.sh --unlink    also blanks SHOUTFETTI_CP_LICENCE_URL, so nobody is ever paused and licensing is never contacted
# Changes only .env. It restarts nothing and prints the one restart command. Customers' plans and data are untouched.
set -eu
cd "$(dirname "$0")"
DOCKER="${DOCKER:-docker}"; command -v "$DOCKER" >/dev/null 2>&1 || DOCKER=/usr/bin/docker
[ -f .env ] || { echo "STOP: run this from deploy/managed/ (no .env here)" >&2; exit 1; }
umask 077; TS=$(date +%Y%m%d-%H%M%S); cp .env ".env.bak-billing-off-$TS"
setkv() { awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="; d=0} $1==k {print k "=" v; d=1; next} {print} END{ if(!d) print k "=" v }' .env > .env.new && cat .env.new > .env && rm -f .env.new; }
setkv SHOUTFETTI_CP_BILLING_OPEN 0
[ "${1:-}" = "--unlink" ] && setkv SHOUTFETTI_CP_LICENCE_URL ""
echo "Billing is off in .env (backup: .env.bak-billing-off-$TS). Now run the one restart yourself:"
echo "  cd $(pwd) && $DOCKER compose up -d controlplane"
