# Profiles list and profile filter

The sidebar lists "All profiles" and each profile of the workspace with its color dot and account count (0 until connections-core). Selecting one sets `?profile=<id>`; "All profiles" removes the parameter. Navigation links, the Settings link and the sign-in `redirect` keep the parameter. An unknown, foreign or malformed id in the address redirects to the same page without it. There is no "New profile" button yet; `createProfile` is a server function only.

## Sub-features

- `profiles-list`: "All profiles" then "My content" (emerald dot, count 0) after sign-up.
- `profiles-select`: click a row, see `?profile=<id>`, the highlight (`aria-current="true"`), and the same after reload.
- `profiles-carry`: Queue, Media, Insights, Settings and the sign-in redirect keep `?profile=<id>`.
- `profiles-fallback`: `?profile=<random uuid>` or another user's id redirects to the page without the parameter; no foreign name shows.

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`; open the menu at 390px; the Profiles list is under the navigation.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `profiles-list`, `profiles-select`, `profiles-carry` (nav links) and `profiles-fallback` over HTTP: run `verify.sh profiles`. Expect `PASS profiles`.
- Browser flow and extra profiles: `pnpm test:e2e` (`apps/web/e2e/profiles.spec.ts`) at 390px and 1280px; it creates extra profiles through the domain function `createProfile` (no UI yet). Set `PROFILE_SHOTS=<dir>` to save a screenshot of each width. Compare with `apps/web/shell_prototype.html?variant=A`.

## Gotchas

- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
- Wait for `nav[aria-label=Main]` before any screenshot.
- Page changes close the phone panel; a profile change on the same page does not.
