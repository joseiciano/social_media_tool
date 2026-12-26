# Workflow smoke and jobs

A developer calls the dev routes to start a no-op job (`noop`, a `defineJob` job in the Jobs Worker) through `startJob`, and reads, cancels it through `getJobStatus` and `cancelJob` over the web Worker's `script_name` binding.

## Sub-features

- `workflow-create`: `POST /__dev/workflows` (body `{id?, runInSeconds?}`) returns `{id, runAt}`.
- `workflow-status`: `GET /__dev/workflows/<id>` returns `{id, status, error}`; `complete` after the no-op query runs.
- `job-runat`: body `{"runInSeconds":N}` keeps the instance `running` for N seconds (local Miniflare reports `running`, not `sleeping`).
- `job-duplicate`: a second start with the same id returns 409 `already_exists`; an invalid id returns 400 `invalid_id`.
- `job-cancel`: `DELETE /__dev/workflows/<id>` returns `terminated`; an unknown id returns `not_found`.
- `job-log`: the web dev-server log has a `job_started` line with the `jobId`.

## How to get to it (user POV)

- `curl -XPOST http://localhost:5199/__dev/workflows -d '{"runInSeconds":120}'`.

## Driving it with verify.sh

Preconditions: launched and doctor ok; `apps/web/.dev.vars` has `DEV_ROUTES=1`.

- `workflow-create` and `workflow-status`: run `verify.sh workflow`. Expect `PASS workflow <id> complete`.
- `job-runat`, `job-duplicate`, `job-cancel`, `job-log`: run `verify.sh jobs`. Expect `PASS jobs: ...`.

## Gotchas

- Local status shows `running` during a sleep, not `sleeping`.
- A sleeping instance did not resume after a dev-server restart in this environment (miniflare 5.20261201 beta), with the ticket 01 code too.
- Without `DEV_ROUTES=1` the routes return 404.
