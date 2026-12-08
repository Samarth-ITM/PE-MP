#!/usr/bin/env bash
# Stops everything ./start.sh started, then confirms the ports are free.
ROOT="$(cd "$(dirname "$0")" && pwd)"
RUN="$ROOT/.run"

for name in ngrok proxy frontend backend; do
  pidfile="$RUN/$name.pid"
  if [[ -f "$pidfile" ]]; then
    pid="$(cat "$pidfile")"
    if kill "$pid" 2>/dev/null; then echo "stopped $name"; fi
    rm -f "$pidfile"
  fi
done

# Give the monitor up to 10 seconds to finish in-flight work and close the database.
for _ in $(seq 1 20); do
  lsof -nP -iTCP:3000 -sTCP:LISTEN -t >/dev/null 2>&1 || break
  sleep 0.5
done
busy=0
for p in 3000 3001 4040 5173; do
  if lsof -nP -iTCP:"$p" -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "port $p is still in use by: $(lsof -nP -iTCP:"$p" -sTCP:LISTEN | awk 'NR==2{print $1" (pid "$2")"}')"
    busy=1
  fi
done
[[ "$busy" == 0 ]] && echo "All stopped: ports 3000, 3001, 4040 and 5173 are free; no public tunnel is running."
exit 0
