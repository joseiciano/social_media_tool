# Web app verification map

Maintained source for verifying user-facing behavior. Drive through `../scripts/verify.sh`.

## Baseline preconditions

- Run `verify.sh launch`, then `verify.sh doctor`; require "doctor ok".
- Docker must be running; `launch` starts Postgres and wsproxy containers.
- Never drive an instance this run did not start.
- Report an unreachable path with the command tried and the unmet precondition.

## Features

- Home page: the styled sign-in page served by the web Worker (`/` now needs a session). `features/home-page.md`
- Workflow smoke and jobs: web Worker starts, reads and cancels a no-op job (`startJob`, `getJobStatus`, `cancelJob`) in the Jobs Worker. `features/workflow-smoke.md`
- Database access: web Worker queries local Postgres through wsproxy with `getDb()` and logs one JSON line per request. `features/database-access.md`
- Sign-up: a visitor creates an account at `/sign-up`; the account gets one workspace and one profile and lands signed in. `features/sign-up.md`
- Signed-in shell: sidebar (240px) or top bar with menu (below 768px), nav with `aria-current`, empty states, account menu (Settings, Sign out), `/` to `/channels`. `features/shell.md`
- Profiles list: sidebar Profiles list (All profiles, color dot, count), the `profile` search parameter kept in nav links, the account menu and the sign-in redirect, unknown or foreign ids fall back to all. `features/profiles.md`
- Settings and dark mode: `/settings` Appearance (dark mode switch) and Account (email, Reset password, Sign out), the head script that applies the theme before first paint, and the small switch on the sign-in, sign-up and reset pages. `features/settings.md`
- Sign-in: sign-in, sign-out, the `redirect` parameter and 401 on server functions. `features/sign-in.md`
- Password reset: forgot-password and reset-password pages, the mail stub (dev log and `/__dev/mail`), one-use links, no reset without `DEV_ROUTES=1`. `features/password-reset.md`
- Account deletion: the `requestAccountDeletion` server function (wrong password, wrong email, right request, sign-in block), the `AccountDeletion` Workflow and `pnpm account:delete-retry <workspaceId>`. `features/account-deletion.md`
- Delete account (Settings): the red Delete account section, the confirmation dialog with the summary lines, the exact-email and password gate, the wrong password error, the landing on sign-in with the notice. `features/delete-account.md`
- Rate limits: the 6th sign-in per email and the 11th per IP in 60 seconds return 429 "Too many attempts. Try again in a minute."; sign-up and reset routes are limited by IP. `features/rate-limits.md`
- Health and timers: `/health` reads the KV heartbeat (503 jobs down, 200 fresh), `?deep=1` adds `SELECT 1`, `pnpm timer heartbeat` fires the timer locally. `features/health.md`
- Channels page: header, cards grouped by profile with dashed connect cards, New profile form, connect panel (profile, platform, handle hint, direct or Buffer), keyboard and focus rules. `features/channels.md`
- Channels drive: `verify.sh channels` runs the whole connections path over HTTP (Fake connect, stored secret not plaintext, token use, `refresh=reconnect` fault, reconnect, move, disconnect, revoke in the Fake calls list, Fake Buffer connect with two organizations, no token in the log). `features/channels.md`
- Media drive: `verify.sh media` runs the media library over HTTP (three-part upload and a refused non-video, row, range read, public link with no cookies, release, delete, empty storage, log lines with no mac). Dev routes `/__dev/media/keys` and `/__dev/media/link`. `features/media.md`
- Scheduler drive: `verify.sh scheduler` runs the scheduler over HTTP against the Fake platform (schedule, publish, fault, retry, cancel, reschedule, registrations, account deletion, log check, 80% coverage). `VERIFY_SCHEDULER_BREAK=nopublish|captionlog` must fail. `features/scheduler.md`
- Insights drive: `verify.sh insights` runs the metrics sync over HTTP against the Fake platform (publish to two direct accounts and a Buffer account, sweep, readings run through `/__dev/insights/read`, dashboard data, Buffer account never read, disconnect, deletion line, log check, 80% coverage). `VERIFY_INSIGHTS_BREAK=nosweep|nodone|nodisconnect|summarytext|captionlog|lowcoverage` must fail. `features/insights.md`
