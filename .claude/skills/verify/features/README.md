# Web app verification map

Maintained source for verifying user-facing behavior. Drive through `../scripts/verify.sh`.

## Baseline preconditions

- Run `verify.sh launch`, then `verify.sh doctor`; require "doctor ok".
- Never drive an instance this run did not start.
- Report an unreachable path with the command tried and the unmet precondition.

## Features

- Home page: styled TanStack Start page served by the web Worker. `features/home-page.md`
- Workflow smoke: web Worker creates and reads a no-op Workflow in the Jobs Worker. `features/workflow-smoke.md`
