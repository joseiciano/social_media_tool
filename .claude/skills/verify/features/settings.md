# Settings and dark mode

`/settings` (from the account menu) has Appearance (a "Dark mode" switch, `role="switch"`) and Account (the email, "Reset password" only when reset is on, "Sign out") sections. The third section, Delete account, is in `features/delete-account.md`. An inline script in the document head sets the `dark` class on `<html>` before first paint: a value stored under `localStorage` key `theme` wins, otherwise `prefers-color-scheme`. The sign-in, sign-up, forgot-password and reset-password pages show a small switch at the top right.

## Sub-features

- `settings-page`: Appearance, Account and Delete account sections, exact button names.
- `theme-persist`: switch on, reload, still dark; no flash.
- `theme-signed-out`: the top right switch on the four signed-out pages.
- `settings-reset`: "Reset password" sends the link to the signed-in email and shows "We sent a reset link to ...".

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`, open the account button, choose Settings.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- Over HTTP: run `verify.sh settings`. Expect `PASS settings`.
- Behavior: `pnpm test:e2e` (`apps/web/e2e/theme.spec.ts`) at 390px and 1280px: toggle, reload, device setting, stored choice, head script without app scripts, blocked storage, switch on each signed-out page, axe on Settings in both themes. In Chrome MCP, emulate dark, open `/sign-in` and see dark with no flash, sign up, open Settings, switch dark mode off, reload and see light. Compare with `apps/web/shell_prototype.html?variant=A`.

## Gotchas

- Wait for `networkidle` before clicking the switch on a freshly loaded page, or the click lands before hydration.
- "Reset password" is hidden when no mail transport exists (`getResetEnabled` is false).
- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
