#!/usr/bin/env bash
# Starts the Workflow Reliability Monitor for a local demo.
#   ./start.sh          monitor + dashboard + public webhook tunnel (if NGROK_DOMAIN is set in backend/.env)
#   ./start.sh --local  monitor + dashboard only (no tunnel; n8n/Zapier cloud cannot reach it)
# Stop everything with ./stop.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
RUN="$ROOT/.run"
mkdir -p "$RUN"
WITH_TUNNEL=1
[[ "${1:-}" == "--local" ]] && WITH_TUNNEL=0

say() { printf '%s\n' "$*"; }
fail() { say "NOT STARTED: $*"; exit 1; }
port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t >/dev/null 2>&1; }
wait_for() { # url, name
  for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "$1" 2>/dev/null; then say "  ready: $2"; return 0; fi
    sleep 0.5
  done
  return 1
}

# 1. Requirements
command -v node >/dev/null || fail "Node.js is not installed (version 22.5 or newer is needed)."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" -ge 22 ]] || fail "Node.js $(node -v) is too old; install version 22.5 or newer."
[[ -f "$ROOT/backend/.env" ]] || fail "backend/.env is missing. Copy backend/.env.example to backend/.env and fill it in."
[[ -d "$ROOT/backend/node_modules" ]] || (say "Installing backend packages..." && cd "$ROOT/backend" && npm install --silent)
[[ -d "$ROOT/frontend/node_modules" ]] || (say "Installing dashboard packages..." && cd "$ROOT/frontend" && npm install --silent)

for p in 3000 5173; do port_busy "$p" && fail "port $p is already in use. Run ./stop.sh first."; done

NGROK_DOMAIN="$(grep -E '^NGROK_DOMAIN=' "$ROOT/backend/.env" | head -1 | cut -d= -f2- | tr -d '"' || true)"
if [[ "$WITH_TUNNEL" == 1 ]]; then
  if [[ -z "$NGROK_DOMAIN" ]]; then
    say "Note: NGROK_DOMAIN is not set in backend/.env, so no public tunnel will start (local only)."
    WITH_TUNNEL=0
  elif ! command -v ngrok >/dev/null; then
    say "Note: ngrok is not installed, so no public tunnel will start (local only)."
    WITH_TUNNEL=0
  else
    for p in 3001 4040; do port_busy "$p" && fail "port $p is already in use. Run ./stop.sh first."; done
  fi
fi

# 2. Monitor (backend API + webhooks) on 127.0.0.1:3000
say "Building the monitor..."
(cd "$ROOT/backend" && npm run build --silent) >"$RUN/build.log" 2>&1 || fail "build failed; see .run/build.log"
say "Starting the monitor on http://127.0.0.1:3000 ..."
(cd "$ROOT/backend" && exec nohup node dist/src/server.js) >"$RUN/backend.log" 2>&1 &
echo $! >"$RUN/backend.pid"
wait_for "http://127.0.0.1:3000/health" "monitor" || fail "the monitor did not start; see .run/backend.log"

# 3. Dashboard on http://localhost:5173 (this computer only)
say "Starting the dashboard..."
(cd "$ROOT/frontend" && exec nohup node node_modules/vite/bin/vite.js --port 5173 --strictPort) >"$RUN/frontend.log" 2>&1 &
echo $! >"$RUN/frontend.pid"
wait_for "http://localhost:5173/" "dashboard" || fail "the dashboard did not start; see .run/frontend.log"

# 4. Optional public webhook tunnel: only POST /webhooks/n8n and /webhooks/zapier are reachable
if [[ "$WITH_TUNNEL" == 1 ]]; then
  say "Starting the webhook-only proxy and tunnel..."
  (cd "$ROOT/backend" && exec nohup node scripts/webhook-proxy.mjs) >"$RUN/proxy.log" 2>&1 &
  echo $! >"$RUN/proxy.pid"
  sleep 1
  nohup ngrok http 3001 --url="https://$NGROK_DOMAIN" --log stdout >"$RUN/ngrok.log" 2>&1 &
  echo $! >"$RUN/ngrok.pid"
  if wait_for "http://127.0.0.1:4040/api/tunnels" "tunnel"; then
    say "  public webhooks: https://$NGROK_DOMAIN/webhooks/n8n and /webhooks/zapier"
  else
    say "  WARNING: the tunnel did not start; see .run/ngrok.log. n8n/Zapier cloud cannot reach the monitor."
  fi
fi

say ""
say "Ready. Open the dashboard: http://localhost:5173"
say "Sign in at the dashboard (the first visitor creates the owner account). Stop everything with ./stop.sh"
