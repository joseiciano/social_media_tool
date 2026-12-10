# Home page and legal pages

A signed-out visitor opens `/` and sees the home page: "Social Media Tool", one sentence about the platforms, what the tool does, how posting works, "Sign up" and "Sign in" buttons and a footer with the Privacy Policy, Terms of Service and contact email. `/privacy` and `/terms` are public. Signed in, `/` goes to `/channels`.

## Sub-features

- `home-render`: signed-out `/` answers 200 (no redirect) with the h1, the platform sentence, the "How posting works" text, "Sign up" and "Sign in" links, no form field and the footer links.
- `home-tailwind`: Tailwind utility classes compile and apply.
- `home-legal`: `/privacy` has 11 sections and `/terms` has 10, each with the operator name from `LEGAL_OPERATOR_NAME` and the email from `LEGAL_CONTACT_EMAIL`; Terms name Illinois law.
- `home-footer`: `/sign-in`, `/sign-up`, `/forgot-password` and `/reset-password` carry the footer; `/sign-up` shows "By signing up, you agree to the Terms of Service and the Privacy Policy." with both links. Settings has the two links at the bottom (drive it in Chrome).
- `home-dark`: `dark` class on `<html>` switches colors; the screenshots set the dark color scheme.

## How to get to it (user POV)

- Open `http://localhost:5199/` signed out. Click "Privacy Policy" or "Terms of Service" in the footer.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok; `apps/web/.dev.vars` has `LEGAL_OPERATOR_NAME` and `LEGAL_CONTACT_EMAIL` (copy from `.dev.vars.example`).

- `home-render`, `home-tailwind`, `home-legal`, `home-footer`: run `verify.sh home`. Expect `PASS home` and 16 screenshots `home-{root,privacy,terms,sign-up}-{390,1280}-{light,dark}.png` in the evidence folder. Open at least one light and one dark image of each page and look at them.
- Signed-in redirect: sign up (`verify.sh signup`), then open `/` in Chrome. Expect `/channels`.

## Gotchas

- The page text and the footer come from `apps/web/src/legal/`. A text change there also changes the effective date in `effective-dates.ts`.
- Dark screenshots use Playwright `colorScheme`. The theme script reads the system scheme when no choice is stored.
- The Privacy Policy shows a marked placeholder for the database backup window until the operator sets it.
