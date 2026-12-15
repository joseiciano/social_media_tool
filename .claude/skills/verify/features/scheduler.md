# Scheduler drive

`verify.sh scheduler` runs the scheduler over HTTP against the Fake platform. It signs up a throwaway user, connects one Fake account, uploads one video, schedules four posts (A at 65 seconds, B at 150 seconds, C at 30 minutes, D at 40 minutes), and prints one `PASS <step>` line each and `PASS scheduler`, or `FAIL scheduler step <step>: <what>` with exit 1. It takes about 2 minutes (the first post is due 65 seconds after it is scheduled).

## Steps

- `scheduler-schedule`: the `schedulePosts` server function (id read from `/src/server/posts.ts`) answers 200 for each of four captions; four `post` rows have status `scheduled`, version 1; the dev server log has `job_started` with `jobId` `publish-<post id>-v1` for each; a time 5 seconds ahead answers 400 and leaves no row.
- `scheduler-publish`: post A reaches `published` at its time with `external_post_id`, `published_at` and no `error_kind`; post B is still `scheduled`; `GET /__dev/fake-platform/calls?credentialId=<id>` lists a `publish` with outcome `ok`.
- `scheduler-fault`: `POST /__dev/fake-platform/faults` with `{"publish":"permanent"}` before B is due; B ends `failed` with `error_kind` `permanent`, a message and no `external_post_id`.
- `scheduler-retry`: the fault is cleared (`{"publish":"ok"}`), `retryPost` on B answers 200 and B ends `published` with `attempts` 2, `version` 2 and no `error_kind`; `retryPost` on a published post answers 409.
- `scheduler-cancel`: `cancelPost` on C answers 200, C is `cancelled`, the log has `post_cancelled` for it; a second cancel answers 409.
- `scheduler-reschedule`: `reschedulePost` on D to 50 minutes ahead answers 200, D stays `scheduled` with version 2 and the new time, and the log has `job_started` for `publish-<id>-v2`; a time 5 seconds ahead answers 400.
- `scheduler-registrations`: `/channels` has `<span>1 queued</span>` (D is the only scheduled post); `deleteVideo` answers 409 while D uses the video and the row stays; two `published` posts with an external id and a time (the rows `listPublishedPosts` reads; the function has no HTTP route, its unit test covers the call itself).
- `scheduler-deletion`: `requestAccountDeletion` answers 200, the workspace and every `post` row are gone within 90 seconds, and the log has `post_cancelled` for D; `scheduler-logs` also fails if D was published.
- `scheduler-logs` (REQ-053): the captured dev server log has `post_scheduled`, `post_claimed`, `post_published`, `post_failed`, `post_retried` and `post_cancelled`, and none of the caption text, the run tag, `fake-at-`, `fake-rt-`, `accessToken`, `refreshToken`, an `options` or `caption` field or the option value.
- `scheduler-coverage`: `pnpm vitest run --coverage` limited to `packages/scheduler/src` reports at least 80% lines.

## Driving it

Preconditions: launched and doctor ok; `COMPOSE_PROJECT_NAME` set to the compose project that runs Postgres; Node 22.18 or newer (the MP4 builder) and `python3`. Port 5173 busy (a `pnpm dev`): `launch` refuses; start `pnpm exec vite dev --port 5199 --strictPort` in `apps/web` by hand with `BETTER_AUTH_URL` pinned by `scripts/pin-auth-url.sh`, write its pid to `evidence/.state/pid` and the old URL line to `evidence/.state/auth-url`, and `cleanup` restores them.

Failure checks: `VERIFY_SCHEDULER_BREAK=nopublish` sets the publish fault before post A is due (fails `scheduler-publish`); `VERIFY_SCHEDULER_BREAK=captionlog` appends a log line with post A's caption to the captured log (fails `scheduler-logs`).

Browser flows: `apps/web/e2e/composer-*.spec.ts`, `queue-*.spec.ts`, `scheduler-deletion.spec.ts` at 390px and 1280px with axe in both themes.

## Gotchas

- Fake faults are global in KV for one hour; each step sets and clears its own, and `fail` clears the publish fault.
- The drive waits for real time: post A is due 65 seconds after `scheduler-schedule`, post B 150 seconds after. B's fault is set after A has published, so A does not consume it.
- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
