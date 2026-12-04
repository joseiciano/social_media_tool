#!/usr/bin/env bash
# Usage: db.sh up | new <name> | reset
# Local use: runs dbmate against DIRECT_DATABASE_URL from apps/web/.dev.vars.
# An exported DIRECT_DATABASE_URL in the shell is ignored: the file value is the one checked and used.
# Deploy use: DB_URL_SOURCE=env runs dbmate against the exported DIRECT_DATABASE_URL only.
# It never reads .dev.vars and exits when the variable is empty. db:reset is refused in this mode.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if [ "${DB_URL_SOURCE:-file}" = "env" ]; then
  [ "${1:-}" = "up" ] || { echo "DB_URL_SOURCE=env allows only: db.sh up" >&2; exit 2; }
  url="${DIRECT_DATABASE_URL:-}"
  [ -n "$url" ] || { echo "DIRECT_DATABASE_URL is not set in the environment. Not falling back to apps/web/.dev.vars." >&2; exit 1; }
else
  "$ROOT/scripts/require-dev-vars.sh"
  url="$(grep '^DIRECT_DATABASE_URL=' apps/web/.dev.vars | tail -n 1 | cut -d= -f2-)"
  [ -n "$url" ] || { echo "DIRECT_DATABASE_URL is missing in apps/web/.dev.vars" >&2; exit 1; }
fi
dbmate() {
  env -u DIRECT_DATABASE_URL DIRECT_DATABASE_URL="$url" \
    pnpm exec dbmate --no-dump-schema --migrations-dir packages/db/migrations --env DIRECT_DATABASE_URL "$@"
}
case "${1:-}" in
up) dbmate up ;;
new) [ -n "${2:-}" ] || { echo "usage: db.sh new <name>" >&2; exit 2; }; dbmate new "$2" ;;
reset)
  if ! printf '%s' "$url" | grep -Eq '^postgres(ql)?://[^@/]*@(localhost|127\.0\.0\.1):[0-9]+/'; then
    echo "db:reset refuses to run: DIRECT_DATABASE_URL is not a local database" >&2
    exit 1
  fi
  dbmate drop
  dbmate up ;;
*) echo "usage: db.sh up|new <name>|reset" >&2; exit 2 ;;
esac
