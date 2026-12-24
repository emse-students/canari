# Calls: the version floor and the store answers

Part of the [calls module](calls.md); the rollout order that makes them blockers is in [turning calls on in production](calls-production-rollout.md).

## minClientVersion

- No wire compatibility is owed to an older production client: every earlier stable had `CALLS_ENABLED = false`.
- **The first calls stable ignores `hasVideo`** (B0): a later build with video sends video invites to it and it answers as audio.
- **A callee on an older stable cannot answer**: the in-app invite is dropped and logged (`calls disabled - ignoring signal`); an older
  Android rings nothing (`calls disabled`); an older iPhone gets the generic FCM ALERT, and a build before the flip has NO `call_ring`
  case in its notification extension, so the alert goes down the MESSAGE ladder until `minClientVersion` rises past it. The caller sees
  the call go unanswered, then the missed-call line. The push token row carries no app version, so the server cannot ring "only the
  devices that can answer".
- **Decided (Q3)**: `minClientVersion` is raised to the first calls stable once BOTH stores serve it.

## The store answers (B14)

The owner's one-off clicks (App Store Connect, Play Console); **a store's definition restated here is (unverified against today's
text)**, re-read the form before filling it ([store-ugc-answers](../../store-ugc-answers.md)).

- **Apple**: the committed `Info.plist` carries `voip` AND `audio` (`CALLS_NATIVE_RING_COMPILED = true` since 2026-10-30), so the review
  notes must SHOW the CallKit ring (a call to a locked iPhone rings on the CallKit screen) because 2.5.4 refused a `voip` mode it could
  not locate on 2026-08-31, and what `audio` is for ("an ongoing call keeps its microphone when the screen locks"). **The notes drafted
  before 2026-10-31 said the app uses neither CallKit nor PushKit: that is FALSE, never submit them as written.** The purpose strings
  name audio and video calls (microphone) and video calls (camera), asserted by `callsCompiled.test.ts`; the app declares no
  `NSLocalNetworkUsageDescription` in a store build. A pre-release calls (and, on dev, offers video) with the stable's strings, so an
  EXTERNAL TestFlight group would reach Beta App Review with a purpose string never mentioning calls: the flip's alpha stays with
  internal testers.
- **Review notes and demo accounts**: two PRODUCTION accounts sharing a direct conversation, call permission allowed, no block; a team
  member answers the second account in a stated window; the sign-in is "Connexion externe (service-account)"; credentials go in the
  Sign-In Information fields, never in this repository. The video paragraph is true only while `calls_mode` is `audio_video`; if
  production is still at `audio` at submission it reads "built in this version and being opened in stages", never claiming a button
  the reviewer cannot find. From the conversation a member can report and block the other, and a blocked member cannot call.
  **Unverified**: whether a service account can be rung at all (the exclusion found is a FEED filter; never tried): read by one call
  between the two accounts on production in the review window (P7, P8) before the submission.
- **The video**: recorded on the iPhone during the Tier B runs (call from a DM, the microphone prompt naming calls, both heard, the
  screen locked mid-call and the voice carried, hang-up).
- **Privacy labels and Data safety** (decide with B5's wording so forms and `/legal/privacy` agree; facts: register row C21 and the
  Cloudflare processor row): call audio and video E2E, never stored or readable by the server (whether that is "not collected" under
  each store's definition is **unverified**; read the current form first); call metadata in clear (room binding, presence, ring fan-out,
  logs per C13): Usage Data > Product Interaction / App activity > Other actions; the IPs seen by the peer and by Cloudflare on every
  ANSWERED call: probably no new row; `[CALL_REPORT]` lines: not collected (the log leaves only when the member exports it); the ring
  push carries ids only (never a name, decision 6; C7, C21). Video adds "Photos or Videos"/"Photos and videos" and "Audio Data" asks;
  no new Android permission (`CAMERA` is declared). The listing texts: [store-listings](../../store-listings.md#2-the-current-play-texts-and-what-is-stale-2026-10-09).
- **Google Play**: the foreground-service declaration for `FOREGROUND_SERVICE_MICROPHONE` is FILLED (2026-10-21); `USE_FULL_SCREEN_INTENT`
  belongs to the native ring; the Data safety form is updated the same week as the stable.

