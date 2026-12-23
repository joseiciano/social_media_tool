# YouTube provider: operator live check

Agents do not run this. It needs a real Google Cloud project, a Google account with two YouTube channels, and a short MP4. The unit and integration tests use fakes (`fake-google.ts`, `fake-upload-server.ts`) and make no live call.

Open items this check closes are marked **[open]**. Each one is a small fix in one place if the result differs from the code.

## Before you start

1. In the Google Cloud console, create a project and enable the YouTube Data API v3 and the YouTube Analytics API.
2. Make an OAuth client of type "Web application". Add the redirect URI `<BETTER_AUTH_URL>/connect/youtube/callback` (for local dev, `http://localhost:<port>/connect/youtube/callback` is allowed).
3. On the consent screen, keep the project in "Testing". Add your Google account as a test user (at most 100 test users). Both scopes are sensitive: `youtube.upload` and `youtube.readonly`. Nothing else is asked.
4. Set `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` on both Workers (same values). In dev, uncomment the lines in both `.dev.vars` files.
5. While the project is in "Testing", also set `YOUTUBE_OAUTH_TESTING=1` on both Workers. Refresh tokens then expire after 7 days, and the credential's expiry is set to 7 days after the grant so the Channels banner warns first. Unset it after Google verifies the app.
6. Have a Google account that owns two YouTube channels. Have two test files: a short MP4 (under 1 minute) and a long MP4 (large enough for more than one 8 MiB part; for section 7, one whose upload outlasts the token).

## 1. Connect a channel, then a second one

1. Channels, choose YouTube, "Connect directly".
2. Google asks which account and which channel. Choose the first channel and allow both permissions.
3. Expect: one card with the channel's handle (`@...`; a channel with no custom URL shows its title, else its channel id) and name.
4. Connect YouTube again and choose the other channel. Expect a second, separate card.
5. Connect again and clear one permission on Google's screen. Expect "Allow both YouTube permissions (upload and view) to connect this channel." and no new card.

## 2. Publish a Private video

1. Schedule the short MP4 to the first channel. Title `livecheck 1`, privacy Private, made for kids No, a short description.
2. Expect: one video in YouTube Studio, Private, with that title and description. The post URL is `https://www.youtube.com/watch?v=<id>`.
3. Run the same post again only through the scheduler's retry. Expect one video, not two.

## 3. Public upload is not forced private

**[open]** Google's current docs say uploads from unaudited projects are not forced private. Some older pages say they are.

1. Publish the short MP4 with privacy Public.
2. In YouTube Studio, confirm the video is Public and not locked to Private. If it is locked, record it and the date: the quota audit (Operator tasks) becomes a launch blocker, not a later task.

## 4. Description rules

1. **[open] The 5,000-byte limit.** The spec's figure is recalled from memory and is not confirmed. In `rules.ts`, `captionMaxLength` is 5000 and `countYoutubeCaption` counts UTF-8 bytes. Publish a description of exactly 5,000 bytes of ASCII, then one of 5,001 bytes, then one of 2,000 characters that are 3 bytes each (6,000 bytes). Record which YouTube accepts. If the limit is in characters, or another number, change `captionMaxLength` and `countYoutubeCaption` and their tests.
2. Publish with `<` in the description. Expect "YouTube does not accept < or > in the description. Remove them and schedule again." and no upload started. Repeat with `>`.

## 5. Upload mechanics

1. **[open] Content-Length from workerd.** Part bodies are sent as `PUT` with a `FixedLengthStream` body. No test can show that workerd sends the right `Content-Length` for it (Bluesky upload uses the same pattern). Publish a video larger than 8 MiB (more than one part). Expect every part to be accepted. If Google answers `400` or `411` on a part, or the part is sent chunked, report it: the fix is in `resumable.ts` `uploadPart`.
2. **[open] Upload session host.** `assertSessionUri` accepts `www.googleapis.com` and `upload.googleapis.com`, https, a path under `/upload/`. Read the `Location` host Google returns (a Worker debug log of the host only; never log the whole URI, it is a capability). If Google returns another host, the publish fails at `start upload` with "The upload address from Google is not a Google upload address." (the check also fails on a port, user info or a path outside `/upload/`): add that host to the list in `google.ts` and `resumable.ts`. Do not widen it to a pattern.
3. Resume: start a publish of the long file and stop the network for about 30 seconds in the middle (or restart the jobs Worker). Expect the upload to continue from the byte YouTube has and end with one video.

## 6. Read the statistics

1. After the video is published, open insights. Expect views, likes and comments to match YouTube Studio at once.
2. Expect the channel's subscriber count. If the channel hides it, expect an empty value.
3. After 2 to 3 days, expect shares, watch time, average view duration and average view percentage. Before that, or under YouTube's privacy thresholds, they stay empty (not 0).
4. Expect the audience by age and gender for the last 28 days. An empty result is fine for a small channel.
5. **[open] Analytics quota cost (spec Open Question 5).** Google's pages do not say what one Analytics query costs or whether it shares the Data API's 10,000 units a day. In the Google Cloud console, open APIs and services, "YouTube Analytics API", Quotas and system limits. Note the daily limit and the usage before and after one insights sync of N videos. The tool makes one Analytics call per video per sync plus one for the audience. If the cost is high, plan the batched form (see the spec's "Metrics"), only after a live check that it is valid.

## 7. Publish longer than the token's life

**[open]** An access token lasts about 1 hour. Each `start upload` and `upload part <n>` step asks for a fresh credential inside the step (PR #80, `freshCredentialOf` with a 10-minute window). Tests prove the request is made; they cannot prove it on the real Workflows runtime.

1. Publish a video whose upload takes longer than the token life (a large file on a slow link, or a sleep before a late part).
2. Watch the Worker logs for the part steps after the token's expiry time. Expect no `401` and no `Reconnect needed`. A `401` on a part is a RetryableError of 601 seconds: if you see that, the step used an old token, and the fresh-credential call is not working on this runtime. Record it.
3. A channel limit check: for a channel that is not verified, a video over 15 minutes must fail at `check` with "This YouTube channel can upload videos up to 15 minutes. Verify the channel at youtube.com/verify, then try again." and the composer shows the same notice. For a verified channel, expect no notice.

## 8. Daily upload limit

Do not try to reach the limit on purpose (100 uploads a day by default for the whole project). If it is reached in normal use, expect the post to wait with "Waiting for YouTube's daily upload limit." and publish after midnight Pacific time. The log lines `youtube_upload_started` and `youtube_quota_error` carry `quotaBucket` (Pacific date) and `projectUploadsToday` (an advisory count in KV; a rerun of a step can count twice). Use them to decide when to ask for more quota.

## 9. Disconnect

1. Disconnect the channel in the app.
2. Expect: the card is gone. At `myaccount.google.com/permissions` the tool's access is removed (the adapter posts the refresh token to Google's revoke endpoint).
3. Try a scheduled post on the removed channel: it must not upload.

## Operator tasks before launch

These are not code and agents do not do them.

1. **App verification.** Both scopes are sensitive. Until Google verifies the project, only test users can connect and refresh tokens last 7 days. Submit the project for verification: consent screen, privacy policy and terms URLs (the app's `/privacy` and `/terms` already name YouTube API Services, the YouTube Terms of Service and the Google Privacy Policy), a demo video of the scopes in use, and a domain you own. After it is approved, unset `YOUTUBE_OAUTH_TESTING`.
2. **Quota audit.** `videos.insert` has its own bucket of 100 uploads a day for the whole project. Apply for the audit and quota extension right after verification and before public launch: developers.google.com/youtube/v3/guides/quota_and_compliance_audits. If section 3 showed forced-private uploads, do it first.
3. **Test users.** In "Testing", keep the test-user list current (limit 100).

## Log check

While you run the sections above, read the Worker logs. The provider logs only `youtube_upload_started` and `youtube_quota_error` (date and count). Confirm no access token, refresh token, client secret or upload session URI appears in any line, step name or error message.
