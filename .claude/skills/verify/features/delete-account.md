# Delete account (Settings)

`/settings` has a third section, "Delete account", with a red border and a "Delete account…" button. The button opens a modal dialog named "Delete account": the summary lines from every registered module (`getAccountDeletionSummary` runs each `summarize` for the session workspace; only the `profiles` line exists today, and a count of 0 is hidden), then "Your sign-in email and password are deleted." and "Posts that are already published stay on the platforms. Delete them there if you want them gone." Below: a field "Type <email> to confirm", a "Password" field, "Cancel" and "Delete account permanently". The delete button stays disabled until the typed email equals the session email exactly (no trimming, case sensitive) and the password is not empty. A wrong password shows "Password is incorrect." under the password field and deletes nothing. A failed start shows "Account deletion could not start. Try again." and the user stays signed in. A correct request ends on `/sign-in?notice=account-deleted`, which shows "Account deletion started. Your data is deleted in the background. You cannot sign in to this account again." (the `notice` value is a fixed key; any other value is dropped). Signing in to a workspace with a pending deletion shows "This account is being deleted." (403 `ACCOUNT_DELETION_PENDING`); once the Workflow has removed the user, "Incorrect email or password.".

## Sub-features

- `delete-dialog`: summary line "1 profile is deleted." for a new account, both fixed sentences, Escape and Cancel close the dialog and focus returns to "Delete account…", Tab and Shift+Tab stay inside.
- `delete-gate`: button disabled until exact email and non-empty password.
- `delete-wrong-password`: error text, dialog stays open, the account still signs in after a reload.
- `delete-done`: lands on sign-in with the notice; signing in with the old password fails.
- `delete-notice`: `/sign-in?notice=account-deleted` shows the message; `?notice=anything-else` shows nothing.

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`, open the account button, choose Settings, scroll to Delete account. Compare with `apps/web/shell_prototype.html?variant=A`.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok. The deleted account is gone for good: sign up a fresh one for each drive.

- Over HTTP: `verify.sh deletion-request` covers the server function and the sign-in block (`features/account-deletion.md`).
- Behavior: `pnpm test:e2e` (`apps/web/e2e/delete-account.spec.ts`) at 390px and 1280px: dialog content, focus trap and Escape, the disabled gate, wrong password, failed start (mocked 503), the full delete and the failed old-password sign-in, the notice, and axe in both themes with the dialog closed and open.
- In a browser: do the manual check above and view a screenshot of the dialog in light and dark at 390px and 1280px.

## Gotchas

- Wait for `networkidle` after opening Settings before clicking, or the click lands before hydration.
- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
- The wrong-password drive logs one 400 in the browser console; that is the expected response.
