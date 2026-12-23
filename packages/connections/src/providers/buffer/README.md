# Buffer provider: operator live check

Agents do not run this. It needs a real Buffer account with at least two channels of different platforms (one of them X, YouTube or Bluesky), a Buffer app client, an HTTPS tunnel (`pnpm tunnel`) and short video files. The unit and integration tests use a scripted fake (`fake-buffer-http.ts`) and make no live call.

Open items this check closes are marked **[open]**. Each one is a small fix in one place if the result differs from the code. Do not log a token, authorization code, verifier, client secret or public video link while you record a result: log shapes, status codes and field names only. Buffer's GraphQL reference was not reachable when the module was built, so every GraphQL name and shape below is a guess from Buffer's guides until you check it.

The five questions of the spec ("Open Questions 1 to 5") are in sections 1 (question 1), 4 (question 2), 6 (question 3), 5 (question 4) and 7 (question 5). They block the Buffer launch, not the build.

## Before you start

1. In Buffer, Settings, API, App Clients, make a private (confidential) app client. Copy the Client ID and Client Secret.
2. Run `pnpm tunnel`. Set `BETTER_AUTH_URL` to the tunnel's HTTPS address in both `.dev.vars`. Add `<BETTER_AUTH_URL>/connect/buffer/callback` as a redirect URI of the client (HTTPS only, also for localhost). Give the client exactly four scopes: `account:read`, `posts:read`, `posts:write`, `offline_access`. Adding a scope needs an ask first.
3. Set `BUFFER_CLIENT_ID` and `BUFFER_CLIENT_SECRET` in `apps/web/.dev.vars` and `apps/jobs/.dev.vars` (same values).
4. **Remove `DEV_ROUTES` from both `.dev.vars`.** The real Buffer adapter is in the registry only without `DEV_ROUTES=1`; with it the Fake Buffer adapter is listed instead and the keys are ignored. Both use the provider id `buffer` and store different secrets, so start from a clean dev database (`pnpm db:reset`) or disconnect every Buffer channel first.
5. `MEDIA_LINK_KEY` must be set (it signs the temporary public video links). Upload two MP4 files in Media: a short one (H.264, 5 to 30 seconds, vertical) and one over 100 MB. For YouTube also have a `.mov` of any size.

## 1. Sign in and the refresh token (spec Open Question 1)

1. Channels, choose X (or any platform), "Through Buffer". The tool sends you to `https://auth.buffer.com/auth` with PKCE S256, the four scopes and `prompt=consent`. Allow it.
2. **[open] Does a refresh token come back?** The adapter needs one (`refreshToken` is required in the secret). If the token answer has none, the connect fails with "Buffer did not grant long-lived access. Nothing was connected." Record: the token answer's field names (never the values), `expires_in` (the code assumes about one hour but reads the value), and `scope` (the code assumes a space-separated list and falls back to the requested scopes when it is missing).
   - If no `refresh_token` comes back: check that `offline_access` is enabled on the client in Buffer, then try again. The adapter already sends `offline_access` in the request. If it still fails, note exactly what Buffer's page offers; this blocks the launch.
3. **[open] Client authentication.** The adapter sends `client_id` and `client_secret` in the form body, not in a Basic header. If Buffer answers 401 `invalid_client`, change `FORM_FIELDS` and `callToken` in `oauth.ts` and `buffer-api.ts`.
4. **[open] `account { id organizations { id name channelCount limits { channels } } }`.** Record whether the query works as written and what each field returns. If a name differs, fix `ACCOUNT_QUERY` and `AccountData` in `oauth.ts`.
5. A Buffer account with one organization connects at once. With several, the picker lists the organizations first, then the channels of the chosen one.

## 2. Channels and the plan limit

1. **[open] The channel query.** The adapter sends `channels(input: { organizationId: $organizationId }) { id name displayName service serviceId isLocked isDisconnected type }` with the variable typed `OrganizationId!`. Record whether Buffer accepts the variable type name and the `input` wrapper. If it refuses, fix `CHANNELS_QUERY` in `channels.ts` (the variable type is the likely difference).
2. Connect two channels of different platforms without signing in to Buffer a second time. Expect two cards and no second Buffer sign-in.
3. Expect a locked channel and a disconnected channel (lock or disconnect one in Buffer) to show disabled with "Locked in Buffer" or "Disconnected in Buffer: reconnect it in Buffer". If a flag has another name, fix `ChannelsData` and `disabledReasonOf`.
4. **[open] `service` values.** The code maps `twitter`, `linkedin`, `tiktok`, `bluesky`, `youtube`. Record the real `service` string for each of your channels. A channel with a service not in `SERVICE_PLATFORMS` (`channels.ts`) is left out silently.
5. **[open] LinkedIn page channels.** If you have one, record its `type`. It is allowed through Buffer. Its API card should say that a page cannot switch to API.
6. The header says "N of M Buffer channels used". Expect M to be your plan's real channel limit (`organizations[].limits.channels`, the `PlanLimits` query). Compare it with Buffer's plan page.
7. The connect panel uses one to two calls and caches the answer for an hour on the credential row.

## 3. Refresh

1. Buffer refresh tokens are single use: each refresh returns a new one, and reusing an old one revokes the whole grant. The adapter stores the new token each time.
2. **[open] Does a refresh return a new `refresh_token`?** To check, set the credential's `access_expires_at` a minute ahead in the database and let the tool refresh once (a connect panel open or a post triggers it). Record (a) whether the answer has a new `refresh_token` and (b) whether the old one is then refused with `invalid_grant`. Compare lengths only; never print a token. If the answer has no new refresh token, the adapter treats the sign-in as gone (`ReconnectNeededError`): record it, it would make every refresh fail.
3. Expect no `buffer_*` log line that holds a token.

## 4. Publish: `shareNow`, the link and the shapes (spec Open Question 2)

1. Schedule the short MP4 to an X channel through Buffer with a short caption, a minute ahead. Expect the post's status steps to go `create`, `status wait 1`, `status 1`, and the post to end as published with a link.
2. **[open] Does `mode: shareNow` publish at once?** Open the channel in Buffer and see whether the post went out in the first minute or was only queued. If it only queues (or never sends), set `USE_CUSTOM_SCHEDULE` to `true` in `create-post.ts`: the adapter then sends `mode: customScheduled` with `dueAt` one minute ahead (`CUSTOM_SCHEDULE_DELAY_MS`). Add a test line for the changed constant.
3. **[open] The create mutation.** The adapter sends `createPost(input: CreatePostInput!)` with `{ channelId, mode, schedulingType: automatic, needsApproval: false, text, assets: [{ video: { url } }], metadata }` and reads `... on PostActionSuccess { post { id status } }` and `... on MutationError { message }`. Record whether each name is right: the input type name `CreatePostInput`, the field names, the enum values `shareNow`, `customScheduled` and `automatic`, the `assets` shape `[{ video: { url } }]`, the success type `PostActionSuccess` and the error interface `MutationError`. Fix `CREATE_POST_QUERY`, `CreatePostInput` and `buildCreatePostInput` in `create-post.ts`. A refusal from Buffer shows as the post's failure with Buffer's own message, so a wrong name is easy to see. Also record the format of the post `id` (the code accepts one token of letters, digits and `_ . : = + / -`, up to 128 characters, `BufferId` in `buffer-api.ts`); an id outside that makes the create answer unreadable even though Buffer made the post.
4. **[open] The status query.** The adapter polls `post(input: { id }) { id status sentAt externalLink error { message } }` with the variable typed `PostInput!`. Record the type name, the status values (the code treats `sent` as done, `error` as failed and anything else as still waiting), whether `externalLink` is the link to the post on the platform, and whether `error` is an object with `message` or something else. Fix `POST_QUERY` and `PostData` in `status.ts`. A status value the code does not know keeps the post waiting for six hours, so write down every real status string you see.
5. **[open] Does Buffer fetch the public video link, and does the link live long enough?** The adapter sends the tool's temporary public link as `assets[].video.url`. Watch the tool's logs and the tunnel: expect one GET or HEAD for the file from Buffer's servers. Record: (a) whether Buffer fetched it at all and when (at create, or at send); (b) whether it needs the file extension in the path (the link ends in the file name, for example `.mp4`); (c) whether it sends `Range` requests and whether it needs `Content-Length` and `Accept-Ranges`; (d) how long after the create the last fetch happened. The tool keeps a link for 24 hours after the last time it gave it out, and the adapter reads the link once, at the `create` step. If Buffer fetches the file later than 24 hours (a post it holds), the post fails; with `shareNow` this should not happen. Also test the `.mov` and the large file: record Buffer's accepted container list (the code assumes mp4, mov, m4v, avi and webm up to 1,000,000,000 bytes) and whether the 100 MB file goes through. If a type or size differs, fix `BUFFER_CONTAINERS` and `BUFFER_MAX_FILE_SIZE_BYTES` in `video-rules.ts`.
6. **[open] YouTube metadata.** Publish one YouTube post through Buffer. The adapter sends `metadata: { youtube: { title, privacy, madeForKids, categoryId } }` with `privacy` one of `public`, `unlisted`, `private`, `madeForKids` a boolean and `categoryId` the string `"22"`. Record: whether the field names are right, the exact enum values for privacy, whether `madeForKids` is a boolean, whether `categoryId` is a string or a number and whether Buffer needs more fields. Fix `metadataOf`, `YOUTUBE_PRIVACY` and `YOUTUBE_CATEGORY_ID` in `create-post.ts`. The composer's `type` option (short or regular) is not sent: Buffer has no known field for it; record whether Buffer has one.
7. **[open] TikTok metadata.** Publish one TikTok post through Buffer. The adapter sends `metadata: { tiktok: { isAiGenerated } }`. Record whether Buffer accepts the name and a boolean, and whether Buffer asks for any more field (a privacy value, comment settings). TikTok's own Direct Post screen rules belong to the direct provider, not to this path.
8. **[open] Error shapes.** Provoke a failure (a video over a platform limit, or a link that is not reachable) and record: the `__typename` of each mutation error (`InvalidInputError`, `LimitReachedError`, `UnauthorizedError` are assumed; anything else is permanent with Buffer's message), and where Buffer puts a post's failure text. Expect the failure to show on the post with Buffer's reason and no token or link in it (Buffer's text is shown with every URL replaced by `[link]` and tokens taken out, so a help link in Buffer's reason will not show; that is intended).
9. **[open] Rate limits (shared app limits).** The app client's limits are shared by every user of the tool: 100 calls per 15 minutes plus 10 per authorized user, 500 per 24 hours plus 25 per user, 15,000 per 30 days plus 100 per user. Check these numbers on Buffer's page against your client. A publish uses one create and at most 15 status calls (waits of 1, 2, 5, 10 and 20 minutes, then every 30 minutes up to 6 hours). Force or wait for a `429` and record the `Retry-After`, `RateLimit` and `RateLimit-Policy` header values: the tool logs them as `buffer_rate_limited`. If the app limits are lower than the spec's figures, the poll counts in `status.ts` need a cut (ask first).
10. Idempotency: the `create` step is never retried after an unknown outcome (a post may exist at Buffer). Do not test this live; it makes a second post.

## 5. A sent post that counts against the queue (spec Open Question 4)

1. **[open] Does a `shareNow` post count against `scheduledPosts` while it sends?** The spec could not read this. While a post is in `sending` state, read the channel's queue count in Buffer, or call a second `createPost` until Buffer refuses. If Buffer answers `LimitReachedError`, the adapter turns it into a failed post with Buffer's message, which is right either way (Buffer made no post). Record the result so the user-facing text can be changed if it matters.

## 6. Account deletion (spec Open Question 3)

1. **[open] Does `deletePost` work on a queued or sending post?** The tool never queues posts in Buffer ahead of time, so make a post that stays unsent by interrupting a publish after the `create` step (stop the Jobs Worker while the post is `sending` or `scheduled`): the `buffer_post` row then stays `pending`. Then delete the tool's account (a throwaway one). Expect the delete step "buffer-posts" to remove the post in Buffer, and the row to become `deleted`. Look in Buffer to see whether the post is gone.
2. **[open] The delete mutation.** The adapter sends `deletePost(input: DeletePostInput!)` with `{ id }` and reads the answer's `__typename` (any name containing `NotFound` means the post was already gone and counts as deleted) and a `message` on every error member. Record the input type name, the success type name, the not-found type name and the error shape. Fix `DELETE_POST_QUERY` and `DeletePostData` in `account-deletion.ts`.
3. If `deletePost` does not remove a scheduled post, the account-deletion promise ("deleted from Buffer") is wrong: change the summary text in `summaryLineOfBufferPosts` and tell the user to delete it in Buffer. The summary line already says "If Buffer cannot delete one, delete it in Buffer yourself."
4. A failing delete is logged and skipped and never stops the deletion. Expect `buffer_post_delete_failed` with a reason that is an error name or `timeout`, with no token.

## 7. Does `serviceId` match the platform's own id? (spec Open Question 5)

1. **[open]** For X, YouTube and Bluesky, connect one account in both ways (directly, then through Buffer) and compare the Buffer channel's `serviceId` with the id the direct connection stores as `externalAccountId`: the X user id, the YouTube channel id, the Bluesky DID. Read the ids from the `channel` table.
2. If they match, a channel can switch between the platform API and Buffer (the connect panel's "switch" action). If one platform differs, remove it from `REAL_SWITCH_PLATFORMS` (the spec calls the list `BUFFER_SWITCH_PLATFORMS`) in `packages/connections/src/buffer/switch-platforms.ts` and update the test. TikTok and LinkedIn never match (each app gets its own ids), so they are not in the list.

## 8. Publish one post per platform

Publish one post through Buffer for every platform your account has in Buffer (X, LinkedIn, TikTok, Bluesky, YouTube). Expect each to end as published with a link to the post on the platform. Record any platform where the link is missing or a post fails, with the reason Buffer gives. A platform with no direct adapter built yet is not offered through Buffer; that is expected.

## 9. Disconnect

1. Disconnect a Buffer channel in the app. Buffer has no revoke endpoint, so the disconnect text says how to remove the app in Buffer's settings (Apps). Read the text and check the steps against Buffer's settings page.
2. Expect a scheduled post on the removed channel to not post.

## Log check

While you run the sections above, read the Worker logs (`pnpm tunnel` console, or `wrangler tail`). The provider writes only these lines: `buffer_rate_limited`, `buffer_post_created`, `buffer_post_deleted`, `buffer_post_delete_failed`, `buffer_post_delete_waiting` and `buffer_post_delete_skipped`. Confirm no access token, refresh token, authorization code, verifier, client secret or public video link appears in any line, step name or error message. `log-sweep.test.ts` proves this against the fake and against hostile answers (the sweep found that Buffer's error text could repeat the public link, and that Buffer's type names and codes went into error messages; both are now removed or limited to one plain word); this check proves it against the real answers.

## Operator tasks before launch

These are not code and agents do not do them.

1. **Secrets.** Set `BUFFER_CLIENT_ID` and `BUFFER_CLIENT_SECRET` on both Workers (`docs/deploy.md`). Never set `DEV_ROUTES` on either Worker.
2. **Redirect URI and scopes.** The production redirect URI and the four scopes on the app client, with `offline_access` enabled.
3. **Fixes.** Each **[open]** item above that differed from the code needs its one-place fix, with a test, before launch.
