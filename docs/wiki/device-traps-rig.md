# Web seats, the harness rig and dev: traps that void a reading

Purpose: what the desktop browser seats, the harness (`tools/cross-client-harness`) and the dev estate do that
looks like an app defect or hides one. Phone-specific traps are in [Android](device-traps-android.md) and
[iOS](device-traps-ios.md).

## Web seats and browsers

- The rig browsers run `--use-fake-device-for-media-stream`, which also makes `getDisplayMedia` a synthetic picture: a
  screen-share reading proves the scenes, not a real capture. A real pass uses a shim `getUserMedia` (canvas and tone)
  and a browser TAB chosen with `--auto-select-tab-capture-source-by-title`; Chrome ignores that flag for a WINDOW and
  `--use-fake-ui-for-media-stream` picks the ENTIRE screen: never share the entire screen (stop at once, delete the
  live and the screenshots).
- A group-call dial from a web seat needs `launch.mjs start w2 --fake-media`; without it the dial fails client side
  ("L'appel n'a pas pu demarrer"), nothing reaches the server and the run reads as a miss.
- Browser offline emulation does not close an open WebSocket: close it through CDP (`Runtime.queryObjects` on
  `WebSocket.prototype`, then `close(4000)`); blocking the ws URL does not hold (the app reconnects in 1 s).
  A route change (`history.pushState`) is not a refetch: a check that a LIST contains something must reload.
- A layout probe waits about 1.6 s after load (`animate-rise-in` still moves the column and reads as 12 px of false
  overflow). Chromium CDP checks do not cover the Firefox/Safari static-mask fallback of `.text-fade`.
- The rig's Chrome seats report `Notification.permission` `denied` and CDP `Browser.setPermission` does not move it, so a
  hidden-tab web notification cannot be read on the rig. The chrome-devtools MCP browser holds no dev session: drive
  the rig's Chrome profiles over CDP with a throwaway script, never pass a password as a tool argument.
- A web seat that keeps its device key never shows the PIN gate, even after a browser restart: PIN-gate rows move to a
  phone. A seat whose vault copy is dropped (to test a wrong PIN) ends sealed under the old PIN and must be re-enrolled
  as a new device: do the wrong-PIN row last. A spare seat whose vault is locked by an older PIN must NOT be recovered
  (that resets the PIN for every device): make a NEW device with `newdevice.mjs` (its re-enrolments write `HEAL-NEW-0`
  FAIL records in `results.ndjson` that are not readings).
- After "End the live" on a web seat, a second "En direct" while the first screen is open leaves a pre-live sheet whose
  start never enables: close the overlay first. `video-switch` fps rows vary run to run (27.7 then 16.2 fps) and cannot
  prove a regression alone.
- A localStorage count after a wipe is never asserted at zero (the page writes `PARAGLIDE_LOCALE` back as soon as it
  renders); a `CanariDB*` database count IS asserted at zero.
- On the dev zone Cloudflare injects JS detections that the CSP blocks, so every document load logs exactly ONE
  `securitypolicyviolation` (`script-src-elem` inline) and one CSP console error for the `challenge-platform` script: not an
  app defect; any count above 1, or a rise during an action, is the app's. The embedded Android app (served from
  `tauri.localhost`) never sees it.
- Rig sweeps that reload the app 17-27 times a minute under one account spend the per-account `listRevokedLeaves` throttle
  (600/min) and log thousands of `[THROTTLE] REFUSED` lines: a method artefact. `GET /api/users/me/notes -> 410` on a fresh
  device's first load is intentional (the account holds no notepad) and makes the HEAL-NEW run read PASS-DIRTY. The
  `[MLS] key package worker state DISCARDED` guard line is expected ([key-package-pool](protocols/key-package-pool.md)).
- Two conversations of a seat with one title make `--to` ambiguous (click the tile by title and preview, then `send.mjs`
  without `--to`). The rig's names file lives in the main checkout: `launch.mjs`, `send.mjs`, `recv.mjs` run from there.
  A click on the label "Publier" also matches the account picker ("Publier en tant que"): match the exact text.
- A reading of a leaf-refresh or server window overlapped by a release or deploy is `VACUOUS`; Docker reads a fractional
  `--since` exactly but the log clock is the container's: open a window two seconds early.
- A commit POST held at the request stage is released by `fail()`; one released by `release()` while offline fails by
  itself: both read as a transport failure (CDP `Fetch` fault, `Network.emulateNetworkConditions`).
- Git Bash rewrites a leading `/` argument: `MSYS_NO_PATHCONV=1` for device paths, `F:/` local paths (also for bun);
  `run-as ... /data/data/...` goes through PowerShell.

## Dev estate and fixtures

- `/api/lives/*` answers 404 on every route when the request carries no `X-Canari-Client-Version` header
  (`LiveEnabledGuard`, `apps/social-service/src/lives/live-enabled.guard.ts`), which looks exactly like "lives off" or an
  audience refusal: send the header on every lives call before reading code.
- A non-student bench account has no route: cursus is the identity provider's attribute and the OIDC sign-in
  (`findOrCreateFromOidc`) REPLACES it at every sign-in. After each sign-in empty it in dev's database (`users.cursus='[]'`,
  promo and formation NULL) and read `GET /api/users/me` (`cursus: []`) before the reading.
- Dev users exist only through an identity-provider sign-in; a fixture `users` row cannot sign in, so a FIFTH sending
  account cannot be fabricated. The bench holds four accounts and each phone names all four, so "unknown author" and
  "first message from someone with no conversation" readings are impossible (`ChannelBannerAuthorTest` guards them).
  No account can be given a user avatar (`users` has no avatar column); an association logo is the only feeder.
- Grants for bench accounts name the account by its OIDC SUBJECT (`subjectFor` in `accounts.mjs`), never the display name
  (a display-name grant hit the wrong user). The bench accounts' `firstName` on dev is their whole display name, so the
  longest allowed live name cannot be staged.
- A dev product cannot be activated through the API while dev's payment onboarding is not done (PATCH `isActive` answers
  400); a dev SQL write makes it visible for hint anchors only and checkout on it answers 400.
- A waiting (`awaitingAdmission`) seat is not rung (`[ring] ... has no other member to ring`); a dev reading that needs a
  third free seat is often unavailable: stage groups yourself and delete them at the end.
- The community-creation rate limit answers 429 on `POST /api/channels/workspaces` after about a dozen creations by one
  account in a sitting: spread creations over accounts.
- The daily push cap hides engagement pushes: `PUSH_BUDGET` (`apps/social-service/src/posts/engagement-push-cap.ts`) counts
  booking and event openings, three a day; reset the account's `engagement_push_days.pushed` to 0 on dev first or the
  first event logs `withheld ... (cap ...)` and rings nothing. A person listed under "Notifications reduites" has their
  push withheld (`push withheld by the bell`) while the bell row is kept: set "Tout recevoir" first. The birthday tick
  is hourly at minute 13 from 08:00 Paris. A campus-trend push needs the "Notifications push de suggestions" switch ON, a
  post inside its 24 h window, a per-account weekly slot and the dev threshold (3 on dev, `CAMPUS_TREND_THRESHOLD`,
  default 10) crossed through two staged synthetic reaction keys.
- A salon text is `POST /api/channels/:id/messages` to the social service: a deploy-502 drill for a SALON send stops dev's
  `social-service`; stopping `chat-delivery-service` covers only DMs and groups.
- A moderator purge reading needs a PORTRAIT video published by a NON-admin author (a landscape one is a plain post) and a
  device that has NOT played it (a cached copy keeps playing; the file route answers 410). A named-reader (grant-only)
  reading needs an account holding nothing else (a MODERATE holder reads any post with comments visible).
- A replay hole above 60 s cannot be produced from a live (the server stops a live after 60 s away; the largest hole is
  about 53 s). A replay opens with `loop` on, which never fires `ended`: turn `loop` off to read the end. A stream-level
  audio/video reading hooks `SourceBuffer.appendBuffer` on the viewer seat and compares each fragment's `tfdt` and
  durations; it proves a rule acts, never a person's clap offset. A dark scene on the back camera still gave 30 fps; only
  the FRONT camera in the dark dropped to 12-13 fps.
- A server log dies with its container (a deploy recreates it): a production reading that names a DAY is taken from the live
  container before the next recreate. A hardware check and a push to `main` are mutually exclusive (each CD deploy restarts
  every container and destroys the logs that would carry the report).
- Never paste a `[Call] encryption key derived from MLS (fp=...)` line of a build older than 2026-10-21 into the public
  repository: it printed key bytes (the current `media keys derived from MLS (... sha256)` line is a hash).
- A frame showing a third-party notification with a real person's message is deleted and re-taken under Do Not Disturb;
  frames showing a tester's face are not kept; screenshots, logcat, DOM captures and ids stay out of the repository.

## Tools

- `a1tester.mjs` REFUSES a tag whose `release.yml` run is not among the last 30: read the estate from the account's device
  panel ("Canari <version>"). CDP `Runtime.enable` replays the console from page load.
- On a phone with no enrolled finger the biometric proof can only be seeded through CDP by writing
  `canari_biometric_last_prompted_unlock_at`: it tests the cadence decision, not a real success.
- Firing the notification's exact `PendingIntent` with `am start` is faithful, but the instrument types the PIN in about
  130 ms (a person adds 1.5-3 s): tap-to-usable latencies understate a human's. A Springboard banner, a `tap
  <text>` and tree polls cost seconds: use known coordinates and report polls as polls of a tree, not a trace.
- A hand-taken reading not driven by a runner is not in the ledger and `rows.mjs` will not see it. TAB-3b refuses when two
  DM tiles share a title on one seat (a deleted-conversation ghost, whose clearing is destructive).
- A Minesweeper win cannot be played to the end through WDA or adb taps in reasonable time.
