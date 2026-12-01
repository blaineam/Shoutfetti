#!/bin/sh
# Double-click this on a Mac (or run ./setup.command) to set up Shoutfetti.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  echo "Shoutfetti needs Node.js 24 or newer."
  echo "Install it from https://nodejs.org, then open this again."
  command -v open >/dev/null 2>&1 && open "https://nodejs.org/en/download"
  exit 1
fi
echo "Getting Shoutfetti's parts. This can take a few minutes the first time."
npm install --no-audit --no-fund || exit 1
exec npm run setup
