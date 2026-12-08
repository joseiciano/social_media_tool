# Channels page (layout A, view 1b)

`/channels` shows the header (title, "New profile", "Connect account"), the attention banner, cards grouped by profile with a dashed "+ Connect to <profile>" card at the end of each group, and the connect panel. With one profile and nothing connected it shows the empty state. The sidebar profile filter shows one group. The connect panel is a side panel from 768px and a dialog on a phone.

## Sub-features

- `channels-empty`: after sign-up, "No channels yet" and the "Connect account" button.
- `channels-new-profile`: "New profile" opens the inline form; "Create profile" adds the group and says "Profile <name> created." in the live region; a duplicate name shows "A profile with this name already exists."
- `channels-groups`: cards sit under their profile (platform badge, name, handle, status pill, API or Buffer, "0 queued", "Not synced yet"); each group ends with "+ Connect to <profile>"; the sidebar filter shows one group.
- `channels-connect-panel`: profile select (defaults to the card's profile), platform radios (platforms not set up are disabled with "Not set up on this server"; Fake appears with `DEV_ROUTES=1`), "Account handle (optional)" sent as `hint`, "Connect directly" and "Through Buffer" (with `DEV_ROUTES=1` the dev-only Fake Buffer adapter makes it available; the card reads "Uses your Buffer plan. No insights." before a Buffer sign-in, then "... N of M Buffer channels used.", and is disabled with "Buffer is not available: all M Buffer channels are in use." when N = M), then "Connect <platform>" goes to `/connect/<provider>/start`.
- `channels-buffer-connect`: "Through Buffer" then "Connect Fake" goes to the Fake sign-in page (field "Number of Buffer organizations"); with 2 organizations the picker says "Choose an organization" and "Continue" shows "Buffer channels to add to <profile>"; with 1 organization the channels show at once; "Add n accounts" says "Account connected through Buffer." and the card says Buffer; the header says "Buffer: N of 3 channels used"; a second "Through Buffer" skips the sign-in.
- `channels-keyboard`: Enter opens the panel, Tab stays inside, Escape closes, focus returns to the button or card that opened it.
- `channels-reconnect`: after the Fake sign-in is broken (`POST /__dev/fake-platform/faults` with `{"expireAccess": "<credential id>"}`, then `POST /__dev/fake-platform/use` with `{"channelId": "<id>"}`), reload: the region "Accounts that need attention" says "1 account needs attention." and the card is amber with "Reconnect needed" and a "Reconnect" button. Reconnect then Allow as the same handle says "Reconnected Fake @<handle>." and the banner is gone; another handle says "You signed in as @<other>. Sign in as @<handle> to reconnect this account." and nothing changes.
- `channels-side-panel`: selecting a card opens the side panel (a dialog at 390px) with Status, Queued posts and Last sync boxes and `?selected=<channel id>` in the address; reload keeps it; Escape or Close shuts it and focus returns to the card.
- `channels-disconnect`: "Disconnect this account" shows "Disconnect Fake @<handle>?" with "Posts already published stay on Fake." (no post count until the scheduler registers); Cancel returns to the link; "Disconnect" removes the card, says "Disconnected Fake @<handle>.", drops the sidebar count, and `GET /__dev/fake-platform/calls?credentialId=<id>` lists one `revoke` shortly after.

- `channels-move`: in the side panel, "Move to another profile" opens a radio list of profiles; choosing one shows "Profile: <from> → <to>" in the review box "Review changes before you save" and an indigo border on the card; "Save" moves the card into the other group, says "Moved Fake @<handle> to <profile>." and changes the sidebar counts; "Discard" or Escape leaves the card where it was.
- `channels-connect`: HTTP drive: `GET /connect/fake/start?intent=connect&profile=<id>` answers 302 to `/__dev/fake-oauth/authorize`; `POST` of that form (handle, accounts, decision=allow) answers 303 to `/connect/fake/callback`; the callback answers 302 to `/channels?result=connected`; one `channel` row exists.
- `channels-secret-encrypted`: `provider_credential.secret` has no `fake-at-`, `fake-rt-` or `accessToken` text, does not start with `{`, and `secret_key_id` is set.
- `channels-use-token`: `POST /__dev/fake-platform/use` with `{"channelId": "<id>"}` answers `{"outcome":"ok"}`.
- `channels-reconnect-http`: `POST /__dev/fake-platform/faults` with `{"refresh":"reconnect","expireAccess":"<credential id>"}`, then the use route answers `ReconnectNeededError`, status is `reconnect_needed` and `/channels` shows "Reconnect needed"; `GET /connect/fake/start?intent=reconnect&channel=<id>` and the same sign-in end at `result=reconnected` with status `active`.
- `channels-move-http`: the `updateChannel` server function (id read from `/src/server/channels.ts`, body `{channelId, profileId}`) answers 404 for an unknown profile id and leaves `channel.profile_id` as it was; for a profile of the workspace it answers 200 and `profile_id` changes.
- `channels-disconnect-http`: the `disconnectChannel` server function (id read from `/src/server/channels.ts`, body `{channelId}`) answers 200 and the channel row is gone.
- `channels-buffer`: HTTP drive: `GET /connect/buffer/start?intent=connect_buffer&profile=<id>&platform=fake` answers 302 to the Fake sign-in; with 2 organizations the callback answers `/channels?choice=<id>`; the `chooseAccounts` server function answers 400 for a channel before an organization and 404 for an unknown choice, 200 for organization 2 (a new `account_choice` lists `<handle>-o2-1` first), then 200 for the Buffer channel (`publish_via = buffer`, `external_account_id` the serviceId); `provider_credential.plan_limits` is 3 with `plan_limits_at` set; `/channels` says "Buffer: 1 of 3 channels used"; a second start answers `/channels?choice=<id>` with no sign-in.
- `channels-fake-calls`: `GET /__dev/fake-platform/calls?credentialId=<id>` lists a `revoke` within 40 seconds.
- `channels-logs` (CON-019): the dev server log has `channel_created`, `credential_reconnect_needed`, `channel_changed`, `channel_disconnected` and `organization_selected`, and no token, `accessToken`, `refreshToken` or `code_verifier`.

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`; open Channels; at 390px and 1280px, in light and dark.

## Driving it

Preconditions: launched and doctor ok; `COMPOSE_PROJECT_NAME` set to the compose project that runs Postgres (the drive reads rows with `docker compose exec postgres psql`, like the signup and deletion drives, because `/__dev/db` runs one fixed query only).

- Scripted drive: `verify.sh channels` signs up a throwaway user, runs the HTTP steps above, prints one `PASS <sub-feature>` line each and `PASS channels`, or `FAIL channels step <sub-feature>: <what>` with exit 1. It never prints a token, code or response body of the callback or use route.
- Failure checks: `VERIFY_CHANNELS_BREAK=plaintext` overwrites the stored secret with plaintext (fails `channels-secret-encrypted`); `VERIFY_CHANNELS_BREAK=norevoke` deletes the channel row in SQL instead of disconnecting, so no revoke is sent (fails `channels-fake-calls`).

- Browser flow: `pnpm test:e2e` (`apps/web/e2e/channels-layout.spec.ts`, `channels-connect.spec.ts`, `channels-reconnect.spec.ts`, `channels-move.spec.ts`, `channels-disconnect.spec.ts`, `channels-buffer.spec.ts`) at 390px and 1280px, with axe in both themes. Compare with `apps/web/shell_prototype.html?variant=A`.

## Gotchas

- The `expireAccess` mark is not cleared by a same-account reconnect (the credential id stays), so the drive checks status `active` after reconnect and does not call the use route again.
- Fake faults are global in KV for one hour; the drive sets `refresh=reconnect` together with `expireAccess` so the refresh consumes it.

- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
- The "Connect account" control is a button that opens the panel, not a link.
