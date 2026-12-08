---

name: verify
description: Drive the social media tool web app (TanStack Start web Worker plus Jobs Worker, run by Vite) in a browser and over HTTP to prove a change works. Use after changing apps/web or apps/jobs, or when asked to run the app and confirm it.
---

# Verify the web app

Surface: web UI served by the web Worker on a Vite dev server, with the Jobs Worker as an auxiliary Worker. Feature recipes are in `features/README.md`; read it first.

## Launch

All commands run from the repo root through one helper:

```
.claude/skills/verify/scripts/verify.sh launch
```

- Copies `.dev.vars.example` to `.dev.vars` in `apps/web` and `apps/jobs` when missing (both gitignored).
- Starts `vite dev` in `apps/web` on port `5199` (`VERIFY_PORT` overrides) with `--strictPort`.
- Ready means `GET /` returns 200. The script waits up to 60 seconds.
- Refuses to start when the port is taken: never drive an instance you did not start.
- Miniflare state lives in `apps/web/.wrangler/` and is shared with a normal `pnpm dev`. Do not run both at once.
- Postgres and Docker are not part of the app yet; no seed data is needed.

## Doctor

```
.claude/skills/verify/scripts/verify.sh doctor
```

Read-only. Checks that the recorded PID is alive, the port is listening, and the page contains `Social Media Tool`. Run it first when anything looks off.

## Drive

```
.claude/skills/verify/scripts/verify.sh home       # page, Tailwind, screenshot
.claude/skills/verify/scripts/verify.sh workflow   # web Worker creates and reads a Jobs Worker Workflow
```

Each prints `PASS ...` or fails with a non-zero exit. For anything beyond these, use the Chrome MCP tools against `http://localhost:5199` and prefer ARIA roles and accessible names.

## Evidence

Written to `.claude/skills/verify/evidence/<run id>/` (gitignored): `dev-server.log`, `home.html`, `styles.css.js`, `home-light.png`, `workflow-create.json`, `workflow-status.json`.

- Drive the real routes. `/__dev/workflows` is the shipped dev route (needs `DEV_ROUTES=1`, set by `.dev.vars.example`), not a test-only hook.
- Report the PASS lines plus the evidence path. Look at the screenshot; a PASS line alone does not show the page is styled.

## Cleanup

```
.claude/skills/verify/scripts/verify.sh cleanup
```

Kills only the PID and child processes the `launch` step recorded. Evidence stays in place. `.dev.vars` files stay (gitignored).
