# Signed-in shell

A signed-in user sees a 240px sidebar from 768px up, or a top bar with a menu button below that. The sidebar has the logo, an empty primary-action slot, Channels, Queue, Media and Insights (`aria-current="page"` on the current one), a Profiles slot hidden while empty, and the account button. `/` goes to `/channels`; `/settings` is described in `features/settings.md`.

## Sub-features

- `shell-layout`: sidebar at 1280px; top bar and menu button at 390px.
- `shell-nav`: four areas, exact empty state text, `aria-current="page"`.
- `shell-account-menu`: button shows the email; menu opens upward with the email, Settings and Sign out; closes on Escape and outside click.

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`; you land on `/channels`.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `shell-nav` over HTTP: run `verify.sh shell`. Expect `PASS shell`.
- `shell-layout` and `shell-account-menu`: `pnpm test:e2e` (`apps/web/e2e/shell.spec.ts`) at 390px and 1280px with axe in both themes. In Chrome MCP, resize to 1280 and 390, sign up, click each nav link, open the account button, press Escape, click outside, and screenshot. Compare with `apps/web/shell_prototype.html?variant=A`.

## Gotchas

- Wait before every screenshot: after sign-up wait for `nav[aria-label=Main]` (or the `/channels` URL and the "Channels" h1), and wait the same way after every navigation. Wait for `networkidle` on `/sign-up` before typing, or the form submits natively before hydration. A screenshot taken straight after the click shows the sign-up page mid-submit.

- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
- At 390px the sidebar, and so the account button, shows only after the menu button is pressed.
