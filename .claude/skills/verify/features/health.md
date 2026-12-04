# Health and timers

An operator calls `/health` and gets 200 when the Jobs Worker heartbeat ran in the last 15 minutes, else 503 with jobs down, without a Postgres query. A developer fires the heartbeat with `pnpm timer heartbeat`.

## Sub-features

- `health-default`: `GET /health` returns `{status,jobs,heartbeat:{at,ageSeconds}}`; 503 with `jobs":"down"` when the heartbeat is missing or older than 15 minutes, 200 otherwise. No `database` field.
- `health-deep`: `GET /health?deep=1` adds `"database":"up"` (`SELECT 1`), or 503 with `"database":"down"`.
- `dev-timer`: `POST /__dev/timers/<name>` (or `DEV_PORT=<port> pnpm timer <name>`) runs the timer through the `JOBS` service binding; unknown name gives 404 `unknown_timer`; without `DEV_ROUTES=1` the route returns 404 and `DevTimers` throws.

## Driving it with verify.sh

Preconditions: launched, doctor ok.

- Run `verify.sh health`; expect `PASS health`. Evidence: `health-before.json`, `timer.json`, `health-after.json`, `health-deep.json`.

## Gotchas

- Miniflare KV state persists in `apps/web/.wrangler/`, so the "before" state may already be 200 from an earlier run; the script accepts either.
- `apps/jobs/.dev.vars` needs `DEV_ROUTES=1` (the example sets it); an older copy without it makes `DevTimers` refuse.
- `pnpm timer` defaults to port 5173; the verify script passes `DEV_PORT`.
