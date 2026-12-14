# Media library drive

`verify.sh media` drives the media library over HTTP on a clean local stack: a three-part upload, the row, a range read, the public link, its release, the delete, empty storage and the log lines. It needs Postgres and wsproxy through Docker, the launched dev server and `DEV_ROUTES=1`. Storage is the local R2 binding, so it runs offline.

## Sub-features

- `media-upload`: sign up a throwaway user; `beginUpload` (server function id read from `/src/server/media.ts`) for a 40 MiB MP4 built by `scripts/build-mp4.mjs` (the same bytes `buildMp4` writes); `PUT /files/uploads/<id>/parts/1..3` with the `Origin` header; `completeUpload` answers 200. A second upload of 100 zero bytes named `junk.mp4` is refused with 422 and leaves no row.
- `media-row`: SQL on `video`: `ready`, `mp4`, `h264`, 640x360, 7 s, `size_bytes` equal to the file.
- `media-range`: `GET /files/videos/<id>` with `range: bytes=100-199` and the session cookie answers 206, `content-range: bytes 100-199/<size>`, and the 100 bytes equal the file's.
- `media-public-link`: `GET /__dev/media/keys` without a session is 401; `POST /__dev/media/link` with `{"videoId","label"}` answers `{ "url" }`; `GET` on the URL with no cookies and a range answers 206 with the file's bytes; `HEAD` answers 200; one changed character in the `mac` answers 404.
- `media-release`: `DELETE /__dev/media/link` releases the links the drive made; the same URL answers 404.
- `media-delete`: `GET /__dev/media/keys` lists exactly `<workspace id>/videos/<video id>`; `deleteVideo` answers 200; the row is gone; the session route answers 404.
- `media-storage-empty`: `GET /__dev/media/keys` lists no key.
- `media-logs` (REQ-035, CON-019): the dev server log has `video_upload_started`, `video_ready`, `video_rejected`, `video_deleted`, `video_link_created`, `video_link_released` and `video_link_refused`, and no `mac`, no link URL (the request line shows `/files/public/[redacted]`) and no storage key.

## Dev routes (only with `DEV_ROUTES=1`; 404 otherwise, 401 without a session)

- `GET /__dev/media/keys`: `{ "keys": [...] }`, every R2 key under the session workspace's prefix.
- `POST /__dev/media/link`: body `{ "videoId", "label" }`; creates the public link for a ready video of the session workspace (owner `verify-drive`); 404 for another workspace's video.
- `DELETE /__dev/media/link`: releases every link that owner holds in the session workspace; `{ "released": n }`.

## Driving it

Preconditions: launched and doctor ok; `COMPOSE_PROJECT_NAME` set to the compose project that runs Postgres; Node 22.18 or newer (the build script imports a `.ts` file).

- Scripted drive: `verify.sh media` prints one `PASS <sub-feature>` line each and `PASS media`, or `FAIL media step <sub-feature>: <what>` with exit 1.
- Failure checks: `VERIFY_MEDIA_BREAK=range` sends the range read without the cookie (fails `media-range`); `VERIFY_MEDIA_BREAK=release` skips the release (fails `media-release`).
- Browser flows: `pnpm test:e2e` (`apps/web/e2e/media-*.spec.ts`).

## Module checks (not part of the drive)

- Coverage: `pnpm vitest run --coverage --coverage.include='packages/media/src/**/*.ts' packages/media` reports at least 80% lines (92.6% at ticket 11).
- Privacy Policy: section 6 says a temporary public link is deleted after the post goes out and ends 24 hours after it was last given out; section 7 lists videos among what "Delete account" deletes. Change the text and `apps/web/src/legal/effective-dates.ts` together.

## Gotchas

- The part PUTs need the `Origin` header equal to `BETTER_AUTH_URL`; the launch pins it to the run's port.
- The drive leaves its throwaway users in the database, like the other drives.
