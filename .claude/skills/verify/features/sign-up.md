# Sign-up

A new visitor opens `/sign-up`, enters an email and a password of 12 or more characters, and lands on `/` signed in. The account gets one workspace ("My workspace") and one profile ("My content", emerald), created by the `create_workspace_for_user` trigger.

## Sub-features

- `signup-account`: valid sign-up creates the user, a session cookie, one workspace and one emerald profile.
- `signup-errors`: invalid email, password under 12 characters, and a registered email each show their message.
- `signup-country-block`: a sign-up from the EU, EEA or UK gets 403 "Social Media Tool is not available in your country yet." and no user row. The check reads `request.cf.country`, which the dev server does not set from a client request, so it is proved at the integration level only (`packages/auth/src/sign-up-block.test.ts`) and in Playwright with a mocked 403 (`apps/web/e2e/sign-up.spec.ts`). `verify.sh signup` proves the other half: a dev request with no country still creates the account.
- `signup-landing`: after sign-up the user lands on `/channels` with the email in the account button.

## How to get to it (user POV)

- Open `http://localhost:5199/sign-up`.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `signup-account`: run `verify.sh signup`. Expect `PASS signup`.
- `signup-errors` and `signup-landing`: in Chrome MCP, open `/sign-up`. Submit "not-an-email" with "short": expect the two field errors. Submit a new email with a 12+ character password: expect the URL `/channels` and the email in the account button (open the menu button first at 390px). Sign out by clearing cookies, repeat the same email: expect the alert "This email is already registered. Sign in instead."

## Gotchas

- Use a fresh email for each run; accounts stay in the local database until `pnpm db:reset`.
- Use the Sign out button (or clear cookies) to leave the session.
