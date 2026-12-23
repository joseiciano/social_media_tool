#!/usr/bin/env bash
# Usage: verify.sh launch | doctor | home | workflow | jobs | db | signup | signin | shell | profiles | reset | deletion | deletion-request | ratelimit | health | channels | media | scheduler | insights | cleanup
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
  if [ "$PORT" != 5173 ] && lsof -ti tcp:5173 >/dev/null 2>&1; then echo "port 5173 is in use (a pnpm dev?). launch rewrites apps/web/.dev.vars, which would break it. Stop it first." >&2; exit 1; fi
  # BETTER_AUTH_URL is fixed, not taken from requests, so pin it to this run's origin. cleanup restores the old line.
  [ -f "$STATE/auth-url" ] || { grep '^BETTER_AUTH_URL=' "$ROOT/apps/web/.dev.vars" || echo 'BETTER_AUTH_URL=http://localhost:5173'; } > "$STATE/auth-url"
  "$ROOT/scripts/pin-auth-url.sh" "$ROOT/apps/web/.dev.vars" "$BASE"
  (cd "$ROOT" && docker compose up -d --wait postgres wsproxy && scripts/db.sh up) > "$EV/db-setup.log" 2>&1 || { echo "database setup failed; see $EV/db-setup.log" >&2; exit 1; }
  cd "$ROOT/apps/web"
  nohup pnpm exec vite dev --port "$PORT" --strictPort > "$EV/dev-server.log" 2>&1 &
  echo $! > "$STATE/pid"
  for _ in $(seq 1 60); do
    curl -fsL "$BASE/" >/dev/null 2>&1 && { echo "ready at $BASE (pid $(cat "$STATE/pid"))"; exit 0; }
    sleep 1
  done
  echo "not ready after 60s; see $EV/dev-server.log" >&2; exit 1 ;;
doctor)
  pid="$(cat "$STATE/pid")"; kill -0 "$pid"
  lsof -ti tcp:"$PORT" >/dev/null || { echo "nothing listening on $PORT" >&2; exit 1; }
  (cd "$ROOT" && docker compose ps --status running --format '{{.Service}}' | sort | tr '\n' ' ' | grep -q 'postgres wsproxy') || { echo "postgres and wsproxy containers are not both running" >&2; exit 1; }
  curl -fsL "$BASE/" | grep -q "Social Media Tool" || { echo "page title missing" >&2; exit 1; }
  echo "doctor ok: pid $pid, port $PORT" ;;
home)
  op="$(grep '^LEGAL_OPERATOR_NAME=' "$ROOT/apps/web/.dev.vars" | cut -d= -f2-)"
  mail="$(grep '^LEGAL_CONTACT_EMAIL=' "$ROOT/apps/web/.dev.vars" | cut -d= -f2-)"
  [ -n "$op" ] && [ -n "$mail" ] || { echo "apps/web/.dev.vars needs LEGAL_OPERATOR_NAME and LEGAL_CONTACT_EMAIL (copy them from .dev.vars.example)" >&2; exit 1; }
  # Signed out: / is the home page itself, not a redirect.
  [ "$(curl -s -o "$EV/home.html" -w '%{http_code} %{redirect_url}' "$BASE/")" = "200 " ] || { echo "signed-out / did not answer 200 without a redirect" >&2; exit 1; }
  grep -q '<h1[^>]*>Social Media Tool' "$EV/home.html"
  grep -q 'Schedule your videos to LinkedIn, X, TikTok, Bluesky and YouTube from one place, and see how each post does.' "$EV/home.html"
  grep -q 'You choose the account, the video, the caption and the post settings. The tool posts only what you schedule, at the time you set.' "$EV/home.html"
  grep -Eq '<a [^>]*href="/sign-up"[^>]*>Sign up</a>' "$EV/home.html"
  grep -Eq '<a [^>]*href="/sign-in"[^>]*>Sign in</a>' "$EV/home.html"
  ! grep -q '<input' "$EV/home.html" || { echo "the home page has a form field" >&2; exit 1; }
  footer() { grep -Eq '<a [^>]*href="/privacy"[^>]*>Privacy Policy</a>' "$1" && grep -Eq '<a [^>]*href="/terms"[^>]*>Terms of Service</a>' "$1" && grep -q "href=\"mailto:$mail\"" "$1"; }
  footer "$EV/home.html" || { echo "home footer is missing a link" >&2; exit 1; }
  curl -fs "$BASE/src/styles.css" > "$EV/styles.css.js"
  grep -q 'text-xl' "$EV/styles.css.js"
  # Public legal pages: no session, every section heading, the configured operator and email.
  curl -fs "$BASE/privacy" > "$EV/privacy.html"
  curl -fs "$BASE/terms" > "$EV/terms.html"
  [ "$(grep -o '<h2 ' "$EV/privacy.html" | wc -l | tr -d ' ')" = 11 ] || { echo "/privacy does not have 11 sections" >&2; exit 1; }
  [ "$(grep -o '<h2 ' "$EV/terms.html" | wc -l | tr -d ' ')" = 10 ] || { echo "/terms does not have 10 sections" >&2; exit 1; }
  grep -q "$op" "$EV/privacy.html"
  grep -q "$op" "$EV/terms.html"
  grep -q "href=\"mailto:$mail\"" "$EV/privacy.html"
  grep -q 'laws of the State of Illinois' "$EV/terms.html"
  # Footer on each auth page, agreement line on sign-up.
  for page in sign-in sign-up forgot-password "reset-password?token=x"; do
    curl -fs "$BASE/$page" > "$EV/home-auth.html"
    footer "$EV/home-auth.html" || { echo "$page has no footer links" >&2; exit 1; }
  done
  curl -fs "$BASE/sign-up" | sed 's/<!-- -->//g' | grep -q 'By signing up, you agree to the <a [^>]*href="/terms"'
  # Screenshots: 390 and 1280 wide, light and dark, full page (the script also fails on sideways scroll).
  node "$ROOT/.claude/skills/verify/scripts/shots.cjs" "$BASE" "$EV" home "" privacy terms sign-up
  [ "$(ls "$EV"/home-*-*-*.png | wc -l | tr -d ' ')" -ge 16 ] || { echo "fewer than 16 screenshots" >&2; exit 1; }
  echo "PASS home: signed-out / is the home page (title, sentence, Sign up and Sign in links, no form, footer), /privacy has 11 sections and /terms 10 with the configured operator and email, the four auth pages have the footer, sign-up has the agreement line, Tailwind compiled; 16 screenshots $EV/home-*.png" ;;
workflow)
  curl -fs -XPOST "$BASE/__dev/workflows" -d '{}' | tee "$EV/workflow-create.json" > /dev/null
  id="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["id"])' "$EV/workflow-create.json")"
  for _ in $(seq 1 20); do
    curl -fs "$BASE/__dev/workflows/$id" > "$EV/workflow-status.json"
    grep -q '"status":"complete"' "$EV/workflow-status.json" && { echo "PASS workflow $id complete"; exit 0; }
    sleep 1
  done
  echo "FAIL workflow $id not complete: $(cat "$EV/workflow-status.json")" >&2; exit 1 ;;
jobs)
  id="verify-job-$(date +%s)-$RANDOM"
  code() { curl -s -o "$2" -w '%{http_code}' -X"$1" "$BASE/__dev/workflows${3:+/$3}" ${4:+-d "$4"}; }
  [ "$(code POST "$EV/jobs-start.json" "" "{\"id\":\"$id\",\"runInSeconds\":120}")" = 200 ]
  [ "$(code POST "$EV/jobs-dup.json" "" "{\"id\":\"$id\"}")" = 409 ]
  grep -q already_exists "$EV/jobs-dup.json"
  [ "$(code POST "$EV/jobs-badid.json" "" '{"id":"bad id"}')" = 400 ]
  code GET "$EV/jobs-sleeping.json" "$id" >/dev/null
  grep -Eq '"status":"(running|sleeping)"' "$EV/jobs-sleeping.json"
  code DELETE "$EV/jobs-cancel.json" "$id" >/dev/null
  grep -q '"status":"terminated"' "$EV/jobs-cancel.json"
  code GET "$EV/jobs-missing.json" "never-created-$RANDOM" >/dev/null
  grep -q '"status":"not_found"' "$EV/jobs-missing.json"
  grep -q "\"jobId\":\"$id\"" "$EV/dev-server.log"
  echo "PASS jobs: $id started with runAt, duplicate id 409, bad id 400, sleeping status, cancel -> terminated, unknown id not_found, job id in logs" ;;
db)
  curl -fs "$BASE/__dev/db" | tee "$EV/db-query.json" | grep -q '"one":1'
  grep -q 'PostgreSQL 17' "$EV/db-query.json"
  hdr="$(curl -fs -D - -o /dev/null "$BASE/")"
  rid="$(printf '%s' "$hdr" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-request-id"{print $2}')"
  [ -n "$rid" ]
  sleep 1
  [ "$(grep -c "\"requestId\":\"$rid\"" "$EV/dev-server.log")" = 1 ]
  grep "\"requestId\":\"$rid\"" "$EV/dev-server.log" > "$EV/request-log-line.json"
  echo "PASS db: Postgres 17 queried through getDb(); one JSON log line for request $rid" ;;
signup)
  email="verify-$(date +%s)-$RANDOM@example.test"
  body="{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"$email\"}"
  curl -s -D "$EV/signup-headers.txt" -o "$EV/signup-ok.json" -w '%{http_code}' -XPOST "$BASE/api/auth/sign-up/email" \
    -H 'content-type: application/json' -H "origin: $BASE" -d "$body" > "$EV/signup-ok.status"
  [ "$(cat "$EV/signup-ok.status")" = 200 ]
  grep -qi 'set-cookie: .*session_token' "$EV/signup-headers.txt"
  sql="SELECT (SELECT count(*) FROM workspace w WHERE w.owner_user_id = u.id) AS workspaces, (SELECT count(*) FROM profile p JOIN workspace w ON w.id = p.workspace_id WHERE w.owner_user_id = u.id AND p.name = 'My content' AND p.color = 'emerald') AS profiles FROM \"user\" u WHERE u.email = '$email'"
  (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$sql") | tee "$EV/signup-db.txt" | grep -qx '1,1'
  code="$(curl -s -o "$EV/signup-dup.json" -w '%{http_code}' -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" -d "$body")"
  [ "$code" = 422 ]
  echo "PASS signup: $email signed in, 1 workspace and 1 emerald profile; duplicate rejected with 422" ;;
signin)
  email="verify-$(date +%s)-$RANDOM@example.test"
  pw="correct horse battery"
  post() { curl -s -D "$2" -o "$3" -w '%{http_code}' -XPOST "$BASE/api/auth/$1" -H 'content-type: application/json' -H "origin: $BASE" ${5:+-H "cookie: $5"} -d "$4"; }
  [ "$(post sign-up/email "$EV/signin-up-headers.txt" "$EV/signin-up.json" "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}")" = 200 ]
  [ "$(post sign-in/email "$EV/signin-headers.txt" "$EV/signin-ok.json" "{\"email\":\"$email\",\"password\":\"$pw\"}")" = 200 ]
  grep -qi 'set-cookie: .*session_token.*max-age=' "$EV/signin-headers.txt"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/signin-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r')"
  [ "$(post sign-in/email "$EV/signin-badpw-headers.txt" "$EV/signin-badpw.json" "{\"email\":\"$email\",\"password\":\"wrong password here\"}")" = 401 ]
  [ "$(post sign-in/email "$EV/signin-noemail-headers.txt" "$EV/signin-noemail.json" "{\"email\":\"nobody-$RANDOM@example.test\",\"password\":\"$pw\"}")" = 401 ]
  cmp "$EV/signin-badpw.json" "$EV/signin-noemail.json"
  out="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$BASE/queue")"
  [ "$out" = "307 $BASE/sign-in?redirect=%2Fqueue" ] || { echo "signed-out /queue gave: $out" >&2; exit 1; }
  curl -fs -H "cookie: $cookie" "$BASE/queue" > "$EV/signin-queue.html"
  grep -q "$email" "$EV/signin-queue.html"
  [ "$(post sign-out "$EV/signout-headers.txt" "$EV/signout.json" '{}' "$cookie")" = 200 ]
  out="$(curl -s -o /dev/null -w '%{http_code}' -H "cookie: $cookie" "$BASE/queue")"
  [ "$out" = 307 ]
  echo "PASS signin: $email signed in with a Max-Age cookie, wrong email and wrong password identical 401, /queue redirects signed out, sign-out ends the session" ;;
shell)
  email="verify-$(date +%s)-$RANDOM@example.test"
  curl -s -D "$EV/shell-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/shell-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r')"
  out="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "cookie: $cookie" "$BASE/")"
  [ "$out" = "307 $BASE/channels" ] || { echo "signed-in / gave: $out" >&2; exit 1; }
  for pair in "channels|No channels yet" "queue|Nothing scheduled" "media|No videos yet" "insights|No insights yet" "settings|Settings"; do
    area="${pair%%|*}"; text="${pair#*|}"
    curl -fs -H "cookie: $cookie" "$BASE/$area" > "$EV/shell-$area.html"
    grep -q "$text" "$EV/shell-$area.html"
    grep -q 'aria-label="Main"' "$EV/shell-$area.html"
    grep -q "$email" "$EV/shell-$area.html"
  done
  grep -q 'aria-current="page"' "$EV/shell-queue.html"
  echo "PASS shell: / redirects to /channels, four areas show their empty state with the Main nav, aria-current and the account email, /settings renders" ;;
settings)
  email="verify-$(date +%s)-$RANDOM@example.test"
  curl -s -D "$EV/settings-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/settings-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r')"
  curl -fs -H "cookie: $cookie" "$BASE/settings" > "$EV/settings.html"
  grep -q 'Appearance' "$EV/settings.html"
  grep -q 'role="switch"' "$EV/settings.html"
  grep -q 'Reset password' "$EV/settings.html"
  grep -q 'Sign out' "$EV/settings.html"
  grep -q "$email" "$EV/settings.html"
  for page in sign-in sign-up forgot-password "reset-password?token=x"; do
    curl -fs "$BASE/$page" > "$EV/settings-theme.html"
    grep -q 'prefers-color-scheme: dark' "$EV/settings-theme.html"
    grep -q 'role="switch"' "$EV/settings-theme.html"
  done
  echo "PASS settings: /settings shows Appearance with the dark mode switch and Account with the email, Reset password and Sign out; the four signed-out pages carry the head theme script and the switch" ;;
profiles)
  email="verify-$(date +%s)-$RANDOM@example.test"
  curl -s -D "$EV/profiles-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/profiles-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r')"
  curl -fs -H "cookie: $cookie" "$BASE/channels" > "$EV/profiles-all.html"
  grep -q 'aria-label="Show profile"' "$EV/profiles-all.html"
  grep -q 'All profiles' "$EV/profiles-all.html"
  grep -q 'My content' "$EV/profiles-all.html"
  grep -q 'bg-emerald-500' "$EV/profiles-all.html"
  id="$(grep -o 'profile=[0-9a-f-]\{36\}' "$EV/profiles-all.html" | head -1 | sed 's/profile=//')"
  [ -n "$id" ] || { echo "no profile id in the list links" >&2; exit 1; }
  curl -fs -H "cookie: $cookie" "$BASE/queue?profile=$id" > "$EV/profiles-selected.html"
  grep -q "href=\"/media?profile=$id\"" "$EV/profiles-selected.html"
  grep -q 'aria-current="true"' "$EV/profiles-selected.html"
  out="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "cookie: $cookie" "$BASE/queue?profile=00000000-0000-4000-8000-000000000000")"
  [ "$out" = "307 $BASE/queue" ] || { echo "foreign profile gave: $out" >&2; exit 1; }
  echo "PASS profiles: list shows All profiles and My content with an emerald dot, the selected profile carries into nav links, an unknown profile id redirects to the plain page" ;;
reset)
  email="verify-$(date +%s)-$RANDOM@example.test"
  pw="correct horse battery"; newpw="a brand new password"
  ip="10.$((RANDOM % 256)).$((RANDOM % 256)).$((RANDOM % 256))"
  post() { curl -s -D "$2" -o "$3" -w '%{http_code}' -XPOST "$BASE/api/auth/$1" -H 'content-type: application/json' -H "origin: $BASE" -H "CF-Connecting-IP: $ip" -d "$4"; }
  [ "$(post sign-up/email "$EV/reset-up-headers.txt" "$EV/reset-up.json" "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}")" = 200 ]
  curl -fs "$BASE/sign-in" | grep -q 'Forgot password?'
  curl -fs "$BASE/forgot-password" | grep -q 'Reset your password'
  [ "$(post request-password-reset "$EV/reset-req-headers.txt" "$EV/reset-req.json" "{\"email\":\"$email\",\"redirectTo\":\"/reset-password\"}")" = 200 ]
  [ "$(post request-password-reset "$EV/reset-unknown-headers.txt" "$EV/reset-unknown.json" "{\"email\":\"nobody-$RANDOM@example.test\",\"redirectTo\":\"/reset-password\"}")" = 200 ]
  cmp "$EV/reset-req.json" "$EV/reset-unknown.json"
  curl -fs "$BASE/__dev/mail?to=$email" > "$EV/reset-mail.json"
  link="$(python3 -c 'import json,re,sys;m=json.load(open(sys.argv[1]));assert len(m)==1;print(re.search(r"https?://\S+",m[0]["body"]).group(0))' "$EV/reset-mail.json")"
  case "$link" in "$BASE/api/auth/reset-password/"*) ;; *) echo "link not on $BASE: $link" >&2; exit 1 ;; esac
  grep -q "$link" "$EV/dev-server.log"
  loc="$(curl -s -o /dev/null -w '%{redirect_url}' "$link")"
  case "$loc" in "$BASE/reset-password?token="*) ;; *) echo "bad redirect: $loc" >&2; exit 1 ;; esac
  token="${loc#*token=}"
  curl -fs "$loc" | grep -q 'Choose a new password'
  [ "$(post reset-password "$EV/reset-do-headers.txt" "$EV/reset-do.json" "{\"newPassword\":\"$newpw\",\"token\":\"$token\"}")" = 200 ]
  [ "$(post sign-in/email "$EV/reset-in-headers.txt" "$EV/reset-in.json" "{\"email\":\"$email\",\"password\":\"$newpw\"}")" = 200 ]
  [ "$(post sign-in/email "$EV/reset-old-headers.txt" "$EV/reset-old.json" "{\"email\":\"$email\",\"password\":\"$pw\"}")" = 401 ]
  [ "$(post reset-password "$EV/reset-again-headers.txt" "$EV/reset-again.json" "{\"newPassword\":\"another new password\",\"token\":\"$token\"}")" = 400 ]
  grep -q INVALID_TOKEN "$EV/reset-again.json"
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/__dev/mail")" = 200 ]
  echo "PASS reset: link on $BASE printed in the dev log and recorded, new password set once and works, old password 401, reuse 400 INVALID_TOKEN, unknown email gets the same 200 as a known one" ;;
deletion)
  email="verify-$(date +%s)-$RANDOM@example.test"
  post() { curl -s -D "$2" -o "$3" -w '%{http_code}' -XPOST "$BASE/api/auth/$1" -H 'content-type: application/json' -H "origin: $BASE" -d "$4"; }
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1"); }
  [ "$(post sign-up/email "$EV/deletion-up-headers.txt" "$EV/deletion-up.json" "{\"email\":\"$email\",\"password\":\"correct horse battery\",\"name\":\"$email\"}")" = 200 ]
  [ "$(post request-password-reset "$EV/deletion-reset-headers.txt" "$EV/deletion-reset.json" "{\"email\":\"$email\",\"redirectTo\":\"/reset-password\"}")" = 200 ]
  wid="$(psqlq "SELECT w.id FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email'")"
  counts="SELECT (SELECT count(*) FROM workspace WHERE id = '$wid'), (SELECT count(*) FROM \"user\" WHERE email = '$email'), (SELECT count(*) FROM session s JOIN \"user\" u ON u.id = s.\"userId\" WHERE u.email = '$email'), (SELECT count(*) FROM account a JOIN \"user\" u ON u.id = a.\"userId\" WHERE u.email = '$email'), (SELECT count(*) FROM verification v JOIN \"user\" u ON u.id = v.value WHERE v.identifier LIKE 'reset-password:%' AND u.email = '$email')"
  [ "$(psqlq "$counts")" = "1,1,1,1,1" ]
  psqlq "UPDATE workspace SET deletion_requested_at = now() WHERE id = '$wid'" > /dev/null
  (cd "$ROOT" && DEV_PORT="$PORT" pnpm -s account:delete-retry "$wid") | tee "$EV/deletion-retry.txt" | grep "retry-" > /dev/null
  for _ in $(seq 1 30); do [ "$(psqlq "SELECT count(*) FROM workspace WHERE id = '$wid'")" = 0 ] && break; sleep 1; done
  [ "$(psqlq "$counts")" = "0,0,0,0,0" ]
  bad="$wid"$'\nx\'; DROP TABLE t; --'
  rc=0; (cd "$ROOT" && scripts/account-delete-retry.sh "$bad") > /dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ]
  rc=0; (cd "$ROOT" && ACCOUNT_DELETE_TARGET=remote DIRECT_DATABASE_URL= scripts/account-delete-retry.sh "$wid") > /dev/null 2>&1 || rc=$?
  [ "$rc" = 1 ]
  (cd "$ROOT" && DEV_PORT="$PORT" pnpm -s account:delete-retry "$wid") | tee "$EV/deletion-gone.txt" | grep "Nothing started" > /dev/null
  echo "PASS deletion: $email had a session, an account row and a reset row; pnpm account:delete-retry removed workspace, user, session, account and reset rows; a second call did nothing; a newline-injection id is rejected (exit 2) and remote mode without DIRECT_DATABASE_URL exits 1" ;;
deletion-request)
  pw="correct horse battery"
  post() { curl -s -D "$2" -o "$3" -w '%{http_code}' -XPOST "$BASE/api/auth/$1" -H 'content-type: application/json' -H "origin: $BASE" -d "$4"; }
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1"); }
  fnid="$(curl -fs "$BASE/src/server/account-deletion.ts" | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//')"
  [ -n "$fnid" ]
  call() { curl -s -o "$EV/$1.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$fnid" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" ${4:+-H "cookie: $4"} -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"email\",\"password\"],\"v\":[{\"t\":1,\"s\":\"$2\"},{\"t\":1,\"s\":\"$3\"}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}"; }
  email="verify-$(date +%s)-$RANDOM@example.test"
  [ "$(post sign-up/email "$EV/delreq-up-headers.txt" "$EV/delreq-up.json" "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}")" = 200 ]
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/delreq-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r')"
  [ "$(call delreq-signed-out "$email" "$pw")" = 401 ]
  [ "$(call delreq-wrong-password "$email" "wrong password 1" "$cookie")" = 400 ]
  grep -q '"PASSWORD_INCORRECT"' "$EV/delreq-wrong-password.json"
  grep -q 'Password is incorrect.' "$EV/delreq-wrong-password.json"
  [ "$(call delreq-wrong-email "x-$email" "$pw" "$cookie")" = 400 ]
  grep -q '"EMAIL_MISMATCH"' "$EV/delreq-wrong-email.json"
  [ "$(psqlq "SELECT count(*) FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email' AND w.deletion_requested_at IS NULL")" = 1 ]
  [ "$(call delreq-ok "$email" "$pw" "$cookie")" = 200 ]
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "cookie: $cookie" "$BASE/api/auth/get-session")" = 200 ]
  [ "$(curl -s -H "cookie: $cookie" "$BASE/api/auth/get-session")" = null ]
  for _ in $(seq 1 30); do [ "$(psqlq "SELECT count(*) FROM \"user\" WHERE email = '$email'")" = 0 ] && break; sleep 1; done
  [ "$(psqlq "SELECT count(*) FROM \"user\" WHERE email = '$email'")" = 0 ]
  blocked="verify-$(date +%s)-$RANDOM@example.test"
  [ "$(post sign-up/email "$EV/delreq-b-headers.txt" "$EV/delreq-b.json" "{\"email\":\"$blocked\",\"password\":\"$pw\",\"name\":\"$blocked\"}")" = 200 ]
  psqlq "UPDATE workspace SET deletion_requested_at = now() WHERE owner_user_id = (SELECT id FROM \"user\" WHERE email = '$blocked')" > /dev/null
  [ "$(post sign-in/email "$EV/delreq-block-headers.txt" "$EV/delreq-block.json" "{\"email\":\"$blocked\",\"password\":\"$pw\"}")" = 403 ]
  grep -q 'ACCOUNT_DELETION_PENDING' "$EV/delreq-block.json"
  ! grep -qi 'set-cookie' "$EV/delreq-block-headers.txt"
  psqlq "DELETE FROM \"user\" WHERE email = '$blocked'" > /dev/null
  echo "PASS deletion-request: signed out 401, wrong password 400 PASSWORD_INCORRECT, wrong email 400 EMAIL_MISMATCH, right request 200 ends the session and the Workflow removes $email; sign-in for a workspace with a pending deletion gets 403 ACCOUNT_DELETION_PENDING and no cookie" ;;
ratelimit)
  left=$((60 - $(date +%S | sed 's/^0//')))
  [ "$left" -ge 10 ] || sleep $((left + 1))
  email="verify-$(date +%s)-$RANDOM@example.test"
  ip="10.$((RANDOM % 256)).$((RANDOM % 256)).$((RANDOM % 256))"
  attempt() { curl -s -o "$EV/ratelimit-$1.json" -w '%{http_code}' -XPOST "$BASE/api/auth/sign-in/email" -H 'content-type: application/json' -H "origin: $BASE" ${2:+-H "CF-Connecting-IP: $2"} -d "{\"email\":\"$email\",\"password\":\"wrong password 1\"}"; }
  for n in 1 2 3 4 5; do [ "$(attempt "$n" "$ip")" = 401 ]; done
  [ "$(attempt 6 "$ip")" = 429 ]
  grep -q 'Too many attempts. Try again in a minute.' "$EV/ratelimit-6.json"
  [ "$(attempt 7)" = 429 ]
  other="verify-$(date +%s)-$RANDOM@example.test"
  [ "$(curl -s -o "$EV/ratelimit-other.json" -w '%{http_code}' -XPOST "$BASE/api/auth/sign-in/email" -H 'content-type: application/json' -H "origin: $BASE" -H "CF-Connecting-IP: 10.$((RANDOM % 256)).$((RANDOM % 256)).$((RANDOM % 256))" -d "{\"email\":\"$other\",\"password\":\"wrong password 1\"}")" = 401 ]
  echo "PASS ratelimit: 6th sign-in for $email returned 429 with the message (with and without CF-Connecting-IP), another email from another IP still got 401" ;;
health)
  code() { curl -s -o "$2" -w '%{http_code}' "$BASE/health$1"; }
  [ "$(curl -s -o "$EV/health-before.json" -w '%{http_code}' -XPOST "$BASE/__dev/timers/nope")" = 404 ]
  grep -q unknown_timer "$EV/health-before.json"
  code "" "$EV/health-before.json" > "$EV/health-before.status"
  s="$(cat "$EV/health-before.status")"
  [ "$s" = 200 ] || { [ "$s" = 503 ] && grep -q '"jobs":"down"' "$EV/health-before.json"; }
  (cd "$ROOT" && DEV_PORT="$PORT" pnpm -s timer heartbeat) | tee "$EV/timer.json" | grep -q '"ran":true'
  [ "$(code "" "$EV/health-after.json")" = 200 ]
  grep -q '"jobs":"up"' "$EV/health-after.json"
  ! grep -q '"database"' "$EV/health-after.json"
  [ "$(code "?deep=1" "$EV/health-deep.json")" = 200 ]
  grep -q '"database":"up"' "$EV/health-deep.json"
  grep -q '"msg":"timer_ran".*"entryPoint":"dev_timer"' "$EV/dev-server.log"
  echo "PASS health: heartbeat timer fired via pnpm timer, /health 200 with jobs up and no database field, ?deep=1 database up, unknown timer 404 (before-state $s)" ;;
channels)
  pw="correct horse battery"
  email="verify-$(date +%s)-$RANDOM@example.test"
  handle="ada$RANDOM"
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1") || fail setup "psql failed (is COMPOSE_PROJECT_NAME set and Postgres running?)"; }
  fail() {
    echo "FAIL channels step $1: $2" >&2
    curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"refresh":"ok"}' || true
    exit 1
  }
  # signs in at the Fake vendor and returns the result code the callback redirects to; never prints the code or state
  connect() {
    local q="$1" loc ru st cb back
    loc="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$BASE/connect/fake/start?$q")"
    case "$loc" in "$BASE/__dev/fake-oauth/authorize?"*) ;; *) echo "start gave: ${loc%%\?*}"; return 1 ;; esac
    ru="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["redirect_uri"][0])' "$loc")"
    st="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["state"][0])' "$loc")"
    cb="$(curl -s -o /dev/null -w '%{redirect_url}' -XPOST "$loc" --data-urlencode "redirect_uri=$ru" --data-urlencode "state=$st" --data-urlencode "handle=$handle" --data-urlencode accounts=1 --data-urlencode "refreshDays=${REFRESH_DAYS:-}" --data-urlencode decision=allow)"
    case "$cb" in "$BASE/connect/fake/callback?"*) ;; *) echo "authorize gave: ${cb%%\?*}"; return 1 ;; esac
    back="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$cb")"
    case "$back" in "$BASE/channels?"*) ;; *) echo "callback gave: ${back%%\?*}"; return 1 ;; esac
    python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["result"][0])' "$back"
  }
  curl -s -D "$EV/channels-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/channels-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r' || true)"
  [ -n "$cookie" ] || fail setup "sign-up gave no session cookie (POST $BASE/api/auth/sign-up/email)"
  wid="$(psqlq "SELECT w.id FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email'")"
  pid="$(psqlq "SELECT id FROM profile WHERE workspace_id = '$wid'")"
  [ -n "$wid" ] && [ -n "$pid" ] || fail setup "no workspace or profile for $email"
  log0="$(wc -l < "$EV/dev-server.log")"

  r="$(connect "intent=connect&profile=$pid")" || fail channels-connect "$r (GET /connect/fake/start?intent=connect&profile=<id>)"
  [ "$r" = connected ] || fail channels-connect "result code was $r, expected connected"
  n="$(psqlq "SELECT count(*) FROM channel WHERE workspace_id = '$wid' AND platform = 'fake'")"
  [ "$n" = 1 ] || fail channels-connect "expected 1 channel row, found $n (SELECT count(*) FROM channel)"
  cid="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid'")"
  credid="$(psqlq "SELECT credential_id FROM channel WHERE id = '$cid'")"
  echo "PASS channels-connect: Fake @$handle connected through start, authorize and callback; result=connected, 1 channel row"

  if [ "${VERIFY_CHANNELS_BREAK:-}" = plaintext ]; then
    psqlq "UPDATE provider_credential SET secret = convert_to('{\"accessToken\":\"fake-at-seeded\"}', 'UTF8') WHERE id = '$credid'" > /dev/null
  fi
  bad="$(psqlq "SELECT (octet_length(secret) < 29 OR position(convert_to('fake-at-', 'UTF8') IN secret) > 0 OR position(convert_to('fake-rt-', 'UTF8') IN secret) > 0 OR position(convert_to('accessToken', 'UTF8') IN secret) > 0 OR get_byte(secret, 0) = 123) FROM provider_credential WHERE id = '$credid'")"
  [ "$bad" = f ] || fail channels-secret-encrypted "provider_credential.secret holds plaintext or is too short (SELECT ... FROM provider_credential WHERE id = $credid)"
  [ "$(psqlq "SELECT secret_key_id <> '' FROM provider_credential WHERE id = '$credid'")" = t ] || fail channels-secret-encrypted "secret_key_id is empty"
  echo "PASS channels-secret-encrypted: stored secret is an opaque blob (no token marker, not JSON) with a key id"

  use() { curl -s -o "$EV/channels-use-$1.json" -w '%{http_code}' -XPOST "$BASE/__dev/fake-platform/use" -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" -d "{\"channelId\":\"$cid\"}"; }
  [ "$(use ok)" = 200 ] || fail channels-use-token "POST /__dev/fake-platform/use did not answer 200"
  grep -qx '{"outcome":"ok"}' "$EV/channels-use-ok.json" || fail channels-use-token "outcome was not ok"
  ! grep -q 'fake-[ar]t-' "$EV/channels-use-ok.json" || fail channels-use-token "the use route returned a token"
  echo "PASS channels-use-token: POST /__dev/fake-platform/use on the channel answered outcome ok"

  fz() { curl -s -o /dev/null -w '%{http_code}' -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d "$1"; }
  [ "$(fz "{\"refresh\":\"reconnect\",\"expireAccess\":\"$credid\"}")" = 200 ] || fail channels-reconnect "POST /__dev/fake-platform/faults refused"
  [ "$(use broken)" = 200 ] || fail channels-reconnect "use route did not answer 200 after the fault"
  grep -qx '{"outcome":"ReconnectNeededError"}' "$EV/channels-use-broken.json" || fail channels-reconnect "outcome after the fault was not ReconnectNeededError"
  [ "$(psqlq "SELECT status FROM provider_credential WHERE id = '$credid'")" = reconnect_needed ] || fail channels-reconnect "credential status is not reconnect_needed"
  curl -fs -o "$EV/channels-page.html" -H "cookie: $cookie" "$BASE/channels" && grep -q 'Reconnect needed' "$EV/channels-page.html" || fail channels-reconnect "the Channels page does not show Reconnect needed"
  r="$(connect "intent=reconnect&channel=$cid")" || fail channels-reconnect "$r (GET /connect/fake/start?intent=reconnect&channel=<id>)"
  [ "$r" = reconnected ] || fail channels-reconnect "result code was $r, expected reconnected"
  [ "$(psqlq "SELECT status FROM provider_credential WHERE id = '$credid'")" = active ] || fail channels-reconnect "credential is not active after the reconnect"
  echo "PASS channels-reconnect: refresh=reconnect fault and expired access gave ReconnectNeededError and status reconnect_needed; the page said so; reconnect as the same handle gave reconnected and status active"

  upid="$(curl -fs "$BASE/src/server/channels.ts" | grep '^export const updateChannel' | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true)"
  [ -n "$upid" ] || fail channels-move "no updateChannel server function id in $BASE/src/server/channels.ts"
  update() {
    curl -s -o "$EV/channels-move-$1.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$upid" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
      -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"channelId\",\"profileId\"],\"v\":[{\"t\":1,\"s\":\"$cid\"},{\"t\":1,\"s\":\"$2\"}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}"
  }
  tid="$(psqlq "INSERT INTO profile (workspace_id, name, color) VALUES ('$wid', 'Tech', 'sky') RETURNING id" | head -1)"
  [ -n "$tid" ] || fail channels-move "could not create the Tech profile"
  [ "$(update foreign 00000000-0000-4000-8000-000000000000)" = 404 ] || fail channels-move "updateChannel with an unknown profile id did not answer 404"
  [ "$(psqlq "SELECT profile_id FROM channel WHERE id = '$cid'")" = "$pid" ] || fail channels-move "the rejected move changed the channel"
  [ "$(update ok "$tid")" = 200 ] || fail channels-move "POST /_serverFn/<updateChannel> answered other than 200 for a profile of the workspace"
  [ "$(psqlq "SELECT profile_id FROM channel WHERE id = '$cid'")" = "$tid" ] || fail channels-move "the channel is not in the Tech profile (SELECT profile_id FROM channel)"
  curl -fs -o "$EV/channels-move-page.html" -H "cookie: $cookie" "$BASE/channels?profile=$tid" && grep -q "@$handle" "$EV/channels-move-page.html" || fail channels-move "the Tech group on /channels does not show @$handle"
  echo "PASS channels-move: updateChannel refused an unknown profile (404, row unchanged), then moved the channel into Tech (profile_id changed, the page shows it there)"

  fnid="$(curl -fs "$BASE/src/server/channels.ts" | grep '^export const disconnectChannel' | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true)"
  [ -n "$fnid" ] || fail channels-disconnect "no disconnectChannel server function id in $BASE/src/server/channels.ts"
  if [ "${VERIFY_CHANNELS_BREAK:-}" = norevoke ]; then
    psqlq "DELETE FROM channel WHERE id = '$cid'" > /dev/null
    code=200
  else
    code="$(curl -s -o "$EV/channels-disconnect.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$fnid" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
      -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"channelId\"],\"v\":[{\"t\":1,\"s\":\"$cid\"}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}")"
  fi
  [ "$code" = 200 ] || fail channels-disconnect "POST /_serverFn/<disconnectChannel> answered $code"
  [ "$(psqlq "SELECT count(*) FROM channel WHERE id = '$cid'")" = 0 ] || fail channels-disconnect "the channel row is still there"
  echo "PASS channels-disconnect: the disconnectChannel server function removed the channel row"

  seen=""
  for _ in $(seq 1 40); do
    curl -fs "$BASE/__dev/fake-platform/calls?credentialId=$credid" > "$EV/channels-calls.json"
    python3 -c 'import json,sys;sys.exit(0 if any(c["call"]=="revoke" for c in json.load(open(sys.argv[1]))["calls"]) else 1)' "$EV/channels-calls.json" && { seen=1; break; }
    sleep 1
  done
  [ -n "$seen" ] || fail channels-fake-calls "GET /__dev/fake-platform/calls?credentialId=$credid lists no revoke after 40s"
  python3 -c 'import json,sys;print(" ".join(c["call"] for c in json.load(open(sys.argv[1]))["calls"]))' "$EV/channels-calls.json" > "$EV/channels-calls.txt"
  echo "PASS channels-fake-calls: calls for the credential: $(cat "$EV/channels-calls.txt") (revoke present)"

  # Buffer: the dev-only Fake Buffer adapter, with two organizations, then one Buffer channel
  bh="buf$RANDOM"
  cfn="$(curl -fs "$BASE/src/server/channels.ts" | grep '^export const chooseAccounts' | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true)"
  [ -n "$cfn" ] || fail channels-buffer "no chooseAccounts server function id in $BASE/src/server/channels.ts"
  choose() {
    curl -s -o "$EV/channels-buffer-choose-$1.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$cfn" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
      -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"choiceId\",\"vendorChannelIds\"],\"v\":[{\"t\":1,\"s\":\"$2\"},{\"t\":9,\"i\":3,\"a\":[{\"t\":1,\"s\":\"$3\"}],\"o\":0}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}"
  }
  bstart="$BASE/connect/buffer/start?intent=connect_buffer&profile=$pid&platform=fake"
  loc="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$bstart")"
  case "$loc" in "$BASE/__dev/fake-oauth/authorize?"*) ;; *) fail channels-buffer "buffer start gave: ${loc%%\?*} (GET /connect/buffer/start?intent=connect_buffer)" ;; esac
  ru="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["redirect_uri"][0])' "$loc")"
  st="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["state"][0])' "$loc")"
  cb="$(curl -s -o /dev/null -w '%{redirect_url}' -XPOST "$loc" --data-urlencode "redirect_uri=$ru" --data-urlencode "state=$st" --data-urlencode "handle=$bh" --data-urlencode accounts=2 --data-urlencode decision=allow)"
  case "$cb" in "$BASE/connect/buffer/callback?"*) ;; *) fail channels-buffer "buffer authorize gave: ${cb%%\?*}" ;; esac
  back="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$cb")"
  case "$back" in "$BASE/channels?choice="*) ;; *) fail channels-buffer "buffer callback gave: ${back%%\?*}, expected /channels?choice=<id> for the organization step" ;; esac
  orgchoice="${back##*choice=}"
  [ "$(psqlq "SELECT count(*) FROM channel WHERE workspace_id = '$wid'")" = 0 ] || fail channels-buffer "a channel exists before the organization and channel were picked"
  bcred="$(psqlq "SELECT id FROM provider_credential WHERE workspace_id = '$wid' AND provider = 'buffer'")"
  [ -n "$bcred" ] || fail channels-buffer "no Buffer credential row after the callback"
  bad="$(psqlq "SELECT (octet_length(secret) < 29 OR position(convert_to('fake-at-', 'UTF8') IN secret) > 0 OR position(convert_to('organizationId', 'UTF8') IN secret) > 0 OR get_byte(secret, 0) = 123) FROM provider_credential WHERE id = '$bcred'")"
  [ "$bad" = f ] || fail channels-buffer "the Buffer credential secret holds plaintext"
  [ "$(choose foreign "00000000-0000-4000-8000-000000000000" "$bh-org-2")" = 404 ] || fail channels-buffer "chooseAccounts with an unknown choice id did not answer 404"
  [ "$(choose channel "$orgchoice" "fake-buffer-channel-$bh")" = 400 ] || fail channels-buffer "chooseAccounts accepted a channel before an organization was chosen (expected 400)"
  [ "$(choose org "$orgchoice" "$bh-org-2")" = 200 ] || fail channels-buffer "chooseAccounts for the organization did not answer 200"
  chid="$(psqlq "SELECT id FROM account_choice WHERE workspace_id = '$wid' ORDER BY created_at DESC LIMIT 1")"
  [ "$(psqlq "SELECT candidates->0->>'externalAccountId' FROM account_choice WHERE id = '$chid'")" = "$bh-o2-1" ] || fail channels-buffer "the new choice does not list the channels of organization 2 (expected $bh-o2-1 first)"
  [ "$(choose channels "$chid" "fake-buffer-channel-$bh-o2-1")" = 200 ] || fail channels-buffer "chooseAccounts for the Buffer channel did not answer 200"
  [ "$(psqlq "SELECT publish_via || ',' || external_account_id || ',' || vendor_channel_id FROM channel WHERE workspace_id = '$wid'")" = "buffer,$bh-o2-1,fake-buffer-channel-$bh-o2-1" ] || fail channels-buffer "channel row is not publish_via buffer with the serviceId and Buffer channel id"
  [ "$(psqlq "SELECT plan_limits->>'channels' FROM provider_credential WHERE id = '$bcred' AND plan_limits_at IS NOT NULL")" = 3 ] || fail channels-buffer "plan_limits (3) and plan_limits_at are not cached on the credential row"
  curl -fs -o "$EV/channels-buffer-page.html" -H "cookie: $cookie" "$BASE/channels" || fail channels-buffer "GET /channels failed"
  sed 's/<!-- -->//g' "$EV/channels-buffer-page.html" | grep -q 'Buffer:.*1 of 3.*channels used' || fail channels-buffer "the Channels page header does not say Buffer: 1 of 3 channels used"
  loc="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$bstart")"
  case "$loc" in "$BASE/channels?choice="*) ;; *) fail channels-buffer "with an active Buffer credential the start still gave: ${loc%%\?*}, expected /channels?choice=<id> (no sign-in)" ;; esac
  echo "PASS channels-buffer: Fake Buffer sign-in with 2 organizations gave the organization step, a channel before the organization was refused (400), organization 2 saved, the Buffer channel has publish_via buffer with the serviceId, plan limit cached (3), header says Buffer: 1 of 3, a second Through Buffer skipped the sign-in"

  # publish method: the Buffer channel switches back to the platform API only through the platform sign-in, as the same account
  mcid="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid' AND publish_via = 'buffer'")"
  [ -n "$mcid" ] || fail channels-method "no Buffer channel to switch"
  mrow() { psqlq "SELECT publish_via || ',' || vendor_channel_id FROM channel WHERE id = '$mcid'"; }
  handle="eve$RANDOM"
  r="$(connect "intent=switch_to_api&channel=$mcid")" || fail channels-method "$r (GET /connect/fake/start?intent=switch_to_api&channel=<id>)"
  [ "$r" = wrong_account ] || fail channels-method "a sign-in as another account gave $r, expected wrong_account"
  [ "$(mrow)" = "buffer,fake-buffer-channel-$bh-o2-1" ] || fail channels-method "a wrong-account sign-in changed the channel row"
  handle="$bh-o2-1"
  r="$(connect "intent=switch_to_api&channel=$mcid")" || fail channels-method "$r (GET /connect/fake/start?intent=switch_to_api&channel=<id>)"
  [ "$r" = switched_to_api ] || fail channels-method "the sign-in as the channel's own account gave $r, expected switched_to_api"
  [ "$(mrow)" = "api,fake-channel-$bh-o2-1" ] || fail channels-method "the channel is not publish_via api with the platform channel id"
  [ "$(psqlq "SELECT pc.provider FROM channel c JOIN provider_credential pc ON pc.id = c.credential_id WHERE c.id = '$mcid'")" = fake ] || fail channels-method "the channel does not use the Fake credential"
  gone=""
  for _ in $(seq 1 40); do
    [ "$(psqlq "SELECT count(*) FROM provider_credential WHERE id = '$bcred'")" = 0 ] && { gone=1; break; }
    sleep 1
  done
  [ -n "$gone" ] || fail channels-method "the Buffer credential no channel uses was not released within 40s (credential-release job)"
  mup() {
    curl -s -o "$EV/channels-method-$1.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$upid" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
      -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"channelId\",\"publishVia\",\"bufferChannelId\"],\"v\":[{\"t\":1,\"s\":\"$mcid\"},{\"t\":1,\"s\":\"buffer\"},{\"t\":1,\"s\":\"fake-buffer-channel-$bh-o2-1\"}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}"
  }
  [ "$(mup back)" = 404 ] || fail channels-method "updateChannel to Buffer without a Buffer credential did not answer 404"
  [ "$(mrow)" = "api,fake-channel-$bh-o2-1" ] || fail channels-method "the refused switch to Buffer changed the channel"
  echo "PASS channels-method: switch_to_api as another account gave wrong_account and changed nothing; as the channel's own account it gave switched_to_api (publish_via api, platform channel id, Fake credential), the unused Buffer credential was released, and updateChannel to Buffer with no Buffer credential answered 404 with the row unchanged"

  # a connected Fake account whose refresh token ends in 10 days has a credential-expiry check 3 days away; an end 3 days away shows the banner line
  eh="exp$RANDOM"
  r="$(handle="$eh" REFRESH_DAYS=10 connect "intent=connect&profile=$pid")" || fail channels-expiry "$r (GET /connect/fake/start?intent=connect&profile=<id>)"
  [ "$r" = connected ] || fail channels-expiry "result code was $r, expected connected"
  ecred="$(psqlq "SELECT pc.id FROM provider_credential pc WHERE pc.workspace_id = '$wid' AND pc.external_account_id = '$eh'")"
  [ -n "$ecred" ] || fail channels-expiry "no credential row for $eh"
  eversion="$(psqlq "SELECT version FROM provider_credential WHERE id = '$ecred'")"
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/channels-expiry-log.txt"
  grep -q "\"msg\":\"job_started\".*\"jobId\":\"credential-expiry-$ecred-v$eversion\"" "$EV/channels-expiry-log.txt" || fail channels-expiry "no job_started line for credential-expiry-$ecred-v$eversion in the dev server log"
  curl -fs -o "$EV/channels-expiry-before.html" -H "cookie: $cookie" "$BASE/channels" || fail channels-expiry "GET /channels failed"
  ! grep -q 'sign-in expires on' "$EV/channels-expiry-before.html" || fail channels-expiry "the banner shows an expiry line while the sign-in ends in 10 days"
  psqlq "UPDATE provider_credential SET refresh_expires_at = now() + interval '3 days' WHERE id = '$ecred'" > /dev/null
  curl -fs -o "$EV/channels-expiry-page.html" -H "cookie: $cookie" "$BASE/channels" || fail channels-expiry "GET /channels failed"
  sed 's/<!-- -->//g' "$EV/channels-expiry-page.html" | grep -Eiq "@$eh: sign-in expires on <time datetime=\"[^\"]+\">[^<]+</time>\. " || fail channels-expiry "the Channels banner does not say '@$eh: sign-in expires on <date>' (refresh_expires_at is 3 days ahead)"
  echo "PASS channels-expiry: connecting with a refresh token that ends in 10 days started credential-expiry-<credential>-v$eversion and showed no banner line; with the end set 3 days ahead the banner says sign-in expires on <date>"

  # account deletion: the confirmation counts the connected accounts, and the AccountDeletion Workflow revokes each credential
  sfn="$(curl -fs "$BASE/src/server/account-deletion.ts" | grep '^export const getAccountDeletionSummary' | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true)"
  rfn="$(curl -fs "$BASE/src/server/account-deletion.ts" | grep '^export const requestAccountDeletion' | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true)"
  [ -n "$sfn" ] && [ -n "$rfn" ] || fail channels-deletion "no getAccountDeletionSummary or requestAccountDeletion server function id in $BASE/src/server/account-deletion.ts"
  nch="$(psqlq "SELECT count(*) FROM channel WHERE workspace_id = '$wid'")"
  [ "$nch" -ge 2 ] || fail channels-deletion "expected 2 or more channels before the deletion, found $nch"
  credlist="$(psqlq "SELECT id FROM provider_credential WHERE workspace_id = '$wid'")"
  curl -s -o "$EV/channels-deletion-summary.json" -H 'x-tsr-serverFn: true' -H "cookie: $cookie" -H "origin: $BASE" "$BASE/_serverFn/$sfn" || fail channels-deletion "GET /_serverFn/<getAccountDeletionSummary> failed"
  want="$nch connected accounts are disconnected, and our access to each one is removed."
  [ "${VERIFY_CHANNELS_BREAK:-}" = deletiontext ] && want="$want."
  grep -qF "$want" "$EV/channels-deletion-summary.json" || fail channels-deletion "the deletion summary does not say: $want (see $EV/channels-deletion-summary.json)"
  ! grep -q 'have no way for us to remove our access' "$EV/channels-deletion-summary.json" || fail channels-deletion "the summary has the no-revoke line although only Fake accounts are connected"
  [ "$(curl -s -o "$EV/channels-deletion-request.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$rfn" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
    -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[{\"t\":10,\"i\":1,\"p\":{\"k\":[\"email\",\"password\"],\"v\":[{\"t\":1,\"s\":\"$email\"},{\"t\":1,\"s\":\"$pw\"}]},\"o\":0},{\"t\":10,\"i\":2,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}")" = 200 ] || fail channels-deletion "requestAccountDeletion did not answer 200"
  for _ in $(seq 1 60); do [ "$(psqlq "SELECT count(*) FROM workspace WHERE id = '$wid'")" = 0 ] && break; sleep 1; done
  [ "$(psqlq "SELECT count(*) FROM workspace WHERE id = '$wid'")" = 0 ] || fail channels-deletion "the workspace is still there 60s after the request (the AccountDeletion Workflow did not finish)"
  for c in $credlist; do
    curl -fs "$BASE/__dev/fake-platform/calls?credentialId=$c" > "$EV/channels-deletion-calls.json" || fail channels-deletion "GET /__dev/fake-platform/calls?credentialId=$c failed"
    python3 -c 'import json,sys;sys.exit(0 if any(x["call"]=="revoke" for x in json.load(open(sys.argv[1]))["calls"]) else 1)' "$EV/channels-deletion-calls.json" || fail channels-deletion "no revoke call for credential $c at /__dev/fake-platform/calls"
  done
  echo "PASS channels-deletion: the confirmation said \"$want\" with no no-revoke line; after the request the Workflow removed the workspace and the Fake calls list a revoke for each of the $(echo "$credlist" | wc -l | tr -d ' ') credentials"

  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/channels-log.txt"
  ! grep -Eq 'fake-[ar]t-|"accessToken"|"refreshToken"|code_verifier' "$EV/channels-log.txt" || fail channels-logs "a token, verifier or secret field appears in the dev server log"
  for ev in channel_created credential_reconnect_needed channel_changed channel_disconnected organization_selected revoke_succeeded; do
    grep -q "\"msg\":\"$ev\"" "$EV/channels-log.txt" || fail channels-logs "no $ev line in the dev server log"
  done
  echo "PASS channels-logs: channel_created, credential_reconnect_needed, channel_changed, channel_disconnected, organization_selected and revoke_succeeded logged; no token in the log"
  echo "PASS channels" ;;
media)
  pw="correct horse battery"
  email="verify-$(date +%s)-$RANDOM@example.test"
  fail() {
    echo "FAIL media step $1: $2" >&2
    exit 1
  }
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1") || fail setup "psql failed (is COMPOSE_PROJECT_NAME set and Postgres running?)"; }
  fnid() { curl -fs "$BASE/src/server/media.ts" | grep "^export const $1 " | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true; }
  # a server function call; $1 = function id, $2 = the data object as a serialized body fragment, prints the HTTP code and leaves the body in $EV/media-fn.json
  call() {
    curl -s -o "$EV/media-fn.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$1" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" \
      -d "{\"t\":{\"t\":10,\"i\":0,\"p\":{\"k\":[\"data\",\"context\"],\"v\":[$2,{\"t\":10,\"i\":9,\"p\":{\"k\":[],\"v\":[]},\"o\":0}]},\"o\":0},\"f\":127,\"m\":[]}"
  }
  putpart() { curl -s -XPUT "$BASE/files/uploads/$1/parts/$2" -H "origin: $BASE" -H "cookie: $cookie" --data-binary "@$3" | python3 -c 'import json,sys;print(json.load(sys.stdin)["etag"])'; }
  # begin, parts from file $2 (split in 16 MiB parts), complete; prints the video id; $1 = file name
  upload() {
    local file="$2" size n=0 vid parts="" etag f
    size="$(wc -c < "$file" | tr -d ' ')"
    [ "$(call "$bid" "{\"t\":10,\"i\":1,\"p\":{\"k\":[\"profileId\",\"fileName\",\"sizeBytes\"],\"v\":[{\"t\":1,\"s\":\"$pid\"},{\"t\":1,\"s\":\"$1\"},{\"t\":0,\"s\":$size}]},\"o\":0}")" = 200 ] || { echo "beginUpload did not answer 200"; return 1; }
    vid="$(grep -o '"s":"[0-9a-f-]\{36\}"' "$EV/media-fn.json" | head -1 | sed 's/"s":"//; s/"//')"
    [ -n "$vid" ] || { echo "beginUpload gave no video id"; return 1; }
    rm -f "$EV"/media-part-*
    split -b 16777216 "$file" "$EV/media-part-"
    for f in "$EV"/media-part-*; do
      n=$((n + 1))
      etag="$(putpart "$vid" "$n" "$f")" || { echo "PUT /files/uploads/$vid/parts/$n failed"; return 1; }
      parts="$parts${parts:+,}{\"t\":10,\"i\":$((10 + n)),\"p\":{\"k\":[\"partNumber\",\"etag\"],\"v\":[{\"t\":0,\"s\":$n},{\"t\":1,\"s\":\"$etag\"}]},\"o\":0}"
    done
    code="$(call "$cid" "{\"t\":10,\"i\":1,\"p\":{\"k\":[\"videoId\",\"parts\"],\"v\":[{\"t\":1,\"s\":\"$vid\"},{\"t\":9,\"i\":2,\"a\":[$parts],\"o\":0}]},\"o\":0}")"
    echo "$vid $n $code"
  }

  node "$(dirname "${BASH_SOURCE[0]}")/build-mp4.mjs" "$EV/media-clip.mp4" 41943040 || fail setup "build-mp4.mjs failed (node 22.18 or newer runs the .ts import)"
  csize="$(wc -c < "$EV/media-clip.mp4" | tr -d ' ')"
  curl -s -D "$EV/media-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/media-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r' || true)"
  [ -n "$cookie" ] || fail setup "sign-up gave no session cookie (POST $BASE/api/auth/sign-up/email)"
  wid="$(psqlq "SELECT w.id FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email'")"
  pid="$(psqlq "SELECT id FROM profile WHERE workspace_id = '$wid'")"
  [ -n "$wid" ] && [ -n "$pid" ] || fail setup "no workspace or profile for $email"
  bid="$(fnid beginUpload)"; cid="$(fnid completeUpload)"; did="$(fnid deleteVideo)"
  [ -n "$bid" ] && [ -n "$cid" ] && [ -n "$did" ] || fail setup "no beginUpload, completeUpload or deleteVideo server function id in $BASE/src/server/media.ts"
  log0="$(wc -l < "$EV/dev-server.log")"

  res="$(upload clip.mp4 "$EV/media-clip.mp4")" || fail media-upload "$res"
  set -- $res; vid="$1"
  [ "$2" = 3 ] && [ "$3" = 200 ] || fail media-upload "upload of $csize bytes in $2 parts: completeUpload answered $3, expected 3 parts and 200 (see $EV/media-fn.json)"
  head -c 100 /dev/zero > "$EV/media-junk.mp4"
  res="$(upload junk.mp4 "$EV/media-junk.mp4")" || fail media-upload "$res"
  set -- $res
  [ "$3" = 422 ] || fail media-upload "completeUpload of a file that is not a video answered $3, expected 422"
  echo "PASS media-upload: beginUpload, 3 parts of a $csize-byte MP4 and completeUpload gave video $vid; a 100-byte file that is not a video was refused with 422"

  [ "$(psqlq "SELECT count(*) FROM video WHERE workspace_id = '$wid'")" = 1 ] || fail media-row "the refused upload left a video row (expected only the clip)"
  row="$(psqlq "SELECT status || ' ' || container || ' ' || video_codec || ' ' || width || 'x' || height || ' ' || round(duration_seconds)::int || 's ' || size_bytes::bigint FROM video WHERE id = '$vid' AND workspace_id = '$wid'" | tr ',' ' ')"
  [ "$row" = "ready mp4 h264 640x360 7s $csize" ] || fail media-row "the video row is '$row', expected 'ready mp4 h264 640x360 7s $csize' (SELECT ... FROM video WHERE id = $vid)"
  echo "PASS media-row: the video row is ready with container mp4, codec h264, 640x360, 7 s and $csize bytes, the same as the file"

  range="bytes=100-199"
  [ "${VERIFY_MEDIA_BREAK:-}" = range ] && sendcookie="" || sendcookie="$cookie"
  code="$(curl -s -D "$EV/media-range-headers.txt" -o "$EV/media-range.bin" -w '%{http_code}' -H "cookie: $sendcookie" -H "range: $range" "$BASE/files/videos/$vid")"
  [ "$code" = 206 ] || fail media-range "GET /files/videos/$vid with $range answered $code, expected 206"
  grep -qi "^content-range: bytes 100-199/$csize" "$EV/media-range-headers.txt" || fail media-range "content-range is not 'bytes 100-199/$csize'"
  [ "$(wc -c < "$EV/media-range.bin" | tr -d ' ')" = 100 ] || fail media-range "the range body is not 100 bytes"
  cmp -s "$EV/media-range.bin" <(tail -c +101 "$EV/media-clip.mp4" | head -c 100) || fail media-range "the 100 bytes differ from the file's bytes 100-199"
  echo "PASS media-range: GET /files/videos/<id> with $range answered 206, content-range bytes 100-199/$csize, the 100 bytes equal the file's"

  [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/__dev/media/keys")" = 401 ] || fail media-public-link "GET /__dev/media/keys without a session did not answer 401"
  [ "$(curl -s -o "$EV/media-link.json" -w '%{http_code}' -XPOST "$BASE/__dev/media/link" -H 'content-type: application/json' -H "cookie: $cookie" -d "{\"videoId\":\"$vid\",\"label\":\"Verify drive\"}")" = 200 ] || fail media-public-link "POST /__dev/media/link did not answer 200 (see $EV/media-link.json)"
  url="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["url"])' "$EV/media-link.json")"
  case "$url" in "$BASE/files/public/"*) ;; *) fail media-public-link "the link is not under $BASE/files/public/" ;; esac
  code="$(curl -s -D "$EV/media-public-headers.txt" -o "$EV/media-public.bin" -w '%{http_code}' -H "range: bytes=0-99" "$url")"
  [ "$code" = 206 ] || fail media-public-link "GET on the link with no cookies answered $code, expected 206"
  cmp -s "$EV/media-public.bin" <(head -c 100 "$EV/media-clip.mp4") || fail media-public-link "the first 100 bytes from the link differ from the file's"
  [ "$(curl -s -I -o /dev/null -w '%{http_code}' "$url")" = 200 ] || fail media-public-link "HEAD on the link did not answer 200"
  linkpath="${url#"$BASE/files/public/"}"; mac="${linkpath%%/*}"; mac="${mac#*.}"
  mid=10; ch="${mac:$mid:1}"; swap=A; [ "$ch" = A ] && swap=B
  bad="${url/"$mac"/"${mac:0:$mid}$swap${mac:$((mid + 1))}"}"
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$bad")" = 404 ] || fail media-public-link "the link with one changed mac character did not answer 404"
  echo "PASS media-public-link: a link made at POST /__dev/media/link answered 206 with no cookies (bytes equal), HEAD 200, a changed mac 404; the dev route is 401 without a session"

  [ "${VERIFY_MEDIA_BREAK:-}" = release ] || [ "$(curl -s -o "$EV/media-release.json" -w '%{http_code}' -XDELETE "$BASE/__dev/media/link" -H "cookie: $cookie")" = 200 ] || fail media-release "DELETE /__dev/media/link did not answer 200"
  code="$(curl -s -o /dev/null -w '%{http_code}' -H "range: bytes=0-99" "$url")"
  [ "$code" = 404 ] || fail media-release "the link answered $code after the release, expected 404"
  echo "PASS media-release: after DELETE /__dev/media/link the link answers 404"

  [ "$(curl -s "$BASE/__dev/media/keys" -H "cookie: $cookie" | python3 -c 'import json,sys;print(" ".join(json.load(sys.stdin)["keys"]))')" = "$wid/videos/$vid" ] || fail media-delete "before the delete the workspace prefix does not hold exactly the clip's key (GET /__dev/media/keys)"
  [ "$(call "$did" "{\"t\":10,\"i\":1,\"p\":{\"k\":[\"videoId\"],\"v\":[{\"t\":1,\"s\":\"$vid\"}]},\"o\":0}")" = 200 ] || fail media-delete "deleteVideo did not answer 200 (see $EV/media-fn.json)"
  [ "$(psqlq "SELECT count(*) FROM video WHERE id = '$vid'")" = 0 ] || fail media-delete "the video row is still there"
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "cookie: $cookie" "$BASE/files/videos/$vid")" = 404 ] || fail media-delete "GET /files/videos/$vid did not answer 404 after the delete"
  echo "PASS media-delete: deleteVideo answered 200, the row is gone and the session route answers 404"

  keys="$(curl -s "$BASE/__dev/media/keys" -H "cookie: $cookie" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["keys"]))')"
  [ "$keys" = 0 ] || fail media-storage-empty "$keys keys remain under the workspace prefix (GET /__dev/media/keys)"
  echo "PASS media-storage-empty: no key under the workspace prefix after the delete"

  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/media-log.txt"
  for ev in video_upload_started video_ready video_rejected video_deleted video_link_created video_link_released video_link_refused; do
    grep -q "\"msg\":\"$ev\"" "$EV/media-log.txt" || fail media-logs "no $ev line in the dev server log"
  done
  ! grep -qF "$mac" "$EV/media-log.txt" || fail media-logs "the mac of the link appears in the dev server log"
  ! grep -q '/files/public/[^[]' "$EV/media-log.txt" || fail media-logs "a link URL appears in the dev server log"
  ! grep -qF "$wid/videos/" "$EV/media-log.txt" || fail media-logs "a storage key appears in the dev server log"
  echo "PASS media-logs: upload_started, ready, rejected, deleted and link created, released and refused logged; no mac, link URL or storage key in the log"
  echo "PASS media" ;;
scheduler)
  pw="correct horse battery"
  email="verify-$(date +%s)-$RANDOM@example.test"
  handle="ada$RANDOM"
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1") || fail setup "psql failed (is COMPOSE_PROJECT_NAME set and Postgres running?)"; }
  fail() {
    echo "FAIL scheduler step $1: $2" >&2
    curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"publish":"ok"}' || true
    exit 1
  }
  fnid() { curl -fs "$BASE/src/server/$1.ts" | grep "^export const $2 " | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true; }
  # a server function call; $1 = function id, $2 = the data as JSON (strings, numbers, objects and arrays); prints the HTTP code, the body is in $EV/scheduler-fn.json
  call() {
    local body
    body="$(python3 -c '
import json, sys
n = [0]
def enc(v):
    n[0] += 1
    i = n[0]
    if isinstance(v, str): return {"t": 1, "s": v}
    if isinstance(v, (int, float)): return {"t": 0, "s": v}
    if isinstance(v, list): return {"t": 9, "i": i, "a": [enc(x) for x in v], "o": 0}
    return {"t": 10, "i": i, "p": {"k": list(v.keys()), "v": [enc(x) for x in v.values()]}, "o": 0}
data = enc(json.loads(sys.argv[1]))
ctx = enc({})
print(json.dumps({"t": {"t": 10, "i": 0, "p": {"k": ["data", "context"], "v": [data, ctx]}, "o": 0}, "f": 127, "m": []}))
' "$2")"
    curl -s -o "$EV/scheduler-fn.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$1" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" -d "$body"
  }
  uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
  iso() { python3 -c 'import sys,datetime as d;print((d.datetime.now(d.timezone.utc)+d.timedelta(seconds=int(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%S.000Z"))' "$1"; }
  status() { psqlq "SELECT status FROM post WHERE id = '$1'"; }
  # waits up to $3 seconds for post $1 to reach status $2 (stops early on failed or cancelled); prints the last status
  waitfor() {
    local s=""
    for _ in $(seq 1 "$3"); do
      s="$(status "$1")"
      [ "$s" = "$2" ] && break
      case "$s" in failed | cancelled) [ "$2" = "$s" ] || break ;; esac
      sleep 1
    done
    echo "$s"
  }
  postid() { psqlq "SELECT id FROM post WHERE workspace_id = '$wid' AND caption = '$1'"; }
  schedule() { # $1 = caption, $2 = seconds from now; prints the HTTP code
    call "$sid" "{\"submissionId\":\"$(uuid)\",\"profileId\":\"$pid\",\"videoId\":\"$vid\",\"targets\":[{\"channelId\":\"$cid\",\"options\":{\"visibility\":\"private\"}}],\"caption\":\"$1\",\"scheduledAt\":\"$(iso "$2")\"}"
  }
  loc="" ru="" st="" cb=""
  node "$(dirname "${BASH_SOURCE[0]}")/build-mp4.mjs" "$EV/scheduler-clip.mp4" 1048576 || fail setup "build-mp4.mjs failed (node 22.18 or newer runs the .ts import)"
  curl -s -D "$EV/scheduler-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/scheduler-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r' || true)"
  [ -n "$cookie" ] || fail setup "sign-up gave no session cookie (POST $BASE/api/auth/sign-up/email)"
  wid="$(psqlq "SELECT w.id FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email'")"
  pid="$(psqlq "SELECT id FROM profile WHERE workspace_id = '$wid'")"
  [ -n "$wid" ] && [ -n "$pid" ] || fail setup "no workspace or profile for $email"
  sid="$(fnid posts schedulePosts)"; xid="$(fnid posts cancelPost)"; rid="$(fnid posts reschedulePost)"; tid="$(fnid posts retryPost)"
  [ -n "$sid" ] && [ -n "$xid" ] && [ -n "$rid" ] && [ -n "$tid" ] || fail setup "no schedulePosts, cancelPost, reschedulePost or retryPost server function id in $BASE/src/server/posts.ts"
  bid="$(fnid media beginUpload)"; mid="$(fnid media completeUpload)"; did="$(fnid media deleteVideo)"
  [ -n "$bid" ] && [ -n "$mid" ] && [ -n "$did" ] || fail setup "no beginUpload, completeUpload or deleteVideo server function id in $BASE/src/server/media.ts"
  log0="$(wc -l < "$EV/dev-server.log")"
  curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"publish":"ok","postOptions":"default"}'

  # one Fake account and one video
  start="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$BASE/connect/fake/start?intent=connect&profile=$pid")"
  case "$start" in "$BASE/__dev/fake-oauth/authorize?"*) ;; *) fail setup "connect start gave: ${start%%\?*}" ;; esac
  ru="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["redirect_uri"][0])' "$start")"
  st="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["state"][0])' "$start")"
  cb="$(curl -s -o /dev/null -w '%{redirect_url}' -XPOST "$start" --data-urlencode "redirect_uri=$ru" --data-urlencode "state=$st" --data-urlencode "handle=$handle" --data-urlencode accounts=1 --data-urlencode decision=allow)"
  curl -s -o /dev/null -H "cookie: $cookie" "$cb"
  cid="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid'")"
  credid="$(psqlq "SELECT credential_id FROM channel WHERE id = '$cid'")"
  [ -n "$cid" ] || fail setup "the Fake sign-in made no channel row"
  [ "$(call "$bid" "{\"profileId\":\"$pid\",\"fileName\":\"clip.mp4\",\"sizeBytes\":$(wc -c < "$EV/scheduler-clip.mp4" | tr -d ' ')}")" = 200 ] || fail setup "beginUpload did not answer 200"
  vid="$(grep -o '"s":"[0-9a-f-]\{36\}"' "$EV/scheduler-fn.json" | head -1 | sed 's/"s":"//; s/"//')"
  etag="$(curl -s -XPUT "$BASE/files/uploads/$vid/parts/1" -H "origin: $BASE" -H "cookie: $cookie" --data-binary "@$EV/scheduler-clip.mp4" | python3 -c 'import json,sys;print(json.load(sys.stdin)["etag"])')"
  [ "$(call "$mid" "{\"videoId\":\"$vid\",\"parts\":[{\"partNumber\":1,\"etag\":\"$etag\"}]}")" = 200 ] || fail setup "completeUpload did not answer 200 (see $EV/scheduler-fn.json)"
  [ "$(psqlq "SELECT status FROM video WHERE id = '$vid'")" = ready ] || fail setup "the video is not ready"

  tag="verify$RANDOM$RANDOM"
  capA="Caption A $tag publish"; capB="Caption B $tag fault"; capC="Caption C $tag cancel"; capD="Caption D $tag reschedule"
  [ "${VERIFY_SCHEDULER_BREAK:-}" = nopublish ] && curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"publish":"permanent"}'
  for pair in "$capA|65" "$capB|150" "$capC|1800" "$capD|2400"; do
    [ "$(schedule "${pair%%|*}" "${pair##*|}")" = 200 ] || fail scheduler-schedule "schedulePosts for '${pair%%|*}' did not answer 200 (see $EV/scheduler-fn.json)"
  done
  [ "$(psqlq "SELECT count(*) FROM post WHERE workspace_id = '$wid' AND status = 'scheduled' AND version = 1")" = 4 ] || fail scheduler-schedule "expected 4 scheduled posts (SELECT ... FROM post)"
  pa="$(postid "$capA")"; pb="$(postid "$capB")"; pc="$(postid "$capC")"; pd="$(postid "$capD")"
  [ -n "$pa" ] && [ -n "$pb" ] && [ -n "$pc" ] && [ -n "$pd" ] || fail scheduler-schedule "a post row is missing"
  [ "$(call "$sid" "{\"submissionId\":\"$(uuid)\",\"profileId\":\"$pid\",\"videoId\":\"$vid\",\"targets\":[{\"channelId\":\"$cid\",\"options\":{}}],\"caption\":\"too soon\",\"scheduledAt\":\"$(iso 5)\"}")" = 400 ] || fail scheduler-schedule "a post 5 seconds from now was not refused with 400"
  [ "$(psqlq "SELECT count(*) FROM post WHERE workspace_id = '$wid'")" = 4 ] || fail scheduler-schedule "the refused post left a row"
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/scheduler-log-1.txt"
  for p in "$pa" "$pb" "$pc" "$pd"; do
    grep -q "\"jobId\":\"publish-$p-v1\"" "$EV/scheduler-log-1.txt" || fail scheduler-schedule "no job_started line for publish-$p-v1 in the dev server log"
  done
  echo "PASS scheduler-schedule: schedulePosts made 4 scheduled posts (version 1), each with a started publish job; a post 5 seconds ahead was refused with 400 and left no row"

  s="$(waitfor "$pa" published 150)"
  [ "$s" = published ] || fail scheduler-publish "post A is '$s', expected published within 150 seconds of its time (see $EV/dev-server.log)"
  row="$(psqlq "SELECT external_post_id <> '' AND published_at IS NOT NULL AND error_kind IS NULL FROM post WHERE id = '$pa'")"
  [ "$row" = t ] || fail scheduler-publish "post A is published without an external post id or with an error kind"
  [ "$(status "$pb")" = scheduled ] || fail scheduler-publish "post B left 'scheduled' before its time"
  curl -fs "$BASE/__dev/fake-platform/calls?credentialId=$credid" > "$EV/scheduler-calls.json" || fail scheduler-publish "GET /__dev/fake-platform/calls failed"
  python3 -c 'import json,sys;sys.exit(0 if any(x["call"]=="publish" and x["outcome"]=="ok" for x in json.load(open(sys.argv[1]))["calls"]) else 1)' "$EV/scheduler-calls.json" || fail scheduler-publish "no publish call with outcome ok in the Fake calls"
  echo "PASS scheduler-publish: post A went from scheduled to published at its time with an external post id, and the Fake calls list one publish"

  [ "$(curl -s -o /dev/null -w '%{http_code}' -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"publish":"permanent"}')" = 200 ] || fail scheduler-fault "POST /__dev/fake-platform/faults refused"
  s="$(waitfor "$pb" failed 120)"
  [ "$s" = failed ] || fail scheduler-fault "post B is '$s' 120 seconds after it was due with the publish fault set, expected failed"
  [ "$(psqlq "SELECT error_kind || ' ' || (error_message <> '') FROM post WHERE id = '$pb'")" = "permanent true" ] || fail scheduler-fault "post B has the wrong error kind or no message (expected 'permanent' and a message)"
  [ "$(psqlq "SELECT external_post_id IS NULL FROM post WHERE id = '$pb'")" = t ] || fail scheduler-fault "post B has an external post id although it failed"
  echo "PASS scheduler-fault: with the publish fault set, post B ended failed with error kind permanent and a message, and no external post id"

  curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d '{"publish":"ok"}'
  [ "$(call "$tid" "{\"postId\":\"$pb\"}")" = 200 ] || fail scheduler-retry "retryPost did not answer 200 (see $EV/scheduler-fn.json)"
  s="$(waitfor "$pb" published 60)"
  [ "$s" = published ] || fail scheduler-retry "post B is '$s' 60 seconds after the retry, expected published"
  [ "$(psqlq "SELECT attempts || ' ' || version || ' ' || (error_kind IS NULL) || ' ' || (external_post_id <> '') FROM post WHERE id = '$pb'")" = "2 2 true true" ] || fail scheduler-retry "post B should have attempts 2, version 2, no error kind and an external post id"
  [ "$(call "$tid" "{\"postId\":\"$pb\"}")" = 409 ] || fail scheduler-retry "retryPost on a published post did not answer 409"
  echo "PASS scheduler-retry: retryPost on failed post B ran the job again: published, attempts 2, version 2, error cleared; retry of a published post answered 409"

  [ "$(call "$xid" "{\"postId\":\"$pc\"}")" = 200 ] || fail scheduler-cancel "cancelPost did not answer 200 (see $EV/scheduler-fn.json)"
  [ "$(status "$pc")" = cancelled ] || fail scheduler-cancel "post C is '$(status "$pc")' after cancelPost, expected cancelled"
  [ "$(call "$xid" "{\"postId\":\"$pc\"}")" = 409 ] || fail scheduler-cancel "a second cancelPost did not answer 409"
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/scheduler-log-2.txt"
  grep -q "\"msg\":\"post_cancelled\".*\"postId\":\"$pc\"" "$EV/scheduler-log-2.txt" || fail scheduler-cancel "no post_cancelled line for post C in the dev server log"
  echo "PASS scheduler-cancel: cancelPost moved post C to cancelled and logged post_cancelled; a second cancel answered 409"

  before="$(psqlq "SELECT version FROM post WHERE id = '$pd'")"
  [ "$(call "$rid" "{\"postId\":\"$pd\",\"scheduledAt\":\"$(iso 3000)\"}")" = 200 ] || fail scheduler-reschedule "reschedulePost did not answer 200 (see $EV/scheduler-fn.json)"
  [ "$(psqlq "SELECT status || ' ' || version FROM post WHERE id = '$pd'")" = "scheduled $((before + 1))" ] || fail scheduler-reschedule "post D is not scheduled with version $((before + 1))"
  [ "$(psqlq "SELECT scheduled_at > now() + interval '45 minutes' FROM post WHERE id = '$pd'")" = t ] || fail scheduler-reschedule "post D's time did not move to 50 minutes ahead"
  [ "$(call "$rid" "{\"postId\":\"$pd\",\"scheduledAt\":\"$(iso 5)\"}")" = 400 ] || fail scheduler-reschedule "reschedulePost to 5 seconds ahead did not answer 400"
  sleep 2
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/scheduler-log-r.txt"
  grep -q "\"jobId\":\"publish-$pd-v$((before + 1))\"" "$EV/scheduler-log-r.txt" || fail scheduler-reschedule "no job_started line for publish-$pd-v$((before + 1)) after the reschedule"
  echo "PASS scheduler-reschedule: reschedulePost moved post D to 50 minutes ahead (version $((before + 1))); a time 5 seconds ahead answered 400"

  curl -fs -o "$EV/scheduler-channels.html" -H "cookie: $cookie" "$BASE/channels" || fail scheduler-registrations "GET /channels failed"
  sed 's/<!-- -->//g' "$EV/scheduler-channels.html" | grep -q '<span>1 queued</span>' || fail scheduler-registrations "the Fake channel card does not say '1 queued' (post D is the only scheduled post)"
  [ "$(call "$did" "{\"videoId\":\"$vid\"}")" = 409 ] || fail scheduler-registrations "deleteVideo for a video that post D uses did not answer 409"
  [ "$(psqlq "SELECT count(*) FROM video WHERE id = '$vid'")" = 1 ] || fail scheduler-registrations "the refused delete removed the video row"
  published="$(psqlq "SELECT count(*) FROM post WHERE workspace_id = '$wid' AND channel_id = '$cid' AND status = 'published' AND external_post_id IS NOT NULL AND published_at IS NOT NULL")"
  [ "$published" = 2 ] || fail scheduler-registrations "listPublishedPosts reads status published rows with an external post id and a time: expected 2 (A and B), found $published"
  echo "PASS scheduler-registrations: the channel card says 1 queued; deleteVideo answered 409 while post D uses the video and kept the row; 2 published posts with external ids and times (the rows listPublishedPosts reads)"

  dfn="$(fnid account-deletion requestAccountDeletion)"
  [ -n "$dfn" ] || fail scheduler-deletion "no requestAccountDeletion server function id in $BASE/src/server/account-deletion.ts"
  [ "$(call "$dfn" "{\"email\":\"$email\",\"password\":\"$pw\"}")" = 200 ] || fail scheduler-deletion "requestAccountDeletion did not answer 200"
  for _ in $(seq 1 90); do [ "$(psqlq "SELECT count(*) FROM workspace WHERE id = '$wid'")" = 0 ] && break; sleep 1; done
  [ "$(psqlq "SELECT count(*) FROM workspace WHERE id = '$wid'")" = 0 ] || fail scheduler-deletion "the workspace is still there 90s after the request"
  [ "$(psqlq "SELECT count(*) FROM post WHERE workspace_id = '$wid'")" = 0 ] || fail scheduler-deletion "post rows remain after the deletion"
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/scheduler-log-3.txt"
  grep -q "\"msg\":\"post_cancelled\".*\"postId\":\"$pd\"" "$EV/scheduler-log-3.txt" || fail scheduler-deletion "no post_cancelled line for the scheduled post D during the deletion"
  echo "PASS scheduler-deletion: the AccountDeletion Workflow cancelled the scheduled post D (post_cancelled logged) and removed the workspace and every post row"

  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/scheduler-log.txt"
  [ "${VERIFY_SCHEDULER_BREAK:-}" = captionlog ] && echo "{\"level\":\"info\",\"msg\":\"planted\",\"caption\":\"$capA\"}" >> "$EV/scheduler-log.txt"
  ! grep -q "\"msg\":\"post_published\".*\"postId\":\"$pd\"" "$EV/scheduler-log.txt" || fail scheduler-logs "post D (rescheduled, then deleted with the account) was published"
  for ev in post_scheduled post_claimed post_published post_failed post_retried post_cancelled; do
    grep -q "\"msg\":\"$ev\"" "$EV/scheduler-log.txt" || fail scheduler-logs "no $ev line in the dev server log"
  done
  for needle in "$tag" "$capA" "$capB" "fake-at-" "fake-rt-" "accessToken" "refreshToken" '"options"' '"caption"' '"visibility"'; do
    ! grep -qF -- "$needle" "$EV/scheduler-log.txt" || fail scheduler-logs "'$needle' appears in the dev server log (see $EV/scheduler-log.txt)"
  done
  echo "PASS scheduler-logs: post_scheduled, claimed, published, failed, retried and cancelled are logged; no caption, option value, token or options field in the log"

  (cd "$ROOT" && pnpm vitest run --coverage --coverage.reporter=json-summary --coverage.reportsDirectory="$EV/scheduler-coverage" --coverage.thresholds.lines=0 --coverage.include='packages/scheduler/src/**/*.ts' packages/scheduler > "$EV/scheduler-coverage.log" 2>&1) || fail scheduler-coverage "vitest failed (see $EV/scheduler-coverage.log)"
  pct="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["total"]["lines"]["pct"])' "$EV/scheduler-coverage/coverage-summary.json")" || fail scheduler-coverage "no coverage summary at $EV/scheduler-coverage"
  python3 -c 'import sys;sys.exit(0 if float(sys.argv[1]) >= 80 else 1)' "$pct" || fail scheduler-coverage "line coverage of packages/scheduler is $pct%, below 80%"
  echo "PASS scheduler-coverage: packages/scheduler has $pct% line coverage (at least 80%)"
  echo "PASS scheduler" ;;
insights)
  pw="correct horse battery"
  email="verify-$(date +%s)-$RANDOM@example.test"
  ha="ada$RANDOM"; hb="bob$RANDOM"; bh="buf$RANDOM"
  brk="${VERIFY_INSIGHTS_BREAK:-}"
  psqlq() { (cd "$ROOT" && docker compose exec -T postgres psql -U postgres app -At -F, -c "$1") || fail setup "psql failed (is COMPOSE_PROJECT_NAME set and Postgres running?)"; }
  faults() { curl -s -o /dev/null -XPOST "$BASE/__dev/fake-platform/faults" -H 'content-type: application/json' -d "$1" || true; }
  fail() {
    echo "FAIL insights step $1: $2" >&2
    faults '{"publish":"ok","metrics":"ok"}'
    exit 1
  }
  fnid() { curl -fs "$BASE/src/server/$1.ts" | grep "^export const $2 " | grep -o 'createClientRpc("[^"]*")' | head -1 | sed 's/createClientRpc("//; s/")//' || true; }
  # a server function call; $1 = function id, $2 = the data as JSON; prints the HTTP code, the body is in $EV/insights-fn.json
  call() {
    local body
    body="$(python3 -c '
import json, sys
n = [0]
def enc(v):
    n[0] += 1
    i = n[0]
    if isinstance(v, str): return {"t": 1, "s": v}
    if isinstance(v, (int, float)): return {"t": 0, "s": v}
    if isinstance(v, list): return {"t": 9, "i": i, "a": [enc(x) for x in v], "o": 0}
    return {"t": 10, "i": i, "p": {"k": list(v.keys()), "v": [enc(x) for x in v.values()]}, "o": 0}
data = enc(json.loads(sys.argv[1]))
ctx = enc({})
print(json.dumps({"t": {"t": 10, "i": 0, "p": {"k": ["data", "context"], "v": [data, ctx]}, "o": 0}, "f": 127, "m": []}))
' "$2")"
    curl -s -o "$EV/insights-fn.json" -w '%{http_code}' -XPOST "$BASE/_serverFn/$1" -H 'x-tsr-serverFn: true' -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" -d "$body"
  }
  # a GET server function; $1 = function id, $2 = the data as JSON; prints the HTTP code, the decoded result is in $EV/insights-get.json
  getfn() {
    local payload code
    payload="$(python3 -c '
import json, sys, urllib.parse
n = [0]
def enc(v):
    n[0] += 1
    i = n[0]
    if isinstance(v, str): return {"t": 1, "s": v}
    if isinstance(v, (int, float)): return {"t": 0, "s": v}
    return {"t": 10, "i": i, "p": {"k": list(v.keys()), "v": [enc(x) for x in v.values()]}, "o": 0}
data = enc(json.loads(sys.argv[1]))
ctx = enc({})
print(urllib.parse.quote(json.dumps({"t": {"t": 10, "i": 0, "p": {"k": ["data", "context"], "v": [data, ctx]}, "o": 0}, "f": 127, "m": []})))
' "$2")"
    code="$(curl -s -o "$EV/insights-get-raw.json" -w '%{http_code}' "$BASE/_serverFn/$1?payload=$payload" -H 'x-tsr-serverFn: true' -H "origin: $BASE" -H "cookie: $cookie")"
    python3 -c '
import json, sys
C = {0: None, 1: None, 2: True, 3: False}
def dec(v):
    t = v["t"]
    if t in (0, 1): return v["s"]
    if t == 2: return C[v["s"]]
    if t == 9: return [dec(x) for x in v["a"]]
    if t == 10: return dict(zip(v["p"]["k"], [dec(x) for x in v["p"]["v"]]))
    raise SystemExit("unknown seroval node " + str(t))
try:
    out = dec(json.load(open(sys.argv[1]))).get("result")
except Exception:
    out = None
json.dump(out, open(sys.argv[2], "w"))
' "$EV/insights-get-raw.json" "$EV/insights-get.json" || true
    echo "$code"
  }
  uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
  iso() { python3 -c 'import sys,datetime as d;print((d.datetime.now(d.timezone.utc)+d.timedelta(seconds=int(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%S.000Z"))' "$1"; }
  # waits up to $2 seconds until the SQL in $1 prints t
  until_sql() {
    for _ in $(seq 1 "$2"); do
      [ "$(psqlq "$1")" = t ] && return 0
      sleep 1
    done
    return 1
  }
  # runs a pending reading now through the dev route; $1 = JSON body, prints the HTTP code
  readnow() { curl -s -o "$EV/insights-read.json" -w '%{http_code}' -XPOST "$BASE/__dev/insights/read" -H 'content-type: application/json' -H "origin: $BASE" -H "cookie: $cookie" -d "$1"; }
  connect_direct() { # $1 = handle
    local start ru st cb
    start="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$BASE/connect/fake/start?intent=connect&profile=$pid")"
    case "$start" in "$BASE/__dev/fake-oauth/authorize?"*) ;; *) fail setup "connect start gave: ${start%%\?*}" ;; esac
    ru="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["redirect_uri"][0])' "$start")"
    st="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["state"][0])' "$start")"
    cb="$(curl -s -o /dev/null -w '%{redirect_url}' -XPOST "$start" --data-urlencode "redirect_uri=$ru" --data-urlencode "state=$st" --data-urlencode "handle=$1" --data-urlencode accounts=1 --data-urlencode decision=allow)"
    curl -s -o /dev/null -H "cookie: $cookie" "$cb"
  }

  node "$(dirname "${BASH_SOURCE[0]}")/build-mp4.mjs" "$EV/insights-clip.mp4" 1048576 || fail setup "build-mp4.mjs failed (node 22.18 or newer runs the .ts import)"
  curl -s -D "$EV/insights-up-headers.txt" -o /dev/null -XPOST "$BASE/api/auth/sign-up/email" -H 'content-type: application/json' -H "origin: $BASE" \
    -d "{\"email\":\"$email\",\"password\":\"$pw\",\"name\":\"$email\"}"
  cookie="$(grep -i '^set-cookie: .*session_token' "$EV/insights-up-headers.txt" | head -1 | sed 's/^[^:]*: //; s/;.*//' | tr -d '\r' || true)"
  [ -n "$cookie" ] || fail setup "sign-up gave no session cookie (POST $BASE/api/auth/sign-up/email)"
  wid="$(psqlq "SELECT w.id FROM workspace w JOIN \"user\" u ON u.id = w.owner_user_id WHERE u.email = '$email'")"
  pid="$(psqlq "SELECT id FROM profile WHERE workspace_id = '$wid'")"
  [ -n "$wid" ] && [ -n "$pid" ] || fail setup "no workspace or profile for $email"
  sid="$(fnid posts schedulePosts)"; bid="$(fnid media beginUpload)"; mid="$(fnid media completeUpload)"
  gid="$(fnid insights getInsights)"; xid="$(fnid channels disconnectChannel)"
  cfn="$(fnid channels chooseAccounts)"; sfn="$(fnid account-deletion getAccountDeletionSummary)"; rfn="$(fnid account-deletion requestAccountDeletion)"
  [ -n "$sid" ] && [ -n "$bid" ] && [ -n "$mid" ] || fail setup "no schedulePosts, beginUpload or completeUpload server function id"
  [ -n "$gid" ] && [ -n "$xid" ] && [ -n "$cfn" ] && [ -n "$sfn" ] && [ -n "$rfn" ] || fail setup "no getInsights, disconnectChannel, chooseAccounts, getAccountDeletionSummary or requestAccountDeletion server function id"
  log0="$(wc -l < "$EV/dev-server.log")"
  faults '{"publish":"ok","metrics":"ok","postOptions":"default"}'

  # two direct Fake accounts (ada, bob) and one Fake Buffer account, one video
  connect_direct "$ha"; connect_direct "$hb"
  cida="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid' AND external_account_id = '$ha'")"
  cidb="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid' AND external_account_id = '$hb'")"
  [ -n "$cida" ] && [ -n "$cidb" ] || fail setup "the Fake sign-ins made no channel rows"
  credb="$(psqlq "SELECT credential_id FROM channel WHERE id = '$cidb'")"
  bstart="$BASE/connect/buffer/start?intent=connect_buffer&profile=$pid&platform=fake"
  loc="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$bstart")"
  case "$loc" in "$BASE/__dev/fake-oauth/authorize?"*) ;; *) fail setup "buffer start gave: ${loc%%\?*}" ;; esac
  ru="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["redirect_uri"][0])' "$loc")"
  st="$(python3 -c 'import sys,urllib.parse as u;print(u.parse_qs(u.urlparse(sys.argv[1]).query)["state"][0])' "$loc")"
  cb="$(curl -s -o /dev/null -w '%{redirect_url}' -XPOST "$loc" --data-urlencode "redirect_uri=$ru" --data-urlencode "state=$st" --data-urlencode "handle=$bh" --data-urlencode accounts=2 --data-urlencode decision=allow)"
  back="$(curl -s -o /dev/null -w '%{redirect_url}' -H "cookie: $cookie" "$cb")"
  case "$back" in "$BASE/channels?choice="*) ;; *) fail setup "buffer callback gave: ${back%%\?*}" ;; esac
  choose() { call "$cfn" "{\"choiceId\":\"$1\",\"vendorChannelIds\":[\"$2\"]}"; }
  [ "$(choose "${back##*choice=}" "$bh-org-2")" = 200 ] || fail setup "chooseAccounts for the Buffer organization did not answer 200"
  chid="$(psqlq "SELECT id FROM account_choice WHERE workspace_id = '$wid' ORDER BY created_at DESC LIMIT 1")"
  [ "$(choose "$chid" "fake-buffer-channel-$bh-o2-1")" = 200 ] || fail setup "chooseAccounts for the Buffer channel did not answer 200"
  cidf="$(psqlq "SELECT id FROM channel WHERE workspace_id = '$wid' AND publish_via = 'buffer'")"
  credf="$(psqlq "SELECT credential_id FROM channel WHERE id = '$cidf'")"
  [ -n "$cidf" ] || fail setup "no Buffer channel row"
  [ "$(call "$bid" "{\"profileId\":\"$pid\",\"fileName\":\"clip.mp4\",\"sizeBytes\":$(wc -c < "$EV/insights-clip.mp4" | tr -d ' ')}")" = 200 ] || fail setup "beginUpload did not answer 200"
  vid="$(grep -o '"s":"[0-9a-f-]\{36\}"' "$EV/insights-fn.json" | head -1 | sed 's/"s":"//; s/"//')"
  etag="$(curl -s -XPUT "$BASE/files/uploads/$vid/parts/1" -H "origin: $BASE" -H "cookie: $cookie" --data-binary "@$EV/insights-clip.mp4" | python3 -c 'import json,sys;print(json.load(sys.stdin)["etag"])')"
  [ "$(call "$mid" "{\"videoId\":\"$vid\",\"parts\":[{\"partNumber\":1,\"etag\":\"$etag\"}]}")" = 200 ] || fail setup "completeUpload did not answer 200 (see $EV/insights-fn.json)"
  [ "$(psqlq "SELECT status FROM video WHERE id = '$vid'")" = ready ] || fail setup "the video is not ready"

  # insights-publish: one submission, three targets (ada and bob direct, one Buffer account), due in 65 seconds
  tag="verify$RANDOM$RANDOM"
  cap="Caption $tag insights"
  [ "$(call "$sid" "{\"submissionId\":\"$(uuid)\",\"profileId\":\"$pid\",\"videoId\":\"$vid\",\"targets\":[{\"channelId\":\"$cida\",\"options\":{\"visibility\":\"private\"}},{\"channelId\":\"$cidb\",\"options\":{\"visibility\":\"private\"}},{\"channelId\":\"$cidf\",\"options\":{}}],\"caption\":\"$cap\",\"scheduledAt\":\"$(iso 65)\"}")" = 200 ] || fail insights-publish "schedulePosts for three targets did not answer 200 (see $EV/insights-fn.json)"
  until_sql "SELECT count(*) = 3 FROM post WHERE workspace_id = '$wid' AND status = 'published' AND external_post_id <> ''" 170 || fail insights-publish "the three posts are not all published 170 seconds after scheduling (see $EV/dev-server.log)"
  pa="$(psqlq "SELECT id FROM post WHERE channel_id = '$cida'")"; pb="$(psqlq "SELECT id FROM post WHERE channel_id = '$cidb'")"; pf="$(psqlq "SELECT id FROM post WHERE channel_id = '$cidf'")"
  [ "$(psqlq "SELECT string_agg(published_via, ',' ORDER BY published_via) FROM post WHERE workspace_id = '$wid'")" = "api,api,buffer" ] || fail insights-publish "expected published_via api, api and buffer on the three posts"
  echo "PASS insights-publish: one Fake post to each of two direct accounts and one to a Fake Buffer account went out with an external post id; published_via is api, api and buffer"

  # insights-sweep: the dev timer route plans four readings for each direct post and one follower plan for each direct account
  sweep() { curl -s -o "$EV/insights-sweep-$1.json" -w '%{http_code}' -XPOST "$BASE/__dev/timers/metrics-sweep" -H "origin: $BASE"; }
  log1="$(wc -l < "$EV/dev-server.log")"
  [ "$brk" = nosweep ] || [ "$(sweep 1)" = 200 ] || fail insights-sweep "POST /__dev/timers/metrics-sweep did not answer 200 (see $EV/insights-sweep-1.json)"
  grep -q '"ran":true' "$EV/insights-sweep-1.json" 2>/dev/null || [ "$brk" = nosweep ] || fail insights-sweep "the timer route did not report ran true"
  [ "$(psqlq "SELECT count(*) FROM post_metric_sample WHERE workspace_id = '$wid' AND state = 'pending' AND attempt = 0")" = 8 ] || fail insights-sweep "expected 8 pending post readings (four for each direct post)"
  [ "$(psqlq "SELECT string_agg(sample_key, ',' ORDER BY sample_key) FROM post_metric_sample WHERE post_id = '$pa'")" = "1h,24h,30d,7d" ] || fail insights-sweep "post ada does not have the keys 1h, 24h, 7d and 30d"
  [ "$(psqlq "SELECT count(*) FROM channel_metric_plan WHERE workspace_id = '$wid' AND state = 'pending'")" = 2 ] || fail insights-sweep "expected 2 pending follower plans (one for each direct account)"
  [ "$(psqlq "SELECT bool_and(extract(minute FROM due_at) = 7) FROM post_metric_sample WHERE workspace_id = '$wid'")" = t ] || fail insights-sweep "a reading is not due at minute 7"
  tail -n +"$((log1 + 1))" "$EV/dev-server.log" > "$EV/insights-log-sweep-1.txt"
  [ "$(grep -c "\"msg\":\"metrics_planned\".*\"workspaceId\":\"$wid\"" "$EV/insights-log-sweep-1.txt")" = 10 ] || fail insights-sweep "expected 10 metrics_planned lines for the workspace in the dev server log"
  grep -q '"msg":"metrics_sweep"' "$EV/insights-log-sweep-1.txt" || fail insights-sweep "no metrics_sweep line in the dev server log"
  log2="$(wc -l < "$EV/dev-server.log")"
  [ "$(sweep 2)" = 200 ] || fail insights-sweep "the second POST /__dev/timers/metrics-sweep did not answer 200"
  tail -n +"$((log2 + 1))" "$EV/dev-server.log" > "$EV/insights-log-sweep-2.txt"
  [ "$(psqlq "SELECT count(*) FROM post_metric_sample WHERE workspace_id = '$wid'")" = 8 ] || fail insights-sweep "the second sweep changed the number of post readings"
  ! grep -q "\"msg\":\"metrics_planned\".*\"workspaceId\":\"$wid\"" "$EV/insights-log-sweep-2.txt" || fail insights-sweep "the second sweep planned a reading again"
  echo "PASS insights-sweep: the sweep timer planned 8 post readings (1h, 24h, 7d, 30d for each direct post, all due at minute 7) and 2 follower plans, and logged 10 metrics_planned lines; a second sweep planned nothing"

  # insights-buffer: no reading is planned for the Buffer account or its post, and no metrics call reaches its credential
  [ "$(psqlq "SELECT count(*) FROM channel_metric_plan WHERE channel_id = '$cidf'")" = 0 ] || fail insights-buffer "the Buffer account has a follower plan"
  [ "$(psqlq "SELECT count(*) FROM post_metric_sample WHERE post_id = '$pf'")" = 0 ] || fail insights-buffer "the Buffer post has readings"

  # insights-readings: each pending reading runs now through the dev route; the Fake gives 100 views, 10 likes, 2 comments, 1 share and 1000 followers
  [ "$brk" = nodone ] && faults '{"metrics":"permanent"}'
  for pair in "$pb|1h" "$pb|24h" "$pb|7d" "$pb|30d" "$pa|1h" "$pa|24h"; do
    [ "$(readnow "{\"postId\":\"${pair%%|*}\",\"sampleKey\":\"${pair##*|}\"}")" = 200 ] || fail insights-readings "POST /__dev/insights/read for ${pair##*|} answered another status than 200 (see $EV/insights-read.json)"
  done
  for c in "$cida" "$cidb"; do
    [ "$(readnow "{\"channelId\":\"$c\"}")" = 200 ] || fail insights-readings "POST /__dev/insights/read for a follower plan answered another status than 200 (see $EV/insights-read.json)"
  done
  until_sql "SELECT count(*) = 6 FROM post_metric_sample WHERE workspace_id = '$wid' AND state = 'done' AND views = 100 AND likes = 10 AND comments = 2 AND shares = 1 AND captured_at IS NOT NULL" 90 || fail insights-readings "6 readings did not reach done with the Fake's numbers within 90 seconds (see $EV/dev-server.log)"
  until_sql "SELECT count(*) = 2 FROM channel_metric_sample WHERE workspace_id = '$wid' AND followers = 1000" 60 || fail insights-readings "the two follower readings (1000 followers each) are not stored"
  [ "$(psqlq "SELECT count(*) FROM channel_metric_plan WHERE workspace_id = '$wid' AND state = 'pending' AND attempt >= 1")" = 2 ] || fail insights-readings "the follower plans did not move to the next attempt"
  # a permanent fault ends a reading skipped / rejected, a sign-in fault ends it blocked / reconnect_needed
  faults '{"metrics":"permanent"}'
  [ "$(readnow "{\"postId\":\"$pa\",\"sampleKey\":\"7d\"}")" = 200 ] || fail insights-readings "POST /__dev/insights/read for ada 7d did not answer 200"
  until_sql "SELECT count(*) = 1 FROM post_metric_sample WHERE post_id = '$pa' AND sample_key = '7d' AND state = 'skipped' AND reason = 'rejected'" 60 || fail insights-readings "ada 7d did not end skipped / rejected under a permanent fault"
  faults '{"metrics":"reconnect"}'
  [ "$(readnow "{\"postId\":\"$pa\",\"sampleKey\":\"30d\"}")" = 200 ] || fail insights-readings "POST /__dev/insights/read for ada 30d did not answer 200"
  until_sql "SELECT count(*) = 1 FROM post_metric_sample WHERE post_id = '$pa' AND sample_key = '30d' AND state = 'blocked' AND reason = 'reconnect_needed'" 60 || fail insights-readings "ada 30d did not end blocked / reconnect_needed under a reconnect fault"
  faults '{"metrics":"ok"}'
  [ "$(readnow "{\"postId\":\"$pa\",\"sampleKey\":\"1h\"}")" = 404 ] || fail insights-readings "a reading that is done was started again"
  echo "PASS insights-readings: 6 post readings ended done with 100 views, 10 likes, 2 comments and 1 share, 2 follower readings stored 1000, the plans moved on; a permanent fault ended ada 7d skipped / rejected, a reconnect fault ended ada 30d blocked / reconnect_needed; a done reading cannot be started again"

  # insights-dashboard: the getInsights server function for all profiles and 30 days
  [ "$(getfn "$gid" '{"profile":"all","rangeDays":30,"tzOffsetMinutes":0}')" = 200 ] || fail insights-dashboard "GET /_serverFn/<getInsights> did not answer 200 (see $EV/insights-get-raw.json)"
  want_views=200
  python3 - "$EV/insights-get.json" "$ha" "$hb" "$bh" "$want_views" <<'PYEOF' || fail insights-dashboard "the dashboard data is wrong (see $EV/insights-get.json)"
import json, sys
d = json.load(open(sys.argv[1]))
ha, hb, bh, want = sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5])
tiles = {t["key"]: t["value"] for t in d["tiles"]}
ch = {c["handle"].lstrip("@"): c for c in d["channels"]}
def need(ok, msg):
    if not ok:
        print(msg, file=sys.stderr); sys.exit(1)
need(tiles["views"] == want and tiles["likes"] == want // 10 and tiles["comments"] == want // 50, "tiles are " + json.dumps(tiles))
need(len(d["posts"]) == 3 and sum(1 for p in d["posts"] if p["hasReading"]) == 2, "posts: " + str(len(d["posts"])))
need(all(p["views"] is None for p in d["posts"] if p["publishedVia"] == "buffer"), "a Buffer post shows a number")
need(sum(day["views"] or 0 for day in d["days"]) == want, "the chart total is not " + str(want))
need(ch[hb]["kind"] == "numbers" and ch[hb]["followers"] == 1000 and ch[hb]["views"] == 100 and not ch[hb]["paused"], "bob row: " + json.dumps(ch[hb]))
need(ch[ha]["kind"] == "numbers" and ch[ha]["followers"] == 1000 and ch[ha]["paused"], "ada row: " + json.dumps(ch[ha]))
need(any(c["kind"] == "buffer" and c["views"] is None and c["followers"] is None for c in d["channels"]), "no Buffer row with dashes")
need(d["capped"] is False and d["profiles"] == [], "capped or profiles set")
PYEOF
  [ "$(getfn "$gid" '{"profile":"00000000-0000-4000-8000-000000000000","rangeDays":30,"tzOffsetMinutes":0}')" = 404 ] || fail insights-dashboard "a profile id of no workspace was not refused with 404"
  echo "PASS insights-dashboard: getInsights shows 200 views, 20 likes and 4 comments in the tiles and chart, 3 posts (2 with readings), bob with 100 views and 1000 followers, ada paused, the Buffer account with dashes; an unknown profile answered 404"
  metrics_calls() { curl -fs "$BASE/__dev/fake-platform/calls?credentialId=$1" > "$EV/insights-calls-$1.json" && python3 -c 'import json,sys;print(sum(1 for x in json.load(open(sys.argv[1]))["calls"] if x["call"]=="metrics"))' "$EV/insights-calls-$1.json"; }
  [ "$(metrics_calls "$credb")" -gt 0 ] || fail insights-buffer "the Fake calls list no metrics call for bob's credential (the check would be empty)"
  [ "$(metrics_calls "$credf")" = 0 ] || fail insights-buffer "the Fake calls list a metrics call for the Buffer credential"
  echo "PASS insights-buffer: no follower plan, no reading and no metrics call for the Buffer account and its post; the dashboard row has dashes"

  # insights-disconnect: ada's history goes with ada, bob's stays
  adahist() { psqlq "SELECT (SELECT count(*) FROM post_metric_sample WHERE channel_id = '$cida') + (SELECT count(*) FROM channel_metric_plan WHERE channel_id = '$cida') + (SELECT count(*) FROM channel_metric_sample WHERE channel_id = '$cida')"; }
  [ "$(adahist)" -gt 0 ] || fail insights-disconnect "ada has no history before the disconnect"
  if [ "$brk" = nodisconnect ]; then code=200; else code="$(call "$xid" "{\"channelId\":\"$cida\"}")"; fi
  [ "$code" = 200 ] || fail insights-disconnect "POST /_serverFn/<disconnectChannel> answered $code"
  [ "$(adahist)" = 0 ] || fail insights-disconnect "ada still has $(adahist) history rows after the disconnect"
  [ "$(psqlq "SELECT count(*) FROM post_metric_sample WHERE workspace_id = '$wid' AND channel_id = '$cidb'")" = 4 ] || fail insights-disconnect "bob's four post readings are not all there"
  [ "$(psqlq "SELECT count(*) FROM channel_metric_sample WHERE channel_id = '$cidb'")" = 1 ] || fail insights-disconnect "bob's follower reading is gone"
  echo "PASS insights-disconnect: disconnecting ada deleted her post readings, follower plan and follower readings at once; bob's 4 post readings and follower reading stay"

  # insights-deletion: the confirmation line, then the AccountDeletion Workflow leaves no row
  curl -s -o "$EV/insights-deletion-summary.json" -H 'x-tsr-serverFn: true' -H "cookie: $cookie" -H "origin: $BASE" "$BASE/_serverFn/$sfn" || fail insights-deletion "GET /_serverFn/<getAccountDeletionSummary> failed"
  want="Metric history of 1 post and 1 account is deleted."
  [ "$brk" = summarytext ] && want="$want."
  grep -qF "$want" "$EV/insights-deletion-summary.json" || fail insights-deletion "the deletion summary does not say: $want (see $EV/insights-deletion-summary.json)"
  [ "$(call "$rfn" "{\"email\":\"$email\",\"password\":\"$pw\"}")" = 200 ] || fail insights-deletion "requestAccountDeletion did not answer 200"
  until_sql "SELECT count(*) = 0 FROM workspace WHERE id = '$wid'" 120 || fail insights-deletion "the workspace is still there 120s after the request"
  [ "$(psqlq "SELECT (SELECT count(*) FROM post_metric_sample WHERE workspace_id = '$wid') + (SELECT count(*) FROM channel_metric_plan WHERE workspace_id = '$wid') + (SELECT count(*) FROM channel_metric_sample WHERE workspace_id = '$wid')")" = 0 ] || fail insights-deletion "rows of the insights tables remain after the deletion"
  echo "PASS insights-deletion: the confirmation said \"$want\"; after the request the Workflow removed the workspace and every insights row"

  # insights-logs: the metrics lines, each with only ids, counts, the platform and a reason; no token, caption or vendor body
  tail -n +"$((log0 + 1))" "$EV/dev-server.log" > "$EV/insights-log.txt"
  [ "$brk" = captionlog ] && echo "{\"level\":\"info\",\"msg\":\"metrics_read_done\",\"caption\":\"$cap\"}" >> "$EV/insights-log.txt"
  for ev in metrics_planned metrics_read_done metrics_read_skipped metrics_read_blocked metrics_sweep; do
    grep -q "\"msg\":\"$ev\"" "$EV/insights-log.txt" || fail insights-logs "no $ev line in the dev server log"
  done
  for ev in metrics_read_no_data metrics_read_lost_race metrics_sweep_workspace_failed; do
    grep -q "\"$ev\"" $(ls "$ROOT"/packages/insights/src/*.ts | grep -v '\.test\.ts$') || fail insights-logs "$ev is not written by packages/insights (the drive cannot cause it; vitest covers it)"
  done
  for needle in "$cap" "$tag" 'fake-at-' 'fake-rt-' accessToken refreshToken '"caption"' '"body"' 'Bearer'; do
    ! grep -qF -- "$needle" "$EV/insights-log.txt" || fail insights-logs "'$needle' appears in the dev server log (see $EV/insights-log.txt)"
  done
  python3 - "$EV/insights-log.txt" <<'PYEOF' || fail insights-logs "a metrics line has a field outside the allowed list (see $EV/insights-log.txt)"
import json, sys
ALLOWED = {"level", "msg", "workspaceId", "channelId", "postId", "sampleKey", "platform", "attempt", "jobId", "reason", "workspaces", "channelPlans", "postRows", "failedStarts", "failedWorkspaces", "restarted", "tooLate", "error"}
for line in open(sys.argv[1]):
    if not line.startswith('{"') or '"msg":"metrics_' not in line:
        continue
    extra = set(json.loads(line)) - ALLOWED
    if extra:
        print("fields", sorted(extra), "in", line.strip(), file=sys.stderr)
        sys.exit(1)
PYEOF
  echo "PASS insights-logs: metrics_planned, read_done, read_skipped, read_blocked and sweep are logged with ids, platform, attempt and reason only; no_data, lost_race and workspace_failed are written by the package; no caption, token or body in the log"

  # insights-coverage: line coverage of packages/insights
  thr=80; [ "$brk" = lowcoverage ] && thr=101
  (cd "$ROOT" && pnpm vitest run --coverage --coverage.reporter=json-summary --coverage.reportsDirectory="$EV/insights-coverage" --coverage.thresholds.lines=0 --coverage.include='packages/insights/src/**/*.ts' packages/insights > "$EV/insights-coverage.log" 2>&1) || fail insights-coverage "vitest failed (see $EV/insights-coverage.log)"
  pct="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["total"]["lines"]["pct"])' "$EV/insights-coverage/coverage-summary.json")" || fail insights-coverage "no coverage summary at $EV/insights-coverage"
  python3 -c 'import sys;sys.exit(0 if float(sys.argv[1]) >= float(sys.argv[2]) else 1)' "$pct" "$thr" || fail insights-coverage "line coverage of packages/insights is $pct%, below $thr%"
  echo "PASS insights-coverage: packages/insights has $pct% line coverage (at least 80%)"
  echo "PASS insights" ;;
cleanup)
  if [ -f "$STATE/pid" ]; then
    pid="$(cat "$STATE/pid")"
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
    rm -f "$STATE/pid" "$STATE/run"
  fi
  if [ -f "$STATE/auth-url" ]; then
    "$ROOT/scripts/pin-auth-url.sh" "$ROOT/apps/web/.dev.vars" "$(sed 's/^BETTER_AUTH_URL=//' "$STATE/auth-url")"
    rm -f "$STATE/auth-url"
  fi
  echo "Postgres and wsproxy containers are left running (docker compose down to stop)"
  echo "cleaned; evidence kept at $EV" ;;
*) echo "usage: $0 launch|doctor|home|workflow|jobs|db|signup|signin|shell|profiles|reset|deletion|deletion-request|ratelimit|health|channels|media|scheduler|insights|cleanup" >&2; exit 2 ;;
esac
