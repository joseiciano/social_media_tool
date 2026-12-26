# Bluesky provider: operator live check

Agents do not run this. It needs a real Bluesky test account, the deployed client key and a short MP4. The unit and integration tests use fakes (`fake-pds.ts`, `fake-video-service.ts`) and make no live call.

Open items this check closes are marked **[open]**.

## Before you start

1. Make the client key: `node packages/connections/scripts/make-bluesky-key.mjs`. It prints one ES256 JWK with a `kid`.
2. Set it as `BLUESKY_CLIENT_PRIVATE_JWK` on both Workers (same value). Never use the example key from `.dev.vars.example` in production.
3. Check `<BETTER_AUTH_URL>/connect/bluesky/client-metadata.json` returns 200 with the public key only (no `d` field).
4. Have two test files: a short MP4 (under 30 s, under 50 MB) and a 9-minute MP4 (under 300,000,000 bytes).

## 1. Connect through the tunnel (confidential client)

1. Open the app on its public HTTPS address (`BETTER_AUTH_URL`).
2. Channels, connect, Bluesky. Type your handle and sign in on your server.
3. Expect: the channel shows `@<handle>` and the display name.
4. Repeat with an empty handle (sign in on bsky.social) and, if you have one, with an account on another AT Protocol server.

## 2. Connect through loopback (dev)

1. Set `BETTER_AUTH_URL=http://127.0.0.1:<port>` and open the app on that exact address (not `localhost`; the callback must carry the session cookie).
2. Connect as in step 1. Expect the same result with no key set.

## 3. Post a video

1. Schedule the short MP4 with a caption such as `Test post https://example.com and #livecheck`, and an alt text.
2. Expect: upload, processing, one post. In the Bluesky app the link and the hashtag are clickable and the video plays.
3. **[open] Service auth.** Watch the `limits` step. It asks the PDS for a service token with `lxm` `app.bsky.video.getUploadLimits` and `aud` `did:web:video.bsky.app`. Confirm the PDS allows `getServiceAuth` for that `lxm` under the `transition:generic` scope. If the step fails with "Bluesky refused the request.", the scope or the `lxm` is wrong: report it, do not widen the scope without a decision.
4. **[open] Bare-domain links.** Post a caption with bare domains: `example.com`, `example.space`, `file.js`. Compare with the Bluesky app's composer. The adapter uses a short common TLD list plus any two-letter TLD, not the app's full list, so a newer TLD (`.space`) gets no link here but does in the app. Record the differences; extend the list in `facets.ts` if they matter.
5. Retry safety: after a post succeeds, run the same scheduled post again only through the scheduler's retry; expect one post, not two.

## 4. Read counts

1. Like, repost, reply to and quote the post from another account.
2. Open insights. Expect likes, replies, reposts plus quotes, and the follower count to match the app. Views stay empty.

## 5. Long processing run

**[open]** Access tokens last under 30 minutes and a processing run can last up to 30. The `post` step uses the credential read at the start of the run.

1. Post the 9-minute MP4 (below), or any video whose processing takes longer than the access token life.
2. Watch the `post` step. If the token ran out before it, the step throws "needs a refresh first" and a step retry does not fix it (the scheduler passes one credential for the whole run). Record whether the post lands. If it fails, the fix is a scheduler change: re-read the credential before each vendor step.

## 6. Video length (spec Open Question 1)

**[open]** The rule is 3 minutes (`maxDurationSeconds` 180 in `rules.ts`). No Bluesky source states the current limit; press reports say 10 minutes.

1. Upload the 9-minute MP4 directly to Bluesky (or through the tool with a temporary rule change on a test build).
2. If `getUploadLimits` allows it and the processing job completes with `JOB_STATE_COMPLETED`, raise `maxDurationSeconds` to 600 in `rules.ts`, update the rule tests and the "max 3:00" copy, and close Open Question 1.
3. If it fails, keep 180.

## 7. Disconnect

1. Disconnect the channel in the app.
2. Expect: the channel is gone, and the Bluesky app, Settings, Privacy and security, shows the tool's access removed (the adapter calls the server's `revocation_endpoint`; a server with none counts as done).
3. Try a scheduled post on the removed channel: it must not post.

## Log check

The provider logs nothing itself. While you run the steps, read the Worker logs and confirm no DPoP key, access token, refresh token, service token or the private JWK appears in any line.
