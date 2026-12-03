#!/usr/bin/env bash
# Usage: verify.sh launch | doctor | home | workflow | cleanup
# Env: VERIFY_PORT (default 5199), VERIFY_RUN (default: timestamp, persisted in state dir)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
PORT="${VERIFY_PORT:-5199}"
STATE="$ROOT/.claude/skills/verify/evidence/.state"
mkdir -p "$STATE"
[ -f "$STATE/run" ] || date +%Y%m%d-%H%M%S > "$STATE/run"
RUN="${VERIFY_RUN:-$(cat "$STATE/run")}"
EV="$ROOT/.claude/skills/verify/evidence/$RUN"
BASE="http://localhost:$PORT"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
mkdir -p "$EV"

case "${1:-}" in
launch)
  [ -f "$ROOT/apps/web/.dev.vars" ] || cp "$ROOT/apps/web/.dev.vars.example" "$ROOT/apps/web/.dev.vars"
  [ -f "$ROOT/apps/jobs/.dev.vars" ] || cp "$ROOT/apps/jobs/.dev.vars.example" "$ROOT/apps/jobs/.dev.vars"
  if lsof -ti tcp:"$PORT" >/dev/null 2>&1; then echo "port $PORT already in use; refusing to double-drive" >&2; exit 1; fi
  cd "$ROOT/apps/web"
  nohup pnpm exec vite dev --port "$PORT" --strictPort > "$EV/dev-server.log" 2>&1 &
  echo $! > "$STATE/pid"
  for _ in $(seq 1 60); do
    curl -fs "$BASE/" >/dev/null 2>&1 && { echo "ready at $BASE (pid $(cat "$STATE/pid"))"; exit 0; }
    sleep 1
  done
  echo "not ready after 60s; see $EV/dev-server.log" >&2; exit 1 ;;
doctor)
  pid="$(cat "$STATE/pid")"; kill -0 "$pid"
  lsof -ti tcp:"$PORT" >/dev/null || { echo "nothing listening on $PORT" >&2; exit 1; }
  curl -fs "$BASE/" | grep -q "Social Media Tool" || { echo "page title missing" >&2; exit 1; }
  echo "doctor ok: pid $pid, port $PORT" ;;
home)
  curl -fs "$BASE/" > "$EV/home.html"
  grep -q '<h1[^>]*>Social Media Tool' "$EV/home.html"
  curl -fs "$BASE/src/styles.css" > "$EV/styles.css.js"
  grep -q 'text-3xl' "$EV/styles.css.js"
  "$CHROME" --headless=new --disable-gpu --window-size=1280,800 --virtual-time-budget=5000 \
    --screenshot="$EV/home-light.png" "$BASE/" >/dev/null 2>&1
  [ -s "$EV/home-light.png" ]
  echo "PASS home: h1 present, Tailwind utilities compiled, screenshot $EV/home-light.png" ;;
workflow)
  curl -fs -XPOST "$BASE/__dev/workflows" -d '{}' | tee "$EV/workflow-create.json" > /dev/null
  id="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["id"])' "$EV/workflow-create.json")"
  for _ in $(seq 1 20); do
    curl -fs "$BASE/__dev/workflows/$id" > "$EV/workflow-status.json"
    grep -q '"status":"complete"' "$EV/workflow-status.json" && { echo "PASS workflow $id complete"; exit 0; }
    sleep 1
  done
  echo "FAIL workflow $id not complete: $(cat "$EV/workflow-status.json")" >&2; exit 1 ;;
cleanup)
  if [ -f "$STATE/pid" ]; then
    pid="$(cat "$STATE/pid")"
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
    rm -f "$STATE/pid" "$STATE/run"
  fi
  echo "cleaned; evidence kept at $EV" ;;
*) echo "usage: $0 launch|doctor|home|workflow|cleanup" >&2; exit 2 ;;
esac
