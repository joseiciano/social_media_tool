# X provider: operator live check

Agents do not run this. It needs a real X developer app, prepaid X API credits, a test X account, an HTTPS tunnel (if X refuses `localhost`) and short MP4 files. The unit and integration tests use a fake (`fake-x.ts`) and make no live call. Every call in this check costs real money, so keep the spend cap in "Before you start" in place.

Open items this check closes are marked **[open]**. Each one is a small fix in one place if the result differs from the code. Do not log a token, authorization code, code verifier or client secret while you record a result: log shapes, status codes and field names only.

## Before you start

1. In the X developer console, create a project and an app. Set up user authentication: type "Web App, Automated App or Bot" (a confidential client), permissions "Read and write". Copy the OAuth 2.0 Client ID and Client Secret.
2. Add the callback URL `<BETTER_AUTH_URL>/connect/x/callback`. The adapter asks for exactly five scopes: `tweet.read`, `tweet.write`, `users.read`, `media.write`, `offline.access`. Adding a scope needs an ask first.
3. Buy prepaid credits in the console. Start with a small amount (the whole check below costs well under one dollar).
4. **Set the spend cap in the X developer console to 25 US dollars (the default of `X_MONTHLY_LIMIT_USD`), or to the value you set for `X_MONTHLY_LIMIT_USD`.** Both numbers must match. The tool's counter is a guard that can trail by a few calls (KV is eventually consistent); X's cap is the hard limit. Confirm the cap is saved before you make any call.
5. Set `X_CLIENT_ID` and `X_CLIENT_SECRET` on both Workers (same values). In dev, uncomment the lines in `apps/web/.dev.vars` and `apps/jobs/.dev.vars`. Leave `X_MONTHLY_LIMIT_USD` unset (25) for now.
6. Try `http://localhost:<port>` first (section 1, item 3). If X refuses it, run `pnpm tunnel`, set `BETTER_AUTH_URL` to the tunnel's HTTPS address and add that exact callback URL in the app.
7. Have a short MP4 (H.264 and AAC, 5 to 30 seconds), a second MP4 over 8 MiB so the upload has more than one segment (segments are 4 MiB; four per step), and an MP4 longer than 140 seconds and shorter than 20 minutes.
8. Note the console's charges and the counter before you start. Read the counter in the `HEARTBEAT_KV` namespace (locally with `pnpm exec wrangler kv key get --binding HEARTBEAT_KV --local` and the key; in production in the Cloudflare dashboard) (key `x-spend:<YYYY-MM>`, value in thousandths of a dollar: post create 15, post read 5, user read 10).

## 1. Connect an account

1. Channels, choose X, "Connect directly". X asks you to sign in and allow the app. Allow it.
2. Expect: one card with `@username`. The adapter made one token call and one `GET /2/users/me` (a priced user read, $0.010). Expect the counter to read 10.
3. **[open] `http://localhost` callbacks.** Record whether X accepted a `http://localhost` callback URL when you saved it in the console and at sign-in. No code depends on the answer. If X refuses, use the tunnel (Before you start, item 6).
4. **[open] The token request shape.** The code exchange sends `Authorization: Basic base64(client_id:client_secret)` and also a form body with `code`, `redirect_uri`, `code_verifier`, `grant_type=authorization_code` and `client_id` (`oauth.ts`). Confirm X takes this. If X rejects a body `client_id` next to Basic (a 400 or 401 at connect), remove `client_id` from the form body in `oauth.ts` (three places: code exchange, refresh, revoke). If X rejects Basic, send the credentials in the body instead.
5. **[open] The token answer.** Record the field names and values' shape (never the tokens): `token_type`, `access_token`, `expires_in` (expect 7200), `scope` (expect the five scopes, space separated), `refresh_token`. If `refresh_token` is missing, connect fails with "X did not grant long-lived access. Nothing was connected." and the app needs `offline.access` enabled.
6. **[open] The `users/me` answer shape.** The adapter reads `data.id`, `data.name` and `data.username`. Record the answer's field names. If a field has another name, fix the Zod schema in `oauth.ts`.
7. Reconnect once while still signed in on X: expect one click and no second card.

## 2. Refresh

1. **[open] Are refresh tokens single-use?** X's docs do not say for OAuth 2.0 (the OAuth 1.0a page says single-use). The adapter treats them as single-use: it stores the new refresh token on every refresh. To check, wait for the access token to near its end (2 hours), or in the database set the credential's `access_expires_at` to a minute ahead. Let the tool refresh once (a scheduled post or a metrics read triggers it). Record: (a) the refresh answer has a new `refresh_token` (single-use) or none (reusable; the adapter then keeps the old one); (b) whether the old refresh token still works afterwards. Never print the tokens; compare their lengths and whether they differ.
2. Expect no priced call at refresh, and the counter unchanged.
3. Expect no `x_*` log line that holds a token.

## 3. Publish a video

1. Schedule the short MP4 to the X card. Caption `X live check 1 https://example.com done`. The URL counts 23 characters, so the caption counts 43.
2. Expect the status to go through `initialize`, `append 1`, `finalize`, a few `processing <n>` waits (5, 8, 12, 17 seconds ...) and `post`, and end as published. Open the post URL `https://x.com/<username>/status/<id>`. Expect your video and caption.
3. **[open] The empty finalize body.** The adapter sends `POST /2/media/upload/<id>/finalize` with an empty body. If X answers 400 or 415 at `finalize`, send `{}` as JSON and record it.
4. **[open] The multipart append shape.** The adapter sends `POST /2/media/upload/<id>/append` as `multipart/form-data` with fields `segment_index` and `media` (the raw bytes). Publish the second, larger MP4 (more than one segment). Expect every segment accepted. If X answers 400 or 415 at `append`, record the error and the shape X wants (the docs' JSON form uses base64 `media`); fix `media-upload.ts`.
5. **[open] X's real media error names.** The adapter maps these `processing_info.error.name` values: `InvalidMedia`, `UnsupportedMedia`, `InvalidInput`, `InternalError`, `Timeout`. Any other name gives "X could not process this video." and a log line `x_media_processing_failed` with `code` and `name` (the name only when it is one plain word; otherwise `other`). Publish a file X cannot process (for example an MP4 with only an audio track, or a text file renamed `.mp4`). Record `code`, `name` and the message from the log line. Add every real name to `SENTENCES` in `processing.ts`.
6. **[open] Duration over 140 seconds (spec Open Question 2).** Publish the video longer than 140 seconds. If X takes it, the 20-minute rule (`maxDurationSeconds: 1200`) stands. If X refuses it, set `maxDurationSeconds` to 140 in `video-rules.ts` and update the Media page test. This blocks launch only.
7. Part resend: stop the network for about 30 seconds in the middle of the multi-segment upload. Expect the step to send its segments again with the same index and end with one post.
8. A long wait: expect the post to wait at most 30 minutes in total for processing, then fail with "X did not finish processing this video within 30 minutes. Check X before you retry."
9. Idempotency: the `post` step is never retried after an unknown outcome. Do not test this live (it makes a second post).

## 4. Metrics

1. After the post is a few minutes old, trigger an insights sync for it. Expect views, likes, comments and shares for the post and the follower count for the account.
2. **[open] The `public_metrics` shape.** The adapter reads `public_metrics` of `GET /2/tweets?ids=...&tweet.fields=public_metrics`: `impression_count`, `like_count`, `reply_count`, `retweet_count`, `quote_count`. Record the exact field names and types. Shares is `retweet_count` plus `quote_count`. For the account it reads `GET /2/users/<id>?user.fields=public_metrics` and `followers_count`. If a name is different, fix the Zod schema in `metrics.ts`.
3. Cost: post read is $0.005 per id, user read $0.010. Compare the counter's growth with the console's charge for these calls (section 6).
4. **[open] Does X bill missing ids?** Ask for two ids in one call: your post's id and a deleted or invalid post id. The tool counts every id asked (so it over-counts, never under-counts). Compare the counter's growth (10) with the console's charge: if X bills only the returned post (5), the counter is high by one read per missing id. Record it. The tool keeps counting by ids asked unless the difference matters.

## 5. Delete a post

1. Delete the post from section 3 through the app (the delete-post action). Expect it gone from X. Delete the same post again: expect no error (`200` or `404`).
2. **[open] Delete pricing (spec Open Question 5).** The pricing page lists no price for `DELETE /2/tweets/<id>`, so the tool counts it as $0. Compare the console's charge for the delete with the counter (section 6). If X charges, add an item to `X_PRICES` in `spend.ts` and set `cost` on the delete request in `delete-post.ts`.
3. **[open] Delete answer.** Record whether a successful delete answers `{ "data": { "deleted": true } }`. The adapter treats any 2xx and a 404 as deleted and does not read the body.

## 6. The spend counter against the console

1. After sections 1 to 5, read the counter `x-spend:<YYYY-MM>` (thousandths of a dollar).
2. Read the X console's charges for the same period. Expected by the tool: user read 10 per connect, post create 15 per post, post read 5 per id asked. Media upload, refresh, revoke and delete count as 0.
3. **[open] Do the media calls cost money?** (spec Open Question 5.) With the share of the console's charges that the counter does not explain, decide: if the console charged for `initialize`, `append`, `finalize`, status polls, refresh, revoke or delete, add that call to `X_PRICES` and give its request a `cost` (one constant, one line in the request).
4. Record the gap (console minus counter). A small positive gap from the 30-second KV delay is normal. A large gap means a call is priced that the tool does not count.
5. Expect log lines `x_spend_threshold` (month, percent, spent) at 50, 80 and 100 percent, once each per month. They never hold a token.

## 7. The monthly limit

1. **[open] The $25 limit and the console spend cap.** Confirm both are set to the same number (Before you start, item 4). Say aloud which one pauses first: the tool's counter stops posts at 100% of `X_MONTHLY_LIMIT_USD` and metrics reads at 80%; X's cap blocks all calls.
2. Set `X_MONTHLY_LIMIT_USD` to `0.05` on both Workers and restart. Schedule a post. Expect it to fail at once with "X posting is paused until <first of next month>, because this tool's monthly X budget is used up. Use Buffer for this account, or wait." and expect no X call (the console's charges do not change).
3. With the limit at 80%, expect metrics reads to wait (a retry until the first of next month), while a post still goes through to 100%.
4. Set the value back to 25 (or remove it).
5. **[open] What X answers when credits run out.** X does not document it. If the prepaid credits run out during the check, record the status and a field name of the answer (never the whole body). The adapter maps a `402`, or a `403` or `429` whose body names credits or usage, to "X posting is paused: this tool's X credits are used up." and logs `x_credits_exhausted` with the status. If X uses another status or wording, fix `failureOf` in `x-api.ts`.

## 8. Disconnect and revoke

1. Disconnect the account in the app.
2. Expect: the card is gone. Open `https://x.com/settings/connected_apps`: expect the app is gone.
3. **[open] The revoke answer.** The adapter calls `POST /2/oauth2/revoke` with the refresh token and Basic authorization, and treats 400 `invalid_token` or `invalid_grant` as done. Record the status for a valid token (expect 200 with `{ "revoked": true }`) and for a second revoke of the same token.
4. Expect a scheduled post on the removed channel to not post.

## 9. Account deletion

Delete the workspace account in the app (a throwaway one). Expect each connected X account to be revoked as in section 8.

## Log check

While you run the sections above, read the Worker logs (`pnpm tunnel` console, or `wrangler tail`). The provider writes only these lines: `x_limit_invalid`, `x_spend_unreadable`, `x_spend_threshold`, `x_credits_exhausted` and `x_media_processing_failed`. Confirm no access token, refresh token, authorization code, code verifier, client secret or upload id appears in any line, step name or error message. `log-sweep.test.ts` proves this against the fake; this check proves it against the real answers.

## Operator tasks before launch

These are not code and agents do not do them.

1. **Spend cap.** Set X's console cap to the value of `X_MONTHLY_LIMIT_USD` on both Workers (default 25).
2. **Prepaid credits.** Buy credits; X blocks calls when they run out.
3. **Duration.** Section 3 item 6 decides `maxDurationSeconds` (1200 or 140).
4. **Prices.** Section 6 decides whether `X_PRICES` needs more items.
