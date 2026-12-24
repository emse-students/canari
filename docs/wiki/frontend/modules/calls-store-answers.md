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


## Reusable texts (App Review notes and purpose strings)

**Microphone and camera purpose strings** (asserted by `callsCompiled.test.ts`; the whole-word match `appels?`/`calls?` holds the microphone one):

| Where | Text |
| --- | --- |
| `Info.plist` base and `fr.lproj` microphone | `Canari utilise le microphone pour vos appels audio et vidéo, pour enregistrer des messages vocaux et le son des vidéos que vous filmez pour vos publications et vos CanaReels.` |
| `en.lproj` microphone | `Canari uses the microphone for your audio and video calls, to record voice messages and the sound of the videos you film for your posts and CanaReels.` |
| camera | names video calls ("pour vos appels vidéo" / "for your video calls"), repeated in `project.yml` |

(Before 1.5.2 the microphone text read "audio calls" / "appels audio" only.)

**App Review notes, draft (English; App Store Connect > App Review Information > Notes).** Bracketed parts are filled at submission.

> Canari is the messaging app of the Mines Saint-Etienne student community. This version offers one-to-one AUDIO and VIDEO calls between two members who share a direct conversation. Calls are end-to-end encrypted: the sound and the picture go directly between the two devices, relayed through Cloudflare's TURN service only when no direct path exists, and our servers never receive them. Nothing is recorded.
>
> To test: (1) on the sign-in screen, choose "Connexion externe (service-account)" and sign in with the account given in Sign-In Information; (2) open the direct conversation with [second account]; (3) tap the call button in the conversation header [confirm the label on the review build] - iOS asks for the microphone, and the request names calls; (4) a member of our team answers on a second device [window, Europe/Paris, and a contact to arrange another time]; (5) during the call, lock the screen: the call continues. That is what the `audio` background mode is used for - an ongoing call keeps its microphone while the screen is locked.
>
> For a VIDEO call, tap the video-call button in the conversation header [confirm the label]: iOS asks for the camera, and the request names video calls. The camera runs only during the call; the member can turn it off or switch cameras from the call screen, and it is turned off while the app is in the background (the audio continues) and back on when the app returns.
>
> [REWRITE before submitting: show the reviewer where `voip` is used. A call to a locked iPhone rings on the CallKit screen (`canari_push.mm` registers PushKit and reports every VoIP push to CallKit), see [the native ring](calls-native-ring.md).] From the conversation, a member can report and block the other; a blocked member cannot call.

**Still owed (the owner's one-off clicks):** the answers to the privacy-label table above, the demo account pair, the App Review video, and the Play Data safety form. The purpose strings and the legal texts are done.
