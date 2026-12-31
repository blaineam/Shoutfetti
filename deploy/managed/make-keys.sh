#!/bin/sh
# Makes the keys that do not exist yet, on THIS machine, as 0600 files in secrets/. Prints no key.
#   master.key  protects only the control plane's own metadata database (it opens no workspace)
#   send.key    the send worker's private key (queued scheduled posts); send.key.pub is the public half
#   worker.key  how the send worker proves itself to the control plane (posts through the service's own developer apps)
#   shared_<network>  the service's own developer app for meta, instagram, threads, youtube, x: created empty here; you paste the JSON in yourself
#   licence.key the licensing service key: you create it there and put it in this file yourself; an empty file means "no licensing"
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p secrets data
[ -s secrets/master.key ] || head -c 32 /dev/urandom | base64 > secrets/master.key
[ -s secrets/worker.key ] || head -c 32 /dev/urandom | base64 > secrets/worker.key
[ -e secrets/licence.key ] || : > secrets/licence.key
if [ ! -s secrets/send.key ]; then
  SHOUTFETTI_CP_ORIGIN=http://localhost docker compose run --rm --no-deps -v "$PWD/secrets:/keys" --entrypoint node controlplane \
    --disable-warning=ExperimentalWarning scripts/make-send-key.ts /keys/send.key >/dev/null
fi
for n in meta instagram threads youtube x; do [ -e "secrets/shared_$n" ] || : > "secrets/shared_$n"; done  # empty = that network is not offered; you put {"clientId":"...","clientSecret":"..."} in it yourself
chmod 600 secrets/* 2>/dev/null || true
echo "Keys are in $PWD/secrets (not shown)."
