# Sign-in, sign-out and protected routes

A returning user opens `/sign-in`, enters email and password, and lands on the page they asked for (or `/`, which goes on to `/channels`). Signed-out visitors to `/` or `/queue` go to `/sign-in?redirect=<path>`. Server functions answer 401 without a session.

## Sub-features

- `signin-session`: valid credentials set a session cookie with `Max-Age`; sign-out ends the session.
- `signin-generic-error`: a wrong email and a wrong password both show "Incorrect email or password."
- `signin-redirect`: `/queue` signed out redirects to `/sign-in?redirect=%2Fqueue` and returns there after sign-in; `https://evil.example`, `//evil.example` and `/\evil.example` go to `/`.
- `signin-401`: a server function call with no session returns 401.

## How to get to it (user POV)

- Open `http://localhost:5199/sign-in`, or `/queue` while signed out.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `signin-session`, `signin-generic-error` and the redirect to sign-in: run `verify.sh signin`. Expect `PASS signin`.
- `signin-redirect` and `signin-401` in a browser: `pnpm test:e2e` (`apps/web/e2e/auth.spec.ts`) drives them at 390px and 1280px. In Chrome MCP, sign up at `/sign-up`, click Sign out, open `/queue?profile=all`, sign in, expect the URL `/queue?profile=all`. Open `/sign-in?redirect=//evil.example`, sign in, expect `/`.

## Gotchas

- Use a fresh email for each run.
- Server function URLs (`/_serverFn/<id>`) are only discoverable from the page's network requests, and need the `x-tsr-serverFn: true` and `Origin` headers.
