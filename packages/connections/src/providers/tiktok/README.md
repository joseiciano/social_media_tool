# TikTok provider: operator live check

Agents do not run this. It needs a real TikTok developer app, a sandbox with test accounts (up to 10), an HTTPS tunnel (`pnpm tunnel`) and short video files. The unit and integration tests use a fake (`fake-tiktok.ts`) and make no live call.

Open items this check closes are marked **[open]**. Each one is a small fix in one place if the result differs from the code. Do not log a token, authorization code, `upload_url` or client secret while you record a result: log shapes, status codes and field names only.

Paste-ready answers for TikTok's two reviews are in `APP-REVIEW.md` (the knowledge base, `provider-tiktok/`). Do this check before you submit the app review: its demo video needs a working sandbox flow.

## Before you start

1. In the TikTok developer portal, create an app. Add the products "Login Kit" and "Content Posting API", and turn on "Direct Post". Copy the Client key and Client secret.
2. Add a sandbox with your own TikTok test accounts. Add the test accounts to the sandbox. Make one test account private and one public.
3. Run `pnpm tunnel`, set `BETTER_AUTH_URL` to the tunnel's HTTPS address and add `<BETTER_AUTH_URL>/connect/tiktok/callback` as a redirect URI under Login Kit. TikTok needs an HTTPS, static redirect URI. The adapter asks for exactly four scopes: `user.info.basic`, `user.info.stats`, `video.publish`, `video.list`. Adding a scope needs an ask first.
4. Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` on both Workers (same values). In dev, uncomment the lines in `apps/web/.dev.vars` and `apps/jobs/.dev.vars` and put your real values there. Leave `TIKTOK_AUDITED` unset.
5. Have a short MP4 (H.264, 5 to 30 seconds), a second MP4 over 32 MiB so the upload has more than one chunk (chunks are 16 MiB, the last takes the rest), an MP4 longer than 10 minutes, and a 24 fps and a 15 fps MP4.

## 1. Connect an account

1. Channels, choose TikTok, "Connect directly". TikTok asks you to sign in and allow the four scopes. Allow them.
2. Expect: one card with `@username`. The adapter made one token call, one `GET /v2/user/info/` and one `POST /v2/post/publish/creator_info/query/`.
3. **[open] `http://localhost` redirect URIs.** Record whether TikTok accepted a `http://localhost` redirect URI. No code depends on the answer; use the tunnel if it refuses.
4. **[open] The token answer.** Record the field names and shapes (never the tokens): `access_token`, `refresh_token`, `expires_in` (the code and its tests assume about 2 hours), `refresh_expires_in` (the tests assume 180 days), `open_id`, `scope` (the code assumes a comma separated list), `token_type`. If `scope` is separated another way, fix the parse in `oauth.ts`. The code reads both lifetimes from the answer, so a different value needs no fix; record it.
5. **[open] The user info answer.** The adapter asks `fields=open_id,display_name` and reads `data.user.open_id` and `data.user.display_name`. Record the answer's field names. If a name differs, fix the Zod schema in `oauth.ts`.
6. **[open] The creator info answer.** The adapter sends `POST` with body `{}` and reads `data.creator_username`, `data.creator_nickname`, `data.privacy_level_options`, `data.comment_disabled`, `data.duet_disabled`, `data.stitch_disabled`, `data.max_video_post_duration_sec` (required). Record the field names, whether TikTok accepts the empty `{}` body (if it answers 400 at connect, send no body or another body and record it), and whether `creator_username` is the handle the post URL needs. If a name differs, fix `creator-info.ts` and `oauth.ts`.
7. Reconnect once while still signed in on TikTok: expect one click and no second card.

## 2. Refresh

1. **[open] Is the refresh token rotated?** The adapter stores the new refresh token on every refresh. To check, set the credential's `access_expires_at` a minute ahead in the database and let the tool refresh once (a scheduled post or a metrics read triggers it). Record: (a) whether the answer has a new `refresh_token`; (b) whether the old refresh token still works afterwards. Compare lengths and whether they differ; never print the tokens.
2. Expect no `tiktok_*` log line that holds a token.

## 3. The composer section

1. Open the composer, choose a video and the TikTok card. Compare the section with `APP-REVIEW.md`, "Direct Post UX": "Posting to <nickname>", the longest video allowed, the privacy select with no default, comments, Duet and Stitch off (disabled where the test account turned them off in TikTok), the content disclosure switch, the processing notice and one consent notice next to Schedule (the Branded Content Policy variant while "Branded content" is on).
2. **[open] Avatar (spec Open Question 6).** The section shows the nickname only; the composer's `notice` field has no image. If TikTok's review asks for the avatar, the fix is a scheduler contract change (ask first).
3. **[open] Length check in the composer (spec Open Question 5).** The composer shows the maximum length but cannot compare the video, because `describePostOptions` gets no video. The post fails at publish with "The video is longer than the creator may post." Check that a video over the limit fails clearly. If TikTok's review asks for a check before posting, the fix is an additive contract change: pass the video's duration to `describePostOptions` or add a check to `postOptionsSchema` (ask first).
4. Unaudited (no `TIKTOK_AUDITED`): expect only "Only me" offered, "Branded content" disabled with its reason, and the notice that the app is not audited.
5. Compare the consent wording with the live Content Sharing Guidelines page (spec Open Question 1). Change the text in `post-options.ts` if TikTok's page differs.

## 4. Publish a video

1. Schedule the short MP4 to the TikTok card with "Only me". Expect the status to go through `creator`, `init`, `upload chunk 1`, `status wait 1` and `status 1` and end as published. Open the post in the test account's TikTok app. Expect your video and caption.
2. **[open] The upload host list.** The adapter accepts an `upload_url` only on `open-upload.tiktokapis.com` (https, no port, no user info). Record the host TikTok really returns (host only, not the query: it holds a token). If it differs, add it to `UPLOAD_HOSTS` in `chunks.ts`. If a post fails with "TikTok did not accept the upload." or the guard error before any byte is sent, this is the cause.
3. **[open] One chunk.** For a video under 32 MiB the adapter sends `chunk_size` equal to `video_size` and `total_chunk_count` 1. Record whether TikTok accepts this. If it refuses (init answers `invalid_param`), try `chunk_size` 16 MiB with one chunk, and fix `planChunks` in `chunks.ts`.
4. Publish the second, larger MP4. Expect every chunk accepted in order (206 for each but the last, 201 for the last). Record the real statuses. If TikTok refuses the last chunk size (up to 32 MiB minus one byte), fix `planChunks`.
5. **[open] The `fail_reason` strings.** The adapter maps these: `auth_removed`, `file_format_check_failed`, `duration_check_failed`, `frame_rate_check_failed`, `picture_size_check_failed`, `publish_cancelled`, `spam_risk_too_many_posts`, `spam_risk_user_banned_from_posting`, `spam_risk_text`, `spam_risk`, `internal`. Any other string gives "TikTok did not publish this video. Check TikTok before you retry." and a log line `tiktok_fail_reason_unknown` with the reason (only when it is one plain word; otherwise `other`). Provoke one or two failures (a text file renamed `.mp4`, a 15 fps video, a video over the creator's limit) and record the exact `fail_reason`. Add every real string to `SENTENCES` in `fail-reasons.ts`.
6. **[open] Frame rate 23 to 60 fps.** The app does not check the frame rate before publish (`VideoRules` has no field; media-library Open Question 3). Publish the 15 fps MP4 and record whether TikTok fails it and with which `fail_reason` (expect `frame_rate_check_failed`). Publish the 24 fps MP4: expect success.
7. **[open] The public post id.** The adapter reads `publicaly_available_post_id` (TikTok's own spelling) and `publicly_available_post_id` from the status answer, as a list of numbers it keeps as strings. Record: the exact key spelling, that the answer to the status check that says `PUBLISH_COMPLETE` carries it, and its shape (list of numbers or strings). The id is only there for a public post; a private post may carry none, and then the result is `publish:<publish_id>` with no post URL. If the key differs, change `POST_ID_KEYS` in `big-ids.ts`.
8. **[open] The post URL.** With a public post (after the audit, section 7), open `https://www.tiktok.com/@<username>/video/<id>`. Expect your video.
9. A long wait: expect a video that TikTok never finishes to fail after about an hour with "TikTok did not finish processing this video within an hour. Check TikTok before you retry." Do not test this live unless TikTok stalls.
10. Idempotency: the `init` step is never retried after an unknown outcome. Do not test this live (it makes a second post).

## 5. The unaudited error

1. With `TIKTOK_AUDITED` unset, the composer offers only "Only me". Set `TIKTOK_AUDITED=1` on both Workers for a moment, schedule a public post from the test account (private or public) and read the error text.
2. **[open] The init error for unaudited clients.** Expect init to answer `unaudited_client_can_only_post_to_private_accounts`; the adapter shows "Set your TikTok account to private, then retry. TikTok allows only private accounts until it approves this app." (`PRIVATE_ONLY` in `errors.ts`). Record the status and the exact code. If it differs, fix `errors.ts`.
3. Unset `TIKTOK_AUDITED` again.

## 6. Metrics

1. Public posts only: in the sandbox, posts are private, so only the follower count shows. After the audit, trigger an insights sync for a public post. Expect views, likes, comments and shares for the post and the follower count.
2. **[open] The video query.** The adapter sends `POST /v2/video/query/?fields=id,view_count,like_count,comment_count,share_count` with the JSON body `{"filters":{"video_ids":["<id>"]}}`, up to 20 ids per call, and reads `data.videos[]` with `id`, `view_count`, `like_count`, `comment_count`, `share_count`. Record the exact body TikTok accepts, the answer shape (`data.videos`, `cursor`, `has_more`), whether `id` comes as a number or a string, and what an id TikTok does not know returns (the adapter gives an all-null record). If a name or shape differs, fix `metrics.ts` and `big-ids.ts`.
3. **[open] `follower_count`.** The adapter asks `GET /v2/user/info/?fields=follower_count` and reads `data.user.follower_count`. Record whether it sits under `data.user`. If it is elsewhere, fix the schema in `metrics.ts`.
4. Expect no `tiktok_*` log line that holds a token.

## 7. The audit and `TIKTOK_AUDITED`

1. Apply for the Content Posting API audit at `developers.tiktok.com/application/content-posting-api` after the sandbox flow works. The answers are in `APP-REVIEW.md`. The form needs a developer sign-in, so its fields are not known (spec Open Question 4).
2. Until TikTok approves the audit, every post is private and no more than five users may post per day. Do not set `TIKTOK_AUDITED`.
3. After TikTok approves: set `TIKTOK_AUDITED` to `1` on both Workers (`pnpm exec wrangler secret put TIKTOK_AUDITED --name app-web` and `--name app-jobs`). The composer then offers every privacy value from creator info and enables "Branded content". Schedule one public post and run sections 4.7, 4.8 and 6.
4. **[open] Daily caps (spec Open Question 3).** Record the daily post cap per creator (around 15 is the known figure) and the daily posting-user cap, if TikTok tells you. The code handles `spam_risk_too_many_posts` and `reached_active_user_cap` at any number.

## 8. Disconnect and revoke

1. Disconnect the account in the app.
2. Expect: the card is gone. In the test account's TikTok app, open Settings and privacy, then the list of apps and services: expect the app is gone.
3. **[open] The revoke answers.** The adapter calls `POST /v2/oauth/revoke/` with the ACCESS token and treats 400 `invalid_token` or `invalid_grant` as done. Record: the status and body shape for a valid token (expect 200 with `{}`), and for a second revoke of the same token.
4. **[open] Revoke of an expired access token.** TikTok does not document this. Wait for the access token to expire (24 hours) and disconnect without a refresh first, or set `access_expires_at` in the past in the database. Record the status and body. If TikTok answers anything but 200 or 400 `invalid_token`/`invalid_grant`, the disconnect fails as a retryable error: fix `oauth.ts` to refresh first, or to accept the answer.
5. **[open] The refresh token after revoke.** Try the old refresh token once against `POST /v2/oauth/token/` (a curl with the key and secret; never paste the token in a log). Expect `invalid_grant`.
6. Expect a scheduled post on the removed channel to not post.

## 9. Account deletion

Delete the workspace account in the app (a throwaway one). Expect each connected TikTok account to be revoked as in section 8.

## Log check

While you run the sections above, read the Worker logs (`pnpm tunnel` console, or `wrangler tail`). The provider writes only these lines: `tiktok_username_unavailable`, `tiktok_creator_info_refused`, `tiktok_active_user_cap`, `tiktok_interaction_forced_off` and `tiktok_fail_reason_unknown`. Confirm no access token, refresh token, authorization code, `upload_url` (or its `upload_id` or `upload_token`) or client secret appears in any line, step name or error message. `log-sweep.test.ts` proves this against the fake; this check proves it against the real answers.

## Operator tasks before launch

These are not code and agents do not do them.

1. **Secrets.** Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` on both Workers (`docs/deploy.md`).
2. **App review.** Submit the app review with `APP-REVIEW.md` parts 1 to 3. The app goes Live in several days to two weeks.
3. **Audit.** Apply for the Content Posting API audit (section 7), then set `TIKTOK_AUDITED=1`.
4. **Fixes.** Each **[open]** item above that differed from the code needs its one-place fix before launch.
