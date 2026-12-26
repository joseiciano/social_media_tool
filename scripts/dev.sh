#!/usr/bin/env bash
# pnpm dev: Postgres and wsproxy in Docker, migrations, then the Vite dev server.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
"$ROOT/scripts/require-dev-vars.sh"
docker compose up -d --wait postgres wsproxy
"$ROOT/scripts/db.sh" up
exec pnpm --filter @app/web dev "$@"
