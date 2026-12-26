#!/usr/bin/env bash
# pnpm timer <name>: fire a timer on the local dev server (needs DEV_ROUTES=1).
set -euo pipefail
NAME="${1:?usage: pnpm timer <name>}"
PORT="${DEV_PORT:-5173}"
curl -fsS -X POST "http://localhost:$PORT/__dev/timers/$NAME"
echo
