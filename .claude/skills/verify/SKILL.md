---

name: verify
description: Drive the social media tool web app (TanStack Start web Worker plus Jobs Worker, run by Vite) in a browser and over HTTP to prove a change works. Use after changing apps/web or apps/jobs, or when asked to run the app and confirm it.
---

# Verify the web app

Surface: web UI served by the web Worker on a Vite dev server, with the Jobs Worker as an auxiliary Worker. Feature recipes are in `features/README.md`; read it first.

## Launch

All commands run from the repo root through one helper:

```
.claude/skills/verify/scripts/verify.sh launch
```

- Copies `.dev.vars.example` to `.dev.vars` in `apps/web` and `apps/jobs` when missing (both gitignored).
- Pins `BETTER_AUTH_URL` in `apps/web/.dev.vars` to the run's origin (the fixed URL that reset links use); `cleanup` restores the previous line.
- Starts `vite dev` in `apps/web` on port `5199` (`VERIFY_PORT` overrides) with `--strictPort`.
- Ready means `GET /` returns 200. The script waits up to 60 seconds.
- Refuses to start when the port is taken: never drive an instance you did not start.
- Refuses to start when something listens on 5173 (a `pnpm dev`), because `launch` rewrites `apps/web/.dev.vars` and would break it. Stop it first.
- Miniflare state lives in `apps/web/.wrangler/` and is shared with a normal `pnpm dev`. Do not run both at once.
- Runs `docker compose up -d --wait postgres wsproxy` and `scripts/db.sh up` (dbmate) before Vite, so Docker must be running. The containers stay up after `cleanup`. No seed data is needed.

## Doctor

```
.claude/skills/verify/scripts/verify.sh doctor
```

Read-only. Checks that the recorded PID is alive, the port is listening, the `postgres` and `wsproxy` containers are running, and the page (after redirects) contains `Social Media Tool`. Run it first when anything looks off.

## Drive

```
.claude/skills/verify/scripts/verify.sh home       # home page, legal pages, auth footers, Tailwind, 16 screenshots
.claude/skills/verify/scripts/verify.sh workflow   # web Worker starts and reads a Jobs Worker job (its step queries Postgres)
.claude/skills/verify/scripts/verify.sh jobs       # start with runAt, duplicate id 409, bad id 400, status, cancel, not_found, job id in logs
.claude/skills/verify/scripts/verify.sh db         # web Worker queries Postgres with getDb(); one request log line
.claude/skills/verify/scripts/verify.sh signup     # sign-up over HTTP, workspace and profile rows, duplicate email rejected
.claude/skills/verify/scripts/verify.sh signin     # sign-in over HTTP, Max-Age cookie, identical 401s, /queue redirect, sign-out
.claude/skills/verify/scripts/verify.sh shell      # signed-in shell: / to /channels, four empty states, nav, account email, /settings
.claude/skills/verify/scripts/verify.sh settings   # /settings sections and switch, head theme script and switch on the signed-out pages
.claude/skills/verify/scripts/verify.sh reset      # forgot-password request, mail stub link, one-use reset, sign-in with the new password
.claude/skills/verify/scripts/verify.sh deletion   # account deletion Workflow via pnpm account:delete-retry: rows gone, second call does nothing (needs psql on the PATH)
.claude/skills/verify/scripts/verify.sh deletion-request # requestAccountDeletion over HTTP: 401, wrong password 400, wrong email 400, right request ends the session, sign-in 403 while pending
.claude/skills/verify/scripts/verify.sh ratelimit  # 5 wrong sign-ins then 429 with the message, another email unaffected
.claude/skills/verify/scripts/verify.sh health     # /health 503 or 200 by heartbeat age, pnpm timer heartbeat, ?deep=1
.claude/skills/verify/scripts/verify.sh channels   # Fake connect, secret not plaintext, token use, reconnect fault, reconnect, move, disconnect, revoke in the Fake calls, Fake Buffer connect with two organizations, switch method, sign-in expiry banner line
.claude/skills/verify/scripts/verify.sh media      # media library: 3-part upload, row, range read, public link, release, delete, empty storage, log lines (needs Node 22.18+ and psql through docker compose)
.claude/skills/verify/scripts/verify.sh scheduler   # schedule, publish, fault, retry, cancel, reschedule, registrations, deletion, log check, coverage (about 2 minutes; needs Node 22.18+ and COMPOSE_PROJECT_NAME)
.claude/skills/verify/scripts/verify.sh insights    # publish to two direct Fake accounts and a Fake Buffer account, sweep, readings through the dev route, dashboard data, Buffer, disconnect, deletion line, log check, coverage (about 2 minutes; needs Node 22.18+ and COMPOSE_PROJECT_NAME)
```

Each prints `PASS ...` or fails with a non-zero exit. For anything beyond these, use the Chrome MCP tools against `http://localhost:5199` and prefer ARIA roles and accessible names.

## Evidence

Written to `.claude/skills/verify/evidence/<run id>/` (gitignored): `dev-server.log`, `home.html`, `styles.css.js`, `privacy.html`, `terms.html`, `home-*.png`, `workflow-create.json`, `workflow-status.json`, `db-setup.log`, `db-query.json`, `request-log-line.json`, `signup-ok.json`, `signup-headers.txt`, `signup-db.txt`, `signup-dup.json`, `signin-*.txt|json|html`, `signout-*`, `health-before.json`, `health-after.json`, `health-deep.json`, `timer.json`.

- Drive the real routes. `/__dev/workflows` is the shipped dev route (needs `DEV_ROUTES=1`, set by `.dev.vars.example`), not a test-only hook.
- Report the PASS lines plus the evidence path. Look at the screenshot; a PASS line alone does not show the page is styled.

## Cleanup

```
.claude/skills/verify/scripts/verify.sh cleanup
```

Kills only the PID and child processes the `launch` step recorded. Evidence stays in place. `.dev.vars` files stay (gitignored).
