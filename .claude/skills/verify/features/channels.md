# Channels page (layout A, view 1b)

`/channels` shows the header (title, "New profile", "Connect account"), the attention banner, cards grouped by profile with a dashed "+ Connect to <profile>" card at the end of each group, and the connect panel. With one profile and nothing connected it shows the empty state. The sidebar profile filter shows one group. The connect panel is a side panel from 768px and a dialog on a phone.

## Sub-features

- `channels-empty`: after sign-up, "No channels yet" and the "Connect account" button.
- `channels-new-profile`: "New profile" opens the inline form; "Create profile" adds the group and says "Profile <name> created." in the live region; a duplicate name shows "A profile with this name already exists."
- `channels-groups`: cards sit under their profile (platform badge, name, handle, status pill, API or Buffer, "0 queued", "Not synced yet"); each group ends with "+ Connect to <profile>"; the sidebar filter shows one group.
- `channels-connect-panel`: profile select (defaults to the card's profile), platform radios (platforms not set up are disabled with "Not set up on this server"; Fake appears with `DEV_ROUTES=1`), "Account handle (optional)" sent as `hint`, "Connect directly" and "Through Buffer" (disabled until a Buffer adapter exists), then "Connect <platform>" goes to `/connect/<provider>/start`.
- `channels-keyboard`: Enter opens the panel, Tab stays inside, Escape closes, focus returns to the button or card that opened it.
- `channels-reconnect`: after the Fake sign-in is broken (`POST /__dev/fake-platform/faults` with `{"expireAccess": "<credential id>"}`, then `POST /__dev/fake-platform/use` with `{"channelId": "<id>"}`), reload: the region "Accounts that need attention" says "1 account needs attention." and the card is amber with "Reconnect needed" and a "Reconnect" button. Reconnect then Allow as the same handle says "Reconnected Fake @<handle>." and the banner is gone; another handle says "You signed in as @<other>. Sign in as @<handle> to reconnect this account." and nothing changes.
- `channels-side-panel`: selecting a card opens the side panel (a dialog at 390px) with Status, Queued posts and Last sync boxes and `?selected=<channel id>` in the address; reload keeps it; Escape or Close shuts it and focus returns to the card.
- `channels-disconnect`: "Disconnect this account" shows "Disconnect Fake @<handle>?" with "Posts already published stay on Fake." (no post count until the scheduler registers); Cancel returns to the link; "Disconnect" removes the card, says "Disconnected Fake @<handle>.", drops the sidebar count, and `GET /__dev/fake-platform/calls?credentialId=<id>` lists one `revoke` shortly after.

## How to get to it (user POV)

- Sign up at `http://localhost:5199/sign-up`; open Channels; at 390px and 1280px, in light and dark.

## Driving it

Preconditions: launched and doctor ok.

- Browser flow: `pnpm test:e2e` (`apps/web/e2e/channels-layout.spec.ts`, `channels-connect.spec.ts`, `channels-reconnect.spec.ts`, `channels-disconnect.spec.ts`) at 390px and 1280px, with axe in both themes. Compare with `apps/web/shell_prototype.html?variant=A`.

## Gotchas

- Do not run `pnpm test:e2e` and the launched dev server together: both use `apps/web/.wrangler/`.
- The "Connect account" control is a button that opens the panel, not a link.
