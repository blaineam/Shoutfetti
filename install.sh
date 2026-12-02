#!/bin/sh
# Shoutfetti installer. Copy this one line into Terminal (Mac) or a shell (Linux):
#
#   curl -fsSL https://raw.githubusercontent.com/blaineam/Shoutfetti/main/install.sh | sh
#
# It gets Node.js if you do not have it, downloads Shoutfetti into ~/Shoutfetti, installs what it
# needs, and starts the setup, which asks a few questions and does the rest. Run the same line
# again later to update. It never uses sudo and never changes anything outside the folders it
# names below. Your business data lives apart, in ~/.shoutfetti, and is never touched here.
#
# Settings, all optional:
#   SHOUTFETTI_DIR       where the program goes             (default: ~/Shoutfetti)
#   SHOUTFETTI_TARBALL   a different download address       (for testing)
#   SHOUTFETTI_NO_SETUP  set to 1 to stop before the setup
#
# Everything is inside main(), which runs on the last line, so a download that is cut short
# runs nothing.

say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]
}

# Downloads Node.js from nodejs.org into ~/.shoutfetti-node and checks it against the
# published checksums. Used only when no Homebrew and no suitable Node is on this computer.
fetch_node() {
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) stop "This installer works on a Mac or Linux. On Windows, see https://github.com/blaineam/Shoutfetti/blob/main/docs/INSTALL.md" ;; esac
  case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) stop "Unknown processor type: $(uname -m)" ;; esac
  base="https://nodejs.org/dist/latest-v24.x"
  tmp="$(mktemp -d)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/sums" || stop "Could not reach nodejs.org. Check your internet connection and try again."
  file="$(grep -o "node-v[0-9.]*-$os-$arch\.tar\.gz" "$tmp/sums" | head -n 1)"
  [ -n "$file" ] || stop "Could not find a Node.js download for this computer. Install Node.js 24 or newer from https://nodejs.org and run this again."
  say "Downloading $file (about 40 MB)."
  curl -fsSL "$base/$file" -o "$tmp/$file" || stop "The Node.js download did not finish. Try again."
  want="$(grep " $file\$" "$tmp/sums" | cut -d ' ' -f 1)"
  if command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1)"; else got="$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)"; fi
  [ -n "$want" ] && [ "$want" = "$got" ] || stop "The Node.js download did not match its published checksum, so it was not used."
  rm -rf "$HOME/.shoutfetti-node"
  mkdir -p "$HOME/.shoutfetti-node"
  tar -xzf "$tmp/$file" -C "$HOME/.shoutfetti-node" --strip-components=1 || stop "Could not unpack Node.js."
  rm -rf "$tmp"
  PATH="$HOME/.shoutfetti-node/bin:$PATH"
  export PATH
}

get_node() {
  node_ok && return 0
  if command -v brew >/dev/null 2>&1; then
    say "Shoutfetti needs Node.js 24 or newer. Installing it with Homebrew."
    brew install node >/dev/null 2>&1 || brew upgrade node >/dev/null 2>&1 || true
    hash -r 2>/dev/null || true
    node_ok && return 0
  fi
  if [ -x "$HOME/.shoutfetti-node/bin/node" ]; then
    PATH="$HOME/.shoutfetti-node/bin:$PATH"; export PATH
    node_ok && return 0
  fi
  say "Shoutfetti needs Node.js 24 or newer. Getting it from nodejs.org (kept in ~/.shoutfetti-node)."
  fetch_node
  node_ok || stop "Node.js 24 or newer is still not available. Install it from https://nodejs.org and run this again."
}

get_code() {
  dir="${SHOUTFETTI_DIR:-$HOME/Shoutfetti}"
  url="${SHOUTFETTI_TARBALL:-https://github.com/blaineam/Shoutfetti/archive/refs/heads/main.tar.gz}"
  if [ -d "$dir" ] && [ ! -f "$dir/package.json" ] && [ -n "$(find "$dir" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]; then
    stop "$dir already exists and is not Shoutfetti. Move it, or choose another folder: SHOUTFETTI_DIR=~/somewhere"
  fi
  if [ -f "$dir/package.json" ] && ! grep -q '"name": "shoutfetti"' "$dir/package.json"; then
    stop "$dir already exists and is not Shoutfetti. Move it, or choose another folder: SHOUTFETTI_DIR=~/somewhere"
  fi
  mkdir -p "$dir"
  tmp="$(mktemp -d)"
  say "Downloading Shoutfetti into $dir"
  curl -fsSL "$url" -o "$tmp/shoutfetti.tar.gz" || stop "The download did not work. Check your internet connection and try again."
  tar -xzf "$tmp/shoutfetti.tar.gz" -C "$dir" --strip-components=1 || stop "Could not unpack the download."
  rm -rf "$tmp"
}

main() {
  say "Shoutfetti installer"
  say ""
  [ "$(id -u)" != 0 ] || stop "Please run this as yourself, not with sudo."
  command -v curl >/dev/null 2>&1 || stop "curl is needed and was not found."
  command -v tar >/dev/null 2>&1 || stop "tar is needed and was not found."
  get_node
  say "Using Node.js $(node -v)"
  get_code
  cd "$dir" || stop "Could not open $dir"
  say "Getting Shoutfetti's parts. This can take a few minutes the first time."
  npm install --no-audit --no-fund || stop "npm install did not finish. Run this again; if it keeps failing, see docs/INSTALL.md."
  if [ "${SHOUTFETTI_NO_SETUP:-}" = 1 ]; then
    say ""
    say "Installed in $dir. To set it up: cd $dir && npm run setup"
    return 0
  fi
  say ""
  say "Starting the setup."
  say ""
  # The script itself came in through a pipe, so the questions must be read from the keyboard.
  if [ -r /dev/tty ]; then
    exec npm run setup < /dev/tty
  fi
  say "No keyboard found. Run this to finish: cd $dir && npm run setup"
}

main "$@"
