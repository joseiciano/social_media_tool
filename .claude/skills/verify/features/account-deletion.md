# Account deletion (back end)

The request is the `requestAccountDeletion` server function (password check, typed email, `deletion_requested_at`, Workflow start, session revoke); while a deletion is pending, sign-in is rejected with 403 `ACCOUNT_DELETION_PENDING`. The `AccountDeletion` Workflow runs in the Jobs Worker. It runs every registered cleanup in phase order (`stop`, `vendor`, `revoke`, `storage`), deletes the user's `reset-password:%` verification rows, then deletes the user through Better Auth; the workspace and all its data cascade. The page is the Delete account section in Settings (`features/delete-account.md`). `pnpm account:delete-retry <workspaceId>` starts a new instance for a workspace whose `deletion_requested_at` is set.

## Sub-features

- `deletion-run`: `pnpm account:delete-retry <workspaceId>` prints `account-deletion-<workspaceId>-retry-<n>`; the workspace, the user, the user's `session`, `account` and `reset-password:%` `verification` rows are gone.
- `deletion-gone`: with the workspace row gone, the command prints "Nothing started" and starts no instance.
- `deletion-guard`: a workspace without `deletion_requested_at` makes the command exit 1; a bad id (including a UUID followed by a newline and SQL) exits 2; `ACCOUNT_DELETE_TARGET=remote` without `DIRECT_DATABASE_URL` exits 1.
- `deletion-request`: `requestAccountDeletion` over HTTP (`POST /_serverFn/<id>`): signed out 401; wrong password 400 `PASSWORD_INCORRECT` "Password is incorrect."; wrong email 400 `EMAIL_MISMATCH`; the right request 200, the session ends and the Workflow removes the user; a workspace with `deletion_requested_at` set gives 403 `ACCOUNT_DELETION_PENDING` on sign-in, with no cookie.
- Phase order, retries, vendor failure and a second run: covered by `packages/workspace/src/account-deletion.test.ts`.

## How to get to it (user POV)

- Set `deletion_requested_at` on a workspace with SQL, then run `DEV_PORT=5199 pnpm account:delete-retry <workspaceId>` while the verify server runs.

## Driving it with verify.sh

Preconditions: launched and doctor ok; `psql` on the PATH; `apps/jobs/.dev.vars` has `BETTER_AUTH_URL` (copy from `.dev.vars.example`).

- `deletion-run` and `deletion-gone`: run `verify.sh deletion`. Expect `PASS deletion`.
- `deletion-request`: run `verify.sh deletion-request`. Expect `PASS deletion-request`. The server function id is read from the dev module `/src/server/account-deletion.ts` (the `createClientRpc("<id>")` argument); the body is the seroval JSON the e2e spec uses.

## Gotchas

- Local mode reads `DIRECT_DATABASE_URL` from the environment or `apps/web/.dev.vars`, and falls back to `docker compose exec postgres psql` when `psql` is missing. The URL reaches psql through `PG*` environment variables, never a command line. It triggers the Workflow with `wrangler workflows trigger --local --port <DEV_PORT>`; `DEV_PORT` defaults to 5173.
- Deployed: `ACCOUNT_DELETE_TARGET=remote DIRECT_DATABASE_URL=<production url> pnpm account:delete-retry <workspaceId>` (needs `psql` on the PATH, `DIRECT_DATABASE_URL` in the environment, `.dev.vars` is not read, and `wrangler login`).
