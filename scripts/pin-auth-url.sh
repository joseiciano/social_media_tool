#!/usr/bin/env bash
# Usage: pin-auth-url.sh <.dev.vars file> <origin>
# Sets BETTER_AUTH_URL in a .dev.vars file (replaces the line, or appends it).
# `.dev.vars` beats process env, so a run on another port (Playwright preview, the verify skill) rewrites the file it reads.
set -euo pipefail
file="$1"
url="$2"
tmp="$(mktemp)"
awk -v url="$url" '
  /^BETTER_AUTH_URL=/ { print "BETTER_AUTH_URL=" url; found = 1; next }
  { print }
  END { if (!found) print "BETTER_AUTH_URL=" url }
' "$file" > "$tmp"
cat "$tmp" > "$file"
rm -f "$tmp"
