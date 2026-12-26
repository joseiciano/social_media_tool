#!/usr/bin/env bash
# Usage: pnpm account:delete-retry <workspaceId>
# Starts a new AccountDeletion instance `account-deletion-<workspaceId>-retry-<n>` for a workspace whose deletion was requested.
# The payload comes from the workspace row (owner user id, deletion_requested_at). If the row is gone, the deletion is complete and nothing starts.
#
# Local (default): reads the row from DIRECT_DATABASE_URL (environment, else apps/web/.dev.vars), or through
#   `docker compose exec postgres psql` when `psql` is not installed, then triggers the running dev session with
#   `wrangler workflows trigger --local --port ${DEV_PORT:-5173}` (start `pnpm dev` first).
# Deployed: ACCOUNT_DELETE_TARGET=remote pnpm account:delete-retry <workspaceId>
#   Needs `psql` on the PATH, DIRECT_DATABASE_URL set in the environment to the production database (.dev.vars is never read),
#   and `wrangler login`. There is no Docker fallback.
# The database URL never goes on a command line: it reaches psql through PG* environment variables.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

id="${1:-}"
# [[ =~ ]] anchors to the whole string, so a value with a newline in it does not pass.
uuid_re='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
if ! [[ $id =~ $uuid_re ]]; then
  echo "usage: pnpm account:delete-retry <workspaceId>" >&2
  exit 2
fi

target="${ACCOUNT_DELETE_TARGET:-local}"
url="${DIRECT_DATABASE_URL:-}"
if [ "$target" = "remote" ]; then
  [ -n "$url" ] || { echo "ACCOUNT_DELETE_TARGET=remote needs DIRECT_DATABASE_URL in the environment" >&2; exit 1; }
  command -v psql >/dev/null || { echo "ACCOUNT_DELETE_TARGET=remote needs psql on the PATH" >&2; exit 1; }
elif [ "$target" != "local" ]; then
  echo "ACCOUNT_DELETE_TARGET must be local or remote" >&2
  exit 2
elif [ -z "$url" ] && [ -f apps/web/.dev.vars ]; then
  url="$(grep '^DIRECT_DATABASE_URL=' apps/web/.dev.vars | tail -n 1 | cut -d= -f2-)"
fi

sql='SELECT owner_user_id, COALESCE(floor(extract(epoch FROM deletion_requested_at) * 1000)::bigint::text, '"''"') FROM workspace WHERE id = :'"'id'"'::uuid'

query_row() {
  if command -v psql >/dev/null; then
    [ -n "$url" ] || { echo "DIRECT_DATABASE_URL is not set (environment or apps/web/.dev.vars)" >&2; exit 1; }
    # Split the URL into PG* variables inside node, so the password is not on any command line.
    DB_URL="$url" WORKSPACE_ID="$id" SQL="$sql" node -e '
      const { spawnSync } = require("node:child_process");
      const u = new URL(process.env.DB_URL);
      const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432",
        PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
        PGDATABASE: decodeURIComponent(u.pathname.slice(1)) };
      const mode = u.searchParams.get("sslmode");
      if (mode) env.PGSSLMODE = mode;
      delete env.DB_URL;
      const r = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-v", "id=" + process.env.WORKSPACE_ID, "-At", "-F", "|"],
        { input: process.env.SQL, env, encoding: "utf8" });
      process.stdout.write(r.stdout ?? "");
      process.stderr.write(r.stderr ?? "");
      process.exit(r.status ?? 1);
    '
  else
    docker compose exec -T postgres psql -U postgres app -v ON_ERROR_STOP=1 -v "id=$id" -At -F '|' <<<"$sql"
  fi
}

row="$(query_row)"
if [ -z "$row" ]; then
  echo "Workspace $id is gone: the deletion is complete. Nothing started."
  exit 0
fi
user_id="${row%%|*}"
requested_at="${row#*|}"
if [ -z "$requested_at" ]; then
  echo "Workspace $id has no deletion request. Nothing started." >&2
  exit 1
fi

instance="account-deletion-$id-retry-$(date +%s)"
payload="{\"payload\":{\"userId\":\"$user_id\",\"workspaceId\":\"$id\",\"requestedAt\":$requested_at}}"
if [ "$target" = "remote" ]; then
  mode=()
else
  mode=(--local --port "${DEV_PORT:-5173}")
fi
pnpm -C apps/jobs exec wrangler workflows trigger account-deletion "$payload" --id "$instance" "${mode[@]}"
echo "$instance"
