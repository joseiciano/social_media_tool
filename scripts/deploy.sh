#!/usr/bin/env bash
# Usage: pnpm run deploy
# Builds, applies migrations with the exported DIRECT_DATABASE_URL, then deploys the Jobs Worker and the Web Worker (in that order).
# DEPLOY_DRY_RUN=1 skips the migration and runs both `wrangler deploy` steps with --dry-run. Nothing is changed in any account.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
dry=()
if [ "${DEPLOY_DRY_RUN:-}" = "1" ]; then
  dry=(--dry-run)
else
  [ -n "${DIRECT_DATABASE_URL:-}" ] || { echo "Export DIRECT_DATABASE_URL (the direct Neon URL) before deploy." >&2; exit 1; }
  if grep -q '"00000000000000000000000000000000"' apps/jobs/wrangler.jsonc apps/web/wrangler.jsonc; then
    echo "A Wrangler config still has the placeholder KV namespace id. Do the one-time setup in docs/deploy.md first." >&2
    exit 1
  fi
fi
jobs_name="$(sed -n 's/^[[:space:]]*"name": "\([^"]*\)".*/\1/p' apps/jobs/wrangler.jsonc | head -n 1)"
[ -n "$jobs_name" ] || { echo "Jobs Worker name not found in apps/jobs/wrangler.jsonc" >&2; exit 1; }
jobs_config="dist/${jobs_name//-/_}/wrangler.json"

pnpm build
if [ ${#dry[@]} -eq 0 ]; then
  DB_URL_SOURCE=env pnpm db:migrate
else
  echo "DEPLOY_DRY_RUN=1: skipping db:migrate"
fi
cd apps/web
[ -f "$jobs_config" ] || { echo "Missing apps/web/$jobs_config after build" >&2; exit 1; }
pnpm exec wrangler deploy ${dry[@]+"${dry[@]}"} -c "$jobs_config"
pnpm exec wrangler deploy ${dry[@]+"${dry[@]}"}
