# Password reset through the mail stub

With `DEV_ROUTES=1` (local dev, `pnpm preview`, the verify run) a user opens `/forgot-password`, enters an email, and gets a reset link in the dev server terminal and in the in-memory mail record (`GET /__dev/mail?to=<email>`). The link sets a new password once and is valid for 1 hour. Without `DEV_ROUTES=1` (a deployed Worker) Better Auth answers `RESET_PASSWORD_DISABLED` and the sign-in page has no "Forgot password?" link.

## Sub-features

- `reset-link`: the request returns the same 200 for a registered and an unknown email; the mail is on `BETTER_AUTH_URL` (the verify run pins it to `http://localhost:5199`), never on the request host; the dev log prints To, Subject and the link.
- `reset-once`: opening the link redirects to `/reset-password?token=...`; the new password works, the old one gets 401; a second use returns 400 `INVALID_TOKEN`.
- `reset-pages`: `/sign-in` shows "Forgot password?"; `/forgot-password` and `/reset-password` render in light and dark.
- `reset-expiry`: covered by `packages/auth/src/reset-password.test.ts` (moves `expiresAt` into the past with SQL). Not driven here.
- `reset-disabled`: covered by the same test and by `pnpm test:e2e` (preview with `DEV_ROUTES` unset is not run); to drive by hand, remove `DEV_ROUTES=1` from `apps/web/.dev.vars`, restart, and expect no link on `/sign-in` and "Password reset is not available." on `/forgot-password`.

## How to get to it (user POV)

- Open `http://localhost:5199/sign-in`, click "Forgot password?", enter the email, read the link in the dev server log, open it, set a password.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `reset-link`, `reset-once` and the page checks: run `verify.sh reset`. Expect `PASS reset`.
- The browser round trip: `pnpm test:e2e` (`apps/web/e2e/reset-password.spec.ts`), light and dark axe included.

## Gotchas

- `launch` pins `BETTER_AUTH_URL` in `apps/web/.dev.vars` to the verify port; `cleanup` restores the old line. Origins other than `BETTER_AUTH_URL` are rejected on cookie-carrying requests.
- The mail record lives in the Worker's memory and clears on restart.
