#!/bin/sh
# Puts the old stack back: stops the hosted public door, starts the old containers. Nothing is deleted on either side.
set -eu
cd "$(dirname "$0")"
OLD_CONTAINERS="${OLD_CONTAINERS:-shoutfetti shoutfetti-tunnel}"
docker compose stop tunnel 2>/dev/null || true
for c in $OLD_CONTAINERS; do docker start "$c"; done
echo "The old stack is running again. The hosted stack is still up on its own port; stop it with: docker compose down"
