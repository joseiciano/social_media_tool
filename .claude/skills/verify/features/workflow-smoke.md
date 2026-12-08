# Workflow smoke

A developer calls the dev route to start a no-op Workflow that lives in the Jobs Worker and reads its status through the web Worker's `script_name` binding.

## Sub-features

- `workflow-create`: `POST /__dev/workflows` returns an instance id.
- `workflow-status`: `GET /__dev/workflows/<id>` reports `complete` with output `{"ok":true}`.
- `workflow-sleep`: body `{"sleepSeconds":N}` keeps the instance `running` for N seconds.

## How to get to it (user POV)

- `curl -XPOST http://localhost:5199/__dev/workflows -d '{}'`.

## Driving it with verify.sh

Preconditions: launched and doctor ok; `apps/web/.dev.vars` has `DEV_ROUTES=1`.

- `workflow-create` and `workflow-status`: run `verify.sh workflow`. Expect `PASS workflow <id> complete`.
- `workflow-sleep`: create with `{"sleepSeconds":30}`, poll status; expect `running` until about 30 seconds pass, then `complete`.

## Gotchas

- Local status shows `running` during a sleep, not `sleeping`.
- Without `DEV_ROUTES=1` both routes return 404.
