#!/bin/sh
# Makes the keys that do not exist yet, on THIS machine, as 0600 files in secrets/. Prints no key.
#   master.key  protects only the control plane's own metadata database (it opens no workspace)
#   send.key    the send worker's private key (queued scheduled posts); send.key.pub is the public half
#   licence.key the licensing service key: you create it there and put it in this file yourself; an empty file means "no licensing"
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p secrets data
[ -s secrets/master.key ] || head -c 32 /dev/urandom | base64 > secrets/master.key
[ -e secrets/licence.key ] || : > secrets/licence.key
if [ ! -s secrets/send.key ]; then
  SHOUTFETTI_CP_ORIGIN=http://localhost docker compose run --rm --no-deps -v "$PWD/secrets:/keys" --entrypoint node controlplane \
    --disable-warning=ExperimentalWarning scripts/make-send-key.ts /keys/send.key >/dev/null
fi
chmod 600 secrets/* 2>/dev/null || true
echo "Keys are in $PWD/secrets (not shown)."
