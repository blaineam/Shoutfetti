#!/usr/bin/env bash
# Launch the installed desktop app (inside xvfb and a dbus session) and check the local server it starts. CI only.
LOG="${RUNNER_TEMP:-/tmp}/app.log"
shoutfetti-desktop > "$LOG" 2>&1 &
APP=$!

dump() {
  echo "== processes"; ps -eo pid,ppid,comm,args | grep -v "ps -eo" | head -60
  echo "== listening"; (ss -ltnp 2>/dev/null || true) | head -20
  echo "== app output"; cat "$LOG"
  echo "== server log"; find "$HOME" -name '*.log' -print -exec tail -n 40 {} \; 2>/dev/null | head -80
}

# The server is whichever process carries the per-launch secret; the node binary's name varies.
PID=""
for i in $(seq 1 90); do
  for p in $(pgrep -f "server/index" || true); do
    if tr "\0" "\n" < "/proc/$p/environ" 2>/dev/null | grep -q "^SHOUTFETTI_DESKTOP_TOKEN="; then PID=$p; break; fi
  done
  [ -n "$PID" ] && break
  kill -0 "$APP" 2>/dev/null || { echo "the app exited early"; dump; exit 1; }
  sleep 1
done
[ -n "$PID" ] || { echo "the server did not start"; dump; exit 1; }

TOKEN=$(tr "\0" "\n" < "/proc/$PID/environ" | sed -n "s/^SHOUTFETTI_DESKTOP_TOKEN=//p")
for i in $(seq 1 60); do
  curl -fsS -H "x-shoutfetti-app: $TOKEN" http://localhost:47821/healthz > /dev/null 2>&1 && break
  sleep 1
done
curl -fsS -H "x-shoutfetti-app: $TOKEN" http://localhost:47821/healthz || { dump; exit 1; }
echo
test "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:47821/)" = 403 || { echo "the server answered without the secret"; exit 1; }
echo "without the secret: refused"
curl -sS -H "x-shoutfetti-app: $TOKEN" -H "Accept: text/html" http://localhost:47821/ | grep -qiE "root|passphrase|locked" || { echo "no UI"; dump; exit 1; }
echo "the UI is served"

# Quit the way the system does: the server must stop with the app.
kill -TERM "$APP" 2>/dev/null || true
for i in $(seq 1 10); do kill -0 "$PID" 2>/dev/null || { echo "the server stopped with the app"; exit 0; }; sleep 1; done
echo "the server outlived the app"; dump; exit 1
