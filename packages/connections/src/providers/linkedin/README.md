# LinkedIn provider: operator live check

Agents do not run this. It needs a real LinkedIn developer app, a LinkedIn profile, an HTTPS tunnel and a short MP4. The unit and integration tests use a fake (`fake-linkedin.ts`) and make no live call.

Open items this check closes are marked **[open]**. Each one is a small fix in one place if the result differs from the code.

## Before you start

1. In the LinkedIn developer portal, create an app. Link it to a LinkedIn Page (the portal requires one).
2. On the app's Products tab, request both self-serve products: "Sign In with LinkedIn using OpenID Connect" (`openid`, `profile`) and "Share on LinkedIn" (`w_member_social`). Nothing else is asked. Do not add `email` or any other scope; do not apply for a partner product (both need an ask first).
3. On the Auth tab, add the redirect URL `<BETTER_AUTH_URL>/connect/linkedin/callback`. LinkedIn accepts HTTPS only.
4. Set `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` on both Workers (same values). In dev, uncomment the lines in `apps/web/.dev.vars` and `apps/jobs/.dev.vars`.
5. Run `pnpm tunnel` and set `BETTER_AUTH_URL` to the tunnel's HTTPS address. Add that exact address in step 3.
6. Have a short MP4 (3 seconds to 30 minutes, over 75 KB, under 500 MB), and a second MP4 larger than 32 MB if you want to see more than one upload step.

## 1. Connect a profile

1. Channels, choose LinkedIn, "Connect directly".
2. LinkedIn asks you to sign in and allow the app. Allow it.
3. Expect: one card with your LinkedIn name. Reconnect once while still signed in to LinkedIn: expect one click and no new card.
4. **[open] `sub` is the person id (spec Open Question 2).** The adapter builds the post author as `urn:li:person:<sub>` in `urn.ts` (`authorUrn`). Section 2 proves it. LinkedIn does not document that `sub` equals the person id.
5. **[open] Token answer `scope`.** The adapter splits the token answer's `scope` on commas and spaces and refuses a list without `w_member_social`. Record the exact format LinkedIn returns (a debug line of the `scope` value only, never the token). If it is another shape, fix `authorize.ts`.

## 2. Publish a post with every reserved character

1. Schedule the short MP4 to the LinkedIn card. Caption: `Test \ | { } @ [ ] ( ) < > # * _ ~ done #livecheck @someone`. Title `livecheck 1`.
2. Expect the status to go through upload, processing wait and post, and end as published. Open the post URL (`https://www.linkedin.com/feed/update/<urn>/`).
3. **[open] Author URN (spec Open Question 2).** Expect the post on your own profile. If LinkedIn refuses `urn:li:person:<sub>` (a 4xx at the `post` step, and also possibly at `init` because `owner` uses the same URN), then `sub` is not the person id. There is no self-serve way to read the person id (`/v2/me` needs scopes the self-serve products do not grant). Record it: LinkedIn then launches through Buffer only, until a fix exists. This blocks the direct LinkedIn launch, not the build.
4. **[open] Post URN type.** Record the URN prefix in the `x-restli-id` header: `urn:li:share:...` or `urn:li:ugcPost:...`. `post.ts` accepts `urn:li:<letters>:<id>` for either. Confirm the URL above opens the post, and that delete (section 6) works with that URN.
5. **[open] Commentary escape list.** Expect the caption to show exactly as typed: every reserved character visible, no stray backslash, `#livecheck` as plain text, `@someone` not a mention. `COMMENTARY_RESERVED` in `commentary.ts` has 15 characters: `\ | { } @ [ ] ( ) < > # * _ ~`. If a character shows a backslash, it does not need escaping: remove it. If one is treated as markup (text disappears or turns into a link), add it. Try also `~~`, `*bold*`, `_it_` and a bare `https://example.com`. The list and its tests are the only place to change.
6. **[open] Which post body fields LinkedIn accepts.** The body sends `author`, `commentary`, `visibility`, `distribution` (`feedDistribution`, empty `targetEntities`, empty `thirdPartyDistributionChannels`), `content.media` (`id`, `title`), `lifecycleState` and `isReshareDisabledByAuthor: false`. If LinkedIn answers 400 naming a field, remove that field in `post.ts`.
7. **[open] How the title shows.** Expect `livecheck 1` on the video in the post. Record where it shows. Publish once with a blank title and once with no title: expect a post with no title and no error.

## 3. Upload mechanics

1. **[open] Upload hosts.** `LINKEDIN_UPLOAD_HOSTS` in `http.ts` is `www.linkedin.com` and `dms-uploads.linkedin.com`, a guess. Read the host of each upload URL from `initializeUpload` (a Worker debug log of the host only; never log the whole URL, it is a capability). If LinkedIn returns another host, the publish fails at `init` with an upload address error: add that exact host to `LINKEDIN_UPLOAD_HOSTS`. Do not widen it to a pattern. `assertUploadUrl` in `upload.ts` also requires https, no user info, no port, and for `www.linkedin.com` a path starting with `/dms-uploads/`; any failure gives the same upload address error, so also log the path prefix and port (never the whole URL).
2. **[open] ETag quotes.** Each part's `ETag` goes into `uploadedPartIds` at finalize. Check the raw header: with or without quotes. Finalize must succeed. If LinkedIn rejects the ids (4xx at `finalize`), strip or keep the quotes in `upload.ts`.
3. **[open] `Content-Length` from workerd.** Part bodies are sent as `PUT` with a `FixedLengthStream` body and no `Authorization` header. No test can show that workerd sends the right `Content-Length`. Publish the larger MP4 (more than one part). Expect every part to be accepted. If LinkedIn answers `400`, `411` or `501` on a part, or the part is sent chunked, the fix is in `upload.ts`.
4. **[open] Finalize can be repeated.** A failed `finalize` step is run again by the engine. Force it once (stop the network just after finalize starts, or restart the jobs Worker during it). Expect the second `finalizeUpload` to succeed or give a harmless answer, then the video reaches `AVAILABLE`. If LinkedIn rejects the second call with a 4xx, the step must treat "already finalized" as done: report it and fix `finalizeUpload` in `upload.ts`.
5. Part resend: stop the network for about 30 seconds in the middle of a multi-part upload. Expect the step to send its parts again and end with one post.
6. **[open] The 75 KB minimum.** Publish an MP4 under 75 KB. Expect a failed post with "LinkedIn refused the request." at `init` (a `4xx`, mapped to a permanent error), and no post. The status is only in the step's error message; the body is never copied. Record the status from the Worker log or the step error.

## 4. Processing

1. After `finalize`, expect the post to wait through `status` steps (15, 30 and 60 seconds, then every 2 minutes, at most 30 minutes) and post only after `AVAILABLE`.
2. **[open] Processing failure reasons.** `video-status.ts` maps three guessed `processingFailureReason` keys (`UNSUPPORTED_FORMAT`, `INVALID_DURATION`, `FILE_TOO_LARGE`) to sentences; any other reason gives "LinkedIn could not process this video." Publish a file LinkedIn cannot process (for example an MP4 with only an audio track, or a renamed non-video file with an `.mp4` name large enough to pass 75 KB). Record the exact `processingFailureReason` string. Add the real keys to `FAILURE_SENTENCES`.
3. **[open] Caption count.** The scheduler counts the caption by grapheme, LinkedIn's limit is 3,000 and may count UTF-16 units. Publish a caption of 3,000 ASCII characters: expect it to post. Then a caption of 1,600 emoji (1,600 graphemes, 3,200 UTF-16 units): expect either a post, or a failed post with a permanent error from LinkedIn's 4xx. Record which. If LinkedIn refuses, add `countCaption` to the adapter to count UTF-16 units.

## 5. Publish longer than the token's life

LinkedIn tokens last 60 days and cannot be refreshed. The adapter asks for a fresh credential inside each `init`, `finalize`, `status` and `post` step (`freshCredentialOf`, PR #80). A token that ends in under 5 minutes gives "Reconnect needed" from connections-core before the call.

1. Expiry warning: in the database, set the credential's `access_expires_at` to 6 days ahead (or wait). Expect the Channels banner "sign-in expires on <date>" with Reconnect. Reconnect and expect 60 more days.
2. Expired token: set `access_expires_at` in the past. Expect the channel to show reconnect needed and a scheduled post to not call LinkedIn.

## 6. Delete a post

1. Delete the post from section 2 through the app (the delete-post action).
2. Expect it gone from your LinkedIn profile. Delete the same post again: expect no error (`204` or `404`).

## 7. Disconnect

1. Disconnect the profile in the app.
2. Expect: the card is gone, and the text that tells you to remove the app in LinkedIn. LinkedIn has no revoke call, so the tool only deletes its copy of the token.
3. Open `https://www.linkedin.com/psettings/permitted-services` and remove the app there. Expect a scheduled post on the removed channel to not post.

## 8. API version

**[open]** `LINKEDIN_VERSION` in `version.ts` is `202611`. LinkedIn supports each version for at least one year, and `version.test.ts` fails when the constant is more than 10 months old. During this check, confirm that `/rest/videos` and `/rest/posts` accept the version, and look at LinkedIn's versioning page for the newest version and any change to the Videos API or Posts API. If you move the constant, rerun this check.

## 9. Metrics

LinkedIn ships without metrics (`capabilities.metrics` is false). Insights shows "LinkedIn metrics are not available yet." Confirm that the insights page shows no metrics for the LinkedIn channel and does not error (the exact text is owned by the insights spec).

**[open] Second LinkedIn app (spec Open Question 1).** Post statistics need the Community Management API, a vetted product. LinkedIn grants it only to a new app that has no other products, and member ids differ per app. So metrics need a second LinkedIn app, and either a second, metrics-only credential on each LinkedIn channel or every LinkedIn channel connected again. That changes the channel and credential contracts of connections-core. Decide it when the application is made, after launch. Do not add `r_member_postAnalytics` to this app: a scope change needs an ask first.

## Operator tasks before launch

These are not code and agents do not do them.

1. **Author URN.** Section 2 step 3 decides the launch path: direct LinkedIn if the post lands on your profile, Buffer only if not.
2. **Rate limits.** LinkedIn does not publish its daily limits. Read them in the developer portal's Analytics tab after the first posts. A `429` waits until midnight UTC.
3. **Metrics application.** After launch, create the second app and apply for the Community Management API.

## Log check

While you run the sections above, read the Worker logs. The provider writes no log lines of its own. Confirm no access token, client secret, upload URL or upload token appears in any line, step name or error message.
