#!/usr/bin/env bash
# One-command health check for the live Reliability Monitor, and wake-up before a demo.
#
#   ./healthcheck.sh            wake Render up, then check GitHub, the live site, the API,
#                               the database, security and n8n Cloud (safe: sends no alerts)
#   ./healthcheck.sh --tests    also run the backend and frontend test suites locally
#   ./healthcheck.sh --demo     also run a real n8n Cloud demo: 3 failures, then a success.
#                               This DOES send a Telegram alert and a ✅ FIXED message.
#   ./healthcheck.sh --all      --tests and --demo
#
# Optional: export RENDER_API_KEY=... first (create one in Render → Account settings → API keys)
# to also see each Render service's state and latest deploy, and to resume a suspended service.
# The key is read from the environment only; it is never printed or saved.
#
# Exit code 0 = everything passed, 1 = at least one check failed.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SITE="https://reliability-monitor.onrender.com"
API="https://reliability-monitor-api.onrender.com"
N8N_HOOK="https://pemptest9.app.n8n.cloud/webhook/demo-reliability-monitor"
BRANCH="feat/final-release-render"
SITE_ID="srv-dcc7mjc0916s73csjci0"
API_ID="srv-dcc7mu40916s73cskifg"

RUN_TESTS=0; RUN_DEMO=0
for a in "$@"; do
  case "$a" in
    --tests) RUN_TESTS=1 ;;
    --demo) RUN_DEMO=1 ;;
    --all) RUN_TESTS=1; RUN_DEMO=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $a (try --help)"; exit 2 ;;
  esac
done

if [[ -t 1 ]]; then G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; B=$'\e[1m'; N=$'\e[0m'; else G=; R=; Y=; B=; N=; fi
PASS=0; FAIL=0; WARN=0; FAILED=()
ok()   { PASS=$((PASS+1)); printf '  %s✔%s %s\n' "$G" "$N" "$1"; }
bad()  { FAIL=$((FAIL+1)); FAILED+=("$1"); printf '  %s✘%s %s\n' "$R" "$N" "$1"; }
warn() { WARN=$((WARN+1)); printf '  %s!%s %s\n' "$Y" "$N" "$1"; }
head_() { printf '\n%s%s%s\n' "$B" "$1" "$N"; }
code() { curl -s -o /dev/null -w '%{http_code}' -m "${TIMEOUT:-30}" "$@" 2>/dev/null || echo 000; }
expect() { # label, expected code, curl args...
  local label=$1 want=$2; shift 2; local got; got=$(code "$@")
  if [[ "$got" == "$want" ]]; then ok "$label ($got)"; else bad "$label: expected $want, got $got"; fi
}

printf '%sReliability Monitor: health check%s  %s\n' "$B" "$N" "$(date '+%Y-%m-%d %H:%M:%S')"

# ── 1. Render (optional, needs RENDER_API_KEY) ───────────────────────────────
head_ "1. Render services"
if [[ -n "${RENDER_API_KEY:-}" ]]; then
  for pair in "dashboard:$SITE_ID" "api:$API_ID"; do
    name=${pair%%:*}; id=${pair#*:}
    svc=$(curl -s -m 30 -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/$id")
    susp=$(printf '%s' "$svc" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("suspended","?"))' 2>/dev/null || echo "?")
    if [[ "$susp" == "suspended" ]]; then
      warn "$name is suspended: resuming it"
      curl -s -o /dev/null -m 30 -X POST -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/$id/resume"
    elif [[ "$susp" == "not_suspended" ]]; then ok "$name service is active"
    else bad "$name: could not read service state (check RENDER_API_KEY)"; fi
    dep=$(curl -s -m 30 -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/$id/deploys?limit=1" \
      | python3 -c 'import sys,json; d=json.load(sys.stdin)[0]["deploy"]; print(d["status"], d.get("commit",{}).get("id","")[:7], (d.get("finishedAt") or "")[:16])' 2>/dev/null)
    case "$dep" in
      live*) ok "$name latest deploy: $dep" ;;
      "") warn "$name: latest deploy unknown" ;;
      *) warn "$name latest deploy: $dep" ;;
    esac
  done
else
  warn "RENDER_API_KEY not set: skipping Render account checks (the live checks below still run)"
fi

# ── 2. Wake up (free plan sleeps after 15 min idle) ──────────────────────────
head_ "2. Waking the API (can take up to a minute on the free plan)"
woke=0
for i in $(seq 1 18); do
  body=$(curl -s -m 20 "$API/health" 2>/dev/null || true)
  if [[ "$body" == *'"status":"ok"'* ]]; then woke=1; break; fi
  printf '  … waiting (%ss)\r' $((i*10)); sleep 10
done
if [[ $woke == 1 ]]; then
  ok "API is awake"
  if [[ "$body" == *'"connected":true'* ]]; then ok "Database connected"; else bad "Database not connected"; fi
else
  bad "API did not wake within 3 minutes: open the Render dashboard and check the API's logs"
fi

# ── 3. Live site ─────────────────────────────────────────────────────────────
head_ "3. Live dashboard"
expect "Dashboard loads" 200 "$SITE/"
html=$(curl -s -m 30 "$SITE/")
js=$(printf '%s' "$html" | grep -oE '/assets/[^"]+\.js' | head -1)
if [[ -n "$js" ]]; then
  ok "App bundle found"
  bundle=$(curl -s -m 30 "$SITE$js")
  if printf '%s' "$bundle" | grep -qE 'AIza[0-9A-Za-z_-]{30}|[0-9]{8,10}:AA[0-9A-Za-z_-]{30}|hooks\.zapier\.com/hooks/catch/[0-9]'; then
    bad "A secret-looking value is inside the public app bundle"
  else ok "No secrets in the public app bundle"; fi
  expect "No source map published" 404 "$SITE$js.map" || true
else bad "App bundle not found in the page"; fi
expect "API reachable through the site, and locked when signed out" 401 "$SITE/api/incidents"

# ── 4. Security ──────────────────────────────────────────────────────────────
head_ "4. Security"
hdrs=$(curl -sI -m 30 "$SITE/")
for h in strict-transport-security x-frame-options x-content-type-options referrer-policy; do
  if printf '%s' "$hdrs" | grep -qi "^$h:"; then ok "Header $h"; else bad "Missing header $h"; fi
done
expect "http redirects to https" 301 "http://reliability-monitor.onrender.com/"
expect "n8n webhook rejects a missing secret" 401 -X POST -H 'content-type: application/json' -d '{}' "$API/webhooks/n8n"
expect "Zapier webhook rejects a wrong secret" 401 -X POST -H 'content-type: application/json' -H 'x-webhook-secret: wrong' -d '{}' "$API/webhooks/zapier"
expect "Sign-up from another website is blocked" 403 -X POST -H 'content-type: application/json' -H 'Origin: https://evil.example' -d '{}' "$SITE/api/auth/signup"

# ── 5. n8n Cloud ─────────────────────────────────────────────────────────────
head_ "5. n8n Cloud"
# The demo webhook only accepts POST, so a GET answering 404 means n8n is up and the path exists.
c=$(code "$N8N_HOOK")
if [[ "$c" == "404" || "$c" == "405" || "$c" == "200" ]]; then ok "n8n Cloud reachable ($c)"; else bad "n8n Cloud not reachable ($c)"; fi

# ── 6. GitHub ────────────────────────────────────────────────────────────────
head_ "6. GitHub"
if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$ROOT" fetch -q origin 2>/dev/null && ok "Fetched from GitHub" || bad "Could not reach GitHub"
  cur=$(git -C "$ROOT" branch --show-current)
  [[ "$cur" == "$BRANCH" ]] && ok "On the branch Render deploys ($BRANCH)" || warn "On branch '$cur'; Render deploys '$BRANCH'"
  read -r behind ahead < <(git -C "$ROOT" rev-list --left-right --count "origin/$BRANCH...$BRANCH" 2>/dev/null || echo "? ?")
  if [[ "$ahead" == 0 && "$behind" == 0 ]]; then ok "Branch matches GitHub exactly"
  else bad "Branch differs from GitHub (ahead $ahead, behind $behind): run git push / git pull"; fi
  dirty=$(git -C "$ROOT" status --porcelain | wc -l | tr -d ' ')
  [[ "$dirty" == 0 ]] && ok "No uncommitted changes" || warn "$dirty uncommitted file(s)"
  if git -C "$ROOT" ls-files | grep -qiE '(^|/)\.env$|monitor-key|\.db$'; then bad "A secret file is tracked in git"; else ok "No .env, key or database files in git"; fi
else
  warn "Not a git checkout: skipping GitHub checks"
fi

# ── 7. Tests (optional) ──────────────────────────────────────────────────────
if [[ $RUN_TESTS == 1 ]]; then
  head_ "7. Automated tests"
  if (cd "$ROOT/backend" && npm run build >/dev/null 2>&1); then
    out=$(cd "$ROOT/backend" && node --test dist/tests/*.test.js 2>&1 | grep -E '^ℹ (pass|fail)')
    f=$(printf '%s' "$out" | awk '/fail/{print $3}'); p=$(printf '%s' "$out" | awk '/pass/{print $3}')
    [[ "$f" == 0 && -n "$p" ]] && ok "Backend tests: $p passed" || bad "Backend tests: $p passed, $f failed"
  else bad "Backend build failed"; fi
  out=$(cd "$ROOT/frontend" && npx vitest run 2>&1 | grep -E 'Tests ')
  [[ "$out" == *passed* && "$out" != *failed* ]] && ok "Frontend tests: $(printf '%s' "$out" | xargs)" || bad "Frontend tests: $(printf '%s' "$out" | xargs)"
  (cd "$ROOT/frontend" && npx vite build >/dev/null 2>&1) && ok "Frontend production build" || bad "Frontend production build failed"
fi

# ── 8. Live demo (optional, sends real Telegram messages) ────────────────────
if [[ $RUN_DEMO == 1 ]]; then
  head_ "8. Live n8n demo (watch Telegram and the dashboard)"
  msg='HTTP 503 from Billing API (health check) api_key=sk_healthcheck1234567890 owner=ops@example.com'
  for n in 1 2 3; do
    expect "Failure $n sent to n8n" 200 -X POST -H 'content-type: application/json' -d "{\"mode\":\"fail\",\"errorMessage\":\"$msg\"}" "$N8N_HOOK"
    sleep 6
  done
  echo "  → Now: one 🚨 Telegram alert, and a new problem on $SITE (key and email shown as [REDACTED])"
  sleep 20
  expect "Successful run sent to n8n" 200 -X POST -H 'content-type: application/json' -d '{"mode":"ok"}' "$N8N_HOOK"
  echo "  → Within ~20 s: the problem closes itself and Telegram gets ✅ FIXED"
fi

# ── Summary ──────────────────────────────────────────────────────────────────
printf '\n%s──────────────────────────────────────────%s\n' "$B" "$N"
if [[ $FAIL == 0 ]]; then
  printf '%s✔ ALL GOOD%s: %d passed, %d warnings. The project is live: %s\n' "$G$B" "$N" "$PASS" "$WARN" "$SITE"
  exit 0
else
  printf '%s✘ %d FAILED%s, %d passed, %d warnings:\n' "$R$B" "$FAIL" "$N" "$PASS" "$WARN"
  for f in "${FAILED[@]}"; do printf '   - %s\n' "$f"; done
  exit 1
fi
