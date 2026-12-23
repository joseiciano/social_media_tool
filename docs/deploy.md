# Deploy

`pnpm run deploy` (not `pnpm deploy`, which is a built-in pnpm command) runs `scripts/deploy.sh`:

1. `pnpm build`
2. `pnpm db:migrate` against the `DIRECT_DATABASE_URL` in your shell (never `.dev.vars`; the command stops if it is empty)
3. `wrangler deploy -c dist/app_jobs/wrangler.json` in `apps/web` (Jobs Worker first, because the Web Worker binds its Workflows with `script_name`)
4. `wrangler deploy` in `apps/web` (Web Worker, read from `.wrangler/deploy/config.json`)

Check without changing anything: `DEPLOY_DRY_RUN=1 pnpm run deploy`. It builds, skips the migration, and runs both `wrangler deploy` steps with `--dry-run`.

## Do once before the first deploy

1. Log in: `pnpm exec wrangler login`.
2. KV namespace: `pnpm exec wrangler kv namespace create HEARTBEAT_KV`. Put the returned id in `kv_namespaces[0].id` in both `apps/jobs/wrangler.jsonc` and `apps/web/wrangler.jsonc` (now the placeholder `00000000000000000000000000000000`).
3. R2 bucket: `pnpm exec wrangler r2 bucket create app-media`, or change `bucket_name` in both files to your bucket.
4. Rate Limiting: `namespace_id` `1001` (`AUTH_IP_LIMIT`) and `1002` (`SIGNIN_EMAIL_LIMIT`) in `apps/web/wrangler.jsonc` are numbers you choose. Each must be unique in your Cloudflare account; change them if another Worker already uses them.
5. Neon: create the project. `DATABASE_URL` is the pooled URL (host ends in `-pooler`). `DIRECT_DATABASE_URL` is the direct URL.
6. Set these on both Workers (`app-web` and `app-jobs`). Use `--name` for the Worker; answer yes if Wrangler offers to create the Worker:
   - `pnpm exec wrangler secret put DATABASE_URL --name app-web` (and `--name app-jobs`)
   - `pnpm exec wrangler secret put BETTER_AUTH_SECRET --name app-web` (and `--name app-jobs`): the same value on both Workers
   - `pnpm exec wrangler secret put BETTER_AUTH_URL --name app-web` (and `--name app-jobs`): the public origin, for example `https://app.example.com`, the same value on both Workers
   - `pnpm exec wrangler secret put TOKEN_ENCRYPTION_KEY --name app-web` (and `--name app-jobs`): the same value on both Workers. Make it with `openssl rand -base64 32`. For a rotation, put the old value in `TOKEN_ENCRYPTION_KEY_PREVIOUS` on both Workers.
   - `pnpm exec wrangler secret put MEDIA_LINK_KEY --name app-web` (and `--name app-jobs`): the same value on both Workers. Make it with `openssl rand -base64 32`. It signs the temporary public video links. A new value stops every link made with the old one.
   - `pnpm exec wrangler secret put LEGAL_OPERATOR_NAME --name app-web`: the person or company that runs the tool, shown on `/privacy` and `/terms`. Web Worker only. A missing value stops the Worker.
   - `pnpm exec wrangler secret put LEGAL_CONTACT_EMAIL --name app-web`: the contact email shown in the footer and on both legal pages. Web Worker only.
   - `pnpm exec wrangler secret put BLUESKY_CLIENT_PRIVATE_JWK --name app-web` (and `--name app-jobs`): the same value on both Workers. Skip it to leave Bluesky off. Make it with `node packages/connections/scripts/make-bluesky-key.mjs`, which prints one ES256 JWK with a `kid`. The Web Worker serves the public half at `<BETTER_AUTH_URL>/connect/bluesky/client-metadata.json`. Rotation: add the new public key to the metadata, switch the secret, remove the old public key later. Local dev on `http://localhost` needs no key (loopback client). Never set the example key from `.dev.vars.example` in production: it is public.
   - `pnpm exec wrangler secret put YOUTUBE_CLIENT_ID --name app-web` (and `--name app-jobs`) and the same for `YOUTUBE_CLIENT_SECRET`: the OAuth client of your Google Cloud project, the same values on both Workers. Skip both to leave YouTube off; setting only one stops the Worker. If the Google project is in "Testing" status, also put `YOUTUBE_OAUTH_TESTING` with the value `1` on both Workers (refresh tokens then last 7 days). Never set the fake values from `.dev.vars.example` in production.
   - `pnpm exec wrangler secret put LINKEDIN_CLIENT_ID --name app-web` (and `--name app-jobs`) and the same for `LINKEDIN_CLIENT_SECRET`: the client id and primary client secret of your LinkedIn app (products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn"), the same values on both Workers. Skip both to leave LinkedIn off; setting only one stops the Worker. Never set the fake values from `.dev.vars.example` in production.
   - `pnpm exec wrangler secret put X_CLIENT_ID --name app-web` (and `--name app-jobs`) and the same for `X_CLIENT_SECRET`: the OAuth 2.0 Client ID and Client Secret of your X app (type "Web App, Automated App or Bot", a confidential client), the same values on both Workers. Add `<BETTER_AUTH_URL>/connect/x/callback` as a callback URL in the X app, with exactly the scopes `tweet.read`, `tweet.write`, `users.read`, `media.write` and `offline.access`. X's API is pay-per-use and prepaid: buy credits in the X developer console before the first post, or every X call fails with a credits message. Skip both to leave X off; setting only one stops the Worker. Never set the fake values from `.dev.vars.example` in production.
   - `pnpm exec wrangler secret put X_MONTHLY_LIMIT_USD --name app-web` (and `--name app-jobs`), optional: the tool's X spend limit for a month in US dollars, the same value on both Workers. Default 25; a value that is not a positive number also means 25. The tool counts every priced X call (post create $0.015, post read $0.005 per post, user read $0.010) and stops at the limit; metrics reads stop at 80% so the last 20% stays for posting. The count can trail by a few calls, so also set X's own spend cap in the X developer console to the same amount (25 unless you changed the value): that is the hard limit. The live check in `packages/connections/src/providers/x/README.md` is for the operator; run it once with a real X app before launch.
   - `pnpm exec wrangler secret put TIKTOK_CLIENT_KEY --name app-web` (and `--name app-jobs`) and the same for `TIKTOK_CLIENT_SECRET`: the Client key and Client secret of your TikTok developer app (products "Login Kit" and "Content Posting API" with Direct Post on), the same values on both Workers. Add `<BETTER_AUTH_URL>/connect/tiktok/callback` as a redirect URI of the app, with exactly the scopes `user.info.basic`, `user.info.stats`, `video.publish` and `video.list` (HTTPS and static; TikTok does not take a changing URI). The answers for TikTok's app review and the Content Posting API audit are in `APP-REVIEW.md` in the knowledge base (`provider-tiktok/`). Skip both to leave TikTok off; setting only one stops the Worker. Never set the fake values from `.dev.vars.example` in production. The live check in `packages/connections/src/providers/tiktok/README.md` is for the operator; run it once with a real TikTok app and sandbox before launch.
   - `pnpm exec wrangler secret put TIKTOK_AUDITED --name app-web` (and `--name app-jobs`), optional: set it to `1` only after TikTok has audited the app for public posts. Until then TikTok posts from this tool are private and the composer offers only "Only me".
   - `pnpm exec wrangler secret put BUFFER_CLIENT_ID --name app-web` (and `--name app-jobs`) and the same for `BUFFER_CLIENT_SECRET`: the Client ID and Client Secret of a private (confidential) app client made in Buffer under Settings, API, App Clients, the same values on both Workers. Add `<BETTER_AUTH_URL>/connect/buffer/callback` as a redirect URI (HTTPS only, also for localhost), with exactly the scopes `account:read`, `posts:read`, `posts:write` and `offline_access` (enable `offline_access` on the client too). Skip both to leave Buffer off; setting only one stops the Worker. The real Buffer adapter is used only when `DEV_ROUTES` is not `1`; with `DEV_ROUTES=1` the Fake Buffer is used and these keys are ignored. Never set fake values in production.
   - Before launch, replace `NEON_RESTORE_WINDOW` in `apps/web/src/legal/effective-dates.ts` with the production Neon project's restore window, and update the effective date.
7. Export `DIRECT_DATABASE_URL` in the shell that runs the deploy. Do not store it in a file the deploy reads.

Never set `DEV_ROUTES` on either Worker. `wrangler deploy` does not upload `.dev.vars`.

## Workflow retention

Each Workflow binding in both Wrangler configs sets `default_retention` with `success_retention` and `error_retention` of `"30 days"`. This is in config, not the dashboard. Retention above 7 days needs the Workers Paid plan. Instances that set their own `retention` override it.

## Check after the first real deploy

- `packages/jobs/src/job-binding.ts` maps Workflows errors by the text `instance.not_found` and `instance.already_exists`. Only local Miniflare has been checked. Start a job twice with the same id and read a missing id on the deployed Worker, and confirm the production error text still contains those strings.
- The `NOOP_WORKFLOW` binding and the `JOBS` service binding (`DevTimers`) ship to production. Their routes and methods return 404 or refuse when `DEV_ROUTES` is not `1`. Confirm `GET /__dev/db` returns 404 on the deployed URL.
- About 5 minutes after the deploy, `GET /health` on the Web Worker returns 200 with a fresh heartbeat. This shows that the Cron Trigger runs and the KV namespace id is correct.
- Neon compute suspends within 10 minutes of the last request (spec success criterion 11). Check it in the Neon console. If it does not suspend, the spec's fallback is the Neon Launch plan.
- If the Web Worker deploy fails after the Jobs Worker deploy succeeded, fix the cause and run `pnpm run deploy` again. Migrations already applied are skipped, and the new Jobs Worker works with the old Web Worker. Migrations run before both deploys, so each migration must also work with the Workers that are live now.
- The Cron Trigger `*/5 * * * *` is on the Jobs Worker. `wrangler deploy --dry-run` does not print it; read it in the built `apps/web/dist/app_jobs/wrangler.json` or in the dashboard after deploy.
