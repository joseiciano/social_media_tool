# Database access

A developer runs the app and the web Worker reads Postgres 17 through Neon's driver and wsproxy; every request writes one JSON log line with a request id.

## Sub-features

- `db-query`: `GET /__dev/db` returns `{"one":1,"version":"PostgreSQL 17..."}` from `getDb()`.
- `db-request-log`: each request prints exactly one JSON line with `requestId`; the same id is in the `x-request-id` response header.
- `db-jobs-step`: the Jobs Worker Workflow step queries Postgres with its own pool (covered by `verify.sh workflow`).

## How to get to it (user POV)

- `curl http://localhost:5199/__dev/db`.

## Driving it with verify.sh

Preconditions: Docker running, launched, doctor ok (it checks both containers).

- `db-query` and `db-request-log`: run `verify.sh db`. Expect `PASS db`; evidence in `db-query.json` and `request-log-line.json`.
- `db-jobs-step`: run `verify.sh workflow`; expect `complete`.

## Gotchas

- Without `DEV_ROUTES=1` the route returns 404.
- `pnpm dev` and `verify.sh launch` both run migrations; `scripts/db.sh reset` wipes the local database.
