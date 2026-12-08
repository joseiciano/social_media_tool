# Rate limits on auth routes

The 6th sign-in per email (`SIGNIN_EMAIL_LIMIT`) and the 11th request per IP and path (`AUTH_IP_LIMIT`: sign-in, sign-up, request-password-reset, reset-password) in 60 seconds return 429 "Too many attempts. Try again in a minute." Requests with no `CF-Connecting-IP` skip the IP limit; the email limit still applies.

## Sub-features

- `ratelimit-email`: 5 wrong sign-ins for one email return 401, the 6th returns 429 with the message.
- `ratelimit-other`: another email from another IP is not blocked.
- `ratelimit-ui`: the sign-in page shows the 429 message, not "Incorrect email or password."

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `ratelimit-email` and `ratelimit-other`: run `verify.sh ratelimit`. Expect `PASS ratelimit`. The script waits for a minute with at least 10 seconds left.
- `ratelimit-ui`: `pnpm test:e2e` (`apps/web/e2e/auth.spec.ts`).

## Gotchas

- Miniflare counts in fixed windows that start on each whole minute. Start a burst with 10 seconds or more left.
- Use a fresh email and a fresh IP per run.
- Browser requests from `localhost` send no `CF-Connecting-IP`; pass your own header with curl.
