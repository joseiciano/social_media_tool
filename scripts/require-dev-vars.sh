#!/usr/bin/env bash
# Fail early when a Worker's .dev.vars is missing.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
missing=0
for app in web jobs; do
  if [ ! -f "$ROOT/apps/$app/.dev.vars" ]; then
    echo "Missing apps/$app/.dev.vars. Run: cp apps/$app/.dev.vars.example apps/$app/.dev.vars" >&2
    missing=1
  fi
done
for app in web jobs; do
  if [ -f "$ROOT/apps/$app/.dev.vars" ] && ! grep -q '^BETTER_AUTH_URL=' "$ROOT/apps/$app/.dev.vars"; then
    echo "apps/$app/.dev.vars has no BETTER_AUTH_URL. Add: BETTER_AUTH_URL=http://localhost:5173" >&2
    missing=1
  fi
done
exit "$missing"
