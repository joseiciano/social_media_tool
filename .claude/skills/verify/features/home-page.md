# Home page

A visitor opens `/sign-in` (the root `/` redirects there when signed out) and sees the heading "Sign in" styled by Tailwind, in light or dark scheme following the system.

## Sub-features

- `home-render`: heading and intro text render on the server.
- `home-tailwind`: Tailwind utility classes compile and apply.
- `home-dark`: `dark` class on `<html>` switches colors (the switch UI comes in a later ticket).

## How to get to it (user POV)

- Open `http://localhost:5199/sign-in`.

## Driving it with verify.sh and Chrome

Preconditions: launched and doctor ok.

- `home-render` and `home-tailwind`: run `verify.sh home`. Expect `PASS home` and `home-light.png` showing a bold heading and grey intro text.
- `home-dark`: in Chrome MCP, run `document.documentElement.classList.add("dark")` and screenshot. Expect a near-black background and light text.

## Gotchas

- The headless screenshot uses the system color scheme, so it shows light unless macOS is in dark mode.
