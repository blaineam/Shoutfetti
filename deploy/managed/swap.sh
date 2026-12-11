#!/bin/sh
# ONE STEP: moves the public address from the old self-hosted stack to the hosted stack. Run on the NAS, only after the owner says go.
# It changes nothing unless every gate passes, never deletes the old containers or data, and leaves rollback.sh one command away.
#   OLD_DIR=/volume1/Docker/Shoutfetti  (its data/ is only COPIED, after the old container has stopped, so the copy is consistent)
#   Needs in .env: SHOUTFETTI_CP_ORIGIN (the https address), TUNNEL_TOKEN (the public hostname's tunnel; the SAME hostname as the old tunnel),
#   the operator address and working mail, typed by the owner. The move file import into the hosted workspace is done by the owner
#   (or `npm run cutover:import`) between steps 3 and 4: the script pauses there.
set -eu
cd "$(dirname "$0")"
OLD_DIR="${OLD_DIR:-/volume1/Docker/Shoutfetti}"
OLD_CONTAINERS="${OLD_CONTAINERS:-shoutfetti shoutfetti-tunnel}"
need() { grep -Eq "^$1=.+" .env || { echo "STOP: $1 is empty in .env"; exit 1; }; }
echo "1/6 gates"
need SHOUTFETTI_CP_ORIGIN; need TUNNEL_TOKEN; need SHOUTFETTI_CP_OPERATORS
grep -q '^SHOUTFETTI_CP_ORIGIN=https://' .env || { echo "STOP: the origin is not https"; exit 1; }
[ -s secrets/master.key ] && [ -s secrets/send.key ] || { echo "STOP: run make-keys.sh first"; exit 1; }
docker compose ps --status running --services 2>/dev/null | grep -q controlplane || { echo "STOP: the hosted stack is not running (docker compose up -d --build) and rehearsed"; exit 1; }
curl -fsS -H "Host: $(grep '^SHOUTFETTI_CP_ORIGIN=' .env | cut -d= -f2- | sed 's#^[a-z]*://##')" "http://${SHOUTFETTI_LAN_BIND:-127.0.0.1}:${SHOUTFETTI_LAN_PORT:-8800}/cp/healthz" >/dev/null || { echo "STOP: the hosted stack does not answer"; exit 1; }
echo "   Pre-flight (nothing due in the next hour) must have exited 0 just now: npm run cutover:preflight"
printf "   Type SWAP to continue: "; read -r answer; [ "$answer" = SWAP ] || exit 1
echo "2/6 stop the old containers (not removed)"
for c in $OLD_CONTAINERS; do docker stop "$c"; done
echo "3/6 fresh copy of the old data folder, taken while it is stopped"
stamp=$(date +%Y%m%d-%H%M%S); cp -a "$OLD_DIR/data" "$OLD_DIR/data.before-swap-$stamp"; echo "   $OLD_DIR/data.before-swap-$stamp"
echo "4/6 start the public door of the hosted stack"
docker compose --profile tunnel up -d
echo "5/6 verify"
sleep 8
code=$(curl -s -o /dev/null -w '%{http_code}' "$(grep '^SHOUTFETTI_CP_ORIGIN=' .env | cut -d= -f2-)/cp/healthz" || true)
[ "$code" = 200 ] || { echo "The public address answered $code. Run ./rollback.sh"; exit 1; }
echo "6/6 done: the hosted stack answers at the public address. Sign in with the emailed link, then unlock your workspace."
echo "Rollback, one command: sh $(pwd)/rollback.sh"
