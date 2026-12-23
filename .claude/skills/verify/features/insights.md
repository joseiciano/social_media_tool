# Insights drive

`verify.sh insights` runs the metrics sync over HTTP against the Fake platform. It signs up a throwaway user, connects two direct Fake accounts (ada, bob) and one Fake Buffer account, uploads one video, schedules one post to the three accounts (due in 65 seconds), and prints one `PASS <step>` line each and `PASS insights`, or `FAIL insights step <step>: <what>` with exit 1. It takes about 2 minutes.

## Steps

- `insights-publish`: `schedulePosts` with three targets answers 200; the three posts reach `published` with an external post id; `published_via` is `api`, `api` and `buffer`.
- `insights-sweep`: `POST /__dev/timers/metrics-sweep` answers 200 with `ran` true; the workspace has 8 `pending` post readings (keys `1h`, `24h`, `7d`, `30d` for each direct post, all due at minute 7) and 2 `pending` follower plans; the dev server log has 10 `metrics_planned` lines for the workspace and one `metrics_sweep` line; a second sweep leaves the 8 rows and logs no `metrics_planned` for the workspace.
- `insights-buffer`: no follower plan and no reading for the Buffer account or its post; `/__dev/fake-platform/calls` lists no `metrics` call for the Buffer credential; the dashboard row shows dashes (checked in `insights-dashboard`, printed after it).
- `insights-readings`: each pending reading runs now through `POST /__dev/insights/read` (`{ postId, sampleKey }` or `{ channelId }`; the workspace comes from the session). Six post readings end `done` with the Fake's 100 views, 10 likes, 2 comments and 1 share and a `captured_at`; two follower readings store 1000; the plans move to the next attempt. With the Fake `metrics` fault `permanent`, ada's `7d` ends `skipped` / `rejected`; with `reconnect`, her `30d` ends `blocked` / `reconnect_needed`. A reading that is `done` answers 404 when started again.
- `insights-dashboard`: the `getInsights` server function (id read from `/src/server/insights.ts`, a GET with the payload in the query) for all profiles and 30 days gives tiles of 200 views, 20 likes and 4 comments, a chart that sums to 200, 3 posts (2 with readings, the Buffer post with no number), bob with 100 views and 1000 followers, ada paused, the Buffer account with dashes; a profile id of no workspace answers 404.
- `insights-disconnect`: `disconnectChannel` on ada answers 200; her post readings, follower plan and follower readings are gone at once; bob's 4 post readings and follower reading stay.
- `insights-deletion`: `getAccountDeletionSummary` says "Metric history of 1 post and 1 account is deleted." (bob's); `requestAccountDeletion` answers 200, the workspace and every row of `post_metric_sample`, `channel_metric_plan` and `channel_metric_sample` are gone within 120 seconds.
- `insights-logs`: the dev server log has `metrics_planned`, `metrics_read_done`, `metrics_read_skipped`, `metrics_read_blocked` and `metrics_sweep`; `metrics_read_no_data`, `metrics_read_lost_race` and `metrics_sweep_workspace_failed` cannot be caused over HTTP, so the step checks that `packages/insights` writes them (vitest covers them); every `metrics_*` line has only fields of the allowed list (ids, counts, platform, attempt, reason); the log holds no caption, run tag, `fake-at-`, `fake-rt-`, `accessToken`, `refreshToken`, `"caption"`, `"body"` or `Bearer`.
- `insights-coverage`: `pnpm vitest run --coverage` limited to `packages/insights/src` reports at least 80% lines.

## Driving it

Preconditions: launched and doctor ok; `COMPOSE_PROJECT_NAME` set to the compose project that runs Postgres; Node 22.18 or newer (the MP4 builder) and `python3`. Port 5173 busy (a `pnpm dev`): `launch` refuses; start `pnpm exec vite dev --port 5199 --strictPort` in `apps/web` by hand with `BETTER_AUTH_URL` pinned by `scripts/pin-auth-url.sh`, write its pid to `evidence/.state/pid` and the old URL line to `evidence/.state/auth-url`, and `cleanup` restores them.

The sweep visits every workspace of the local database, so a database with thousands of test workspaces makes `insights-sweep` slow.

Failure checks (each exits 1 with the named step): `VERIFY_INSIGHTS_BREAK=nosweep` skips the first sweep (`insights-sweep`); `nodone` sets the Fake `metrics` fault `permanent` before the readings (`insights-readings`); `nodisconnect` skips the disconnect (`insights-disconnect`); `summarytext` expects a wrong confirmation line (`insights-deletion`); `captionlog` appends a log line with the caption (`insights-logs`); `lowcoverage` raises the threshold to 101% (`insights-coverage`).

Browser flows: `apps/web/e2e/insights-*.spec.ts` at 390px and 1280px; `insights-a11y.spec.ts` runs axe in both themes on the page and both history dialogs.

## Gotchas

- Fake faults are global in KV for one hour; the drive sets and clears its own, and `fail` clears the publish and metrics faults.
- `/__dev/insights/read` is the dev route (needs `DEV_ROUTES=1`): it moves a `pending` row to its next attempt and starts that job with no wait; the sleeping instance of the old attempt exits at `isCurrent`.
- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
