# Media, live and call checks

Purpose: checks of photos, video, PDF, CanaReels, lives and calls, one device each unless a pair is named. Reference timings are in [reference values](device-reference-values.md).

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## Video metadata strip check

1. Send a probe MP4 (GPS atom, make/model, title/comment/artist keys, 2020 creation time, named tracks) from the Files picker; the receiving web seat downloads the decrypted blob.
2. Run `exiftool -a -G1` and a byte scan.
3. Expected: chip reads `video.mp4`, 1280x720 H.264+AAC, no GPS/Make/Model/Keys/Title/Artist/Comment, dates `0000:00:00 00:00:00`, handlers `Mediabunny*`, no `udta/meta/uuid/xyz/mdta/keys/ilst/com.apple` boxes.
4. A camera take carries no probe tags so proves only "nothing added".

## Large video path (Mi 9T)

1. Large-video path on Mi 9T: Dev's media ceiling is read from `/api/media/limits` (50 MiB on dev, so pick-time limit 15 min; about 31 min at 100 MiB).
2. Expected: "Preparation de la video...
3. N %" within ~2 s of Publish with cancel, pickers greyed; cancel mid-way keeps the composer; a video over the duration limit is refused at pick with "Video trop longue : 15 min maximum.".

## M. PDF preview on Android

**Devices / needs:** 

1. Open a POST carrying a PDF: first page renders full-width under the file row;
2. Open a chat message carrying a PDF: first page in the 44 px icon square (an `<img alt="Aperçu de la première page du document">` fed from a blob:, naturalWidth above 0). `ConversationMediaPanel` and `AssociationDocumentManager` show no preview on purpose; a password-protected vault document cannot be previewed. Prod nginx must serve `pdf.worker.min.*.mjs` as `application/javascript` (HEAD it).

**Status:** step 2 passed on Android; step 1 (PDF in a POST) still owed.

## M-bis. Several documents in a post

**Devices / needs:** iPhone 12 and Mi 9T.

1. Post with three PDFs: three compact rows, no preview, no file request (no `downloadAndDecrypt` in the log);
2. Tap a row: spinner then in-app reader; tap another while the first loads: ignored;
3. Tap a row's download button: spinner then the share/save sheet appears BY ITSELF (no second tap; a save finishes after the tap, WKWebView and Android save path must accept that) and the file is the right one;
4. A post with ONE PDF still shows its first page and saves in one tap.

**Status:** owed on iPhone (and Mi 9T save path).

## Check CR - the composer's camera films a CanaReel

**Devices / needs:** Mi 9T, iPhone 12. Preconditions: pre-release, bench account, console for `[reel-capture]`, `[reel-publish]`, `[POST_COMPOSER]`. Check CR - the composer's camera films a CanaReel (steps 3, 5, 9 "Garder comme post" superseded by RV).

1. "+" -> new post, type text, "Ouvrir la camera", HOLD shutter ~3 s: review, then "Suivant" opens "Nouveau CanaReel" with the amber "CanaReel : supprime au bout de..." line ABOVE the identity and the text as caption.
2. "Publier": toast "CanaReel publie", camera and composer gone, feed shows a 9:16 reel card opening the reel viewer; reopening "+" does not offer the text again; server row `kind='reel'` with `durationMs`.
3. A TAP (photo) in the composer's camera: "Ajouter" attaches, no publish step.
4. Edit an existing post -> its camera -> HOLD: "Ajouter" attaches the video, no publish step.
5. Back/edge swipe from the publish step returns to the take, a second asks to discard, a third closes the camera onto the composer (iPhone: native tab bar and chrome stay hidden while the camera is up).
6. Back DURING upload (60 s take on a throttled network, from the tab AND from "+"): nothing happens, back arrow greyed, `Back refused: the publish is past its upload` (verified in ReelPublishSheet.svelte), ONE reel appears; screen reader reads the 30-day notice first when opened from "+".
7. Poll or schedule switched on, then camera HOLD: "Ajouter" attaches, no publish step. Note the 30-day wording predates RV's 1-year rule (see RV step 5).

**Status:** OWED on both phones.

## Check RV - every vertical video of 90 s or less is a CanaReel, kept a year

**Devices / needs:** Mi 9T, iPhone 12. Preconditions: pre-release on an estate serving `maxAspectRatio`, bench account, console for `[PUBLISH-QUEUE]`, `[reel-capture]`, `[reel-publish]`, `[reel-rule]` (verified: reelRule.ts). Why on hardware: `videoWidth`/`videoHeight` must honour the rotation tag (an Android portrait clip is often stored 1920x1080 + 90 degrees).

1. "+" -> new post -> "Photo/video" -> a PORTRAIT gallery video under 90 s filmed upright with the system camera, caption, "Publier": log `one video 720x1280, N ms: a CanaReel`, a reel card opens the reel pager, `my-reels` lists it with `expiresAt` a year out.
2. A LANDSCAPE video, then a 2-minute portrait video: log `a post`, ordinary post video.
3. Portrait video PLUS a photo, or with a poll: a post.
4. CanaReels tab -> gallery -> landscape video: toast "Un CanaReel est une video verticale...", no review; a portrait one reaches the review and publishes as a reel.
5. Composer camera HOLD: step shows "Une video verticale de 90 secondes au plus est un CanaReel : supprime au bout de 1 an" and NO "Garder comme post"; the tab's step reads "Visible 1 an...".

**Status:** OWED on both phones.

## Check RR - CanaReels rail, comments sheet, photo pages

**Devices / needs:** Mi 9T, iPhone 12 (and a desktop browser for step 8). Preconditions: build with `ReelActionRail` (verified) against a social-service serving `multiMedia`, bench account, at least two reels and one post of exactly one photo, console for `[reel-viewer]` and `[reel-comments]`.

1. Rail: heart, comments, send bottom-right over every page with numbers, clear of caption and player bar, at 1x and 200 % text.
2. Heart: filled and count +1 (`heart ... like`), tap again empty (`take back`); double tap on the rail likes nothing more; on a post reacted with a non-heart emoji the rail shows that emoji; two fast taps on a slow network send one request (`in flight, ignored`); comment count matches the card on a post of more than twenty comments.
3. Sheet: rises over the lower ~60 %, reel keeps playing; keyboard does not cover the field; sending shows on the card after closing the viewer; close by grabber drag, Back (viewer stays), tap the reel above, the X; a swipe over the list scrolls and does not close.
4. Report a comment: reason dialog drawn ABOVE the viewer.
5. Send: toast says link copied; clipboard holds `/posts/<id>`.
6. Photo pages: one-photo post appears among reels, picture whole, no player bar, caption lower, same rail; a two-photo post never appears.
7. VoiceOver/TalkBack: rail reads "J'aime, N reactions", "Commentaires, N commentaires", "Partager"; sheet takes focus on open and returns it to the comments button on close.
8. Desktop wheel: one notch = next/previous reel; a hard spin of a free-spinning wheel and a trackpad flick each turn ONE page (`[reel-viewer] wheel` once per gesture); ctrl+wheel zooms and does not turn; with the sheet open the wheel scrolls the list; over an unfolded caption it scrolls the caption.

**Status:** OWED on both phones.

## D-camera, in-app camera in the composers

**Devices / needs:** Mi 9T and iPhone 12 (one reading each).

1. Chat, "+" > "Ouvrir la camera": overlay covers the conversation; a tap takes a photo; a HOLD does NOT film; no microphone prompt (refuse the microphone, photo still works); "Ajouter" STAGES the photo, sending gives an ordinary image bubble; draft and scroll are exactly as before; Back (Android) / edge swipe (iOS) ends the review then closes the camera.
2. New post, "Ouvrir la camera": a tap gives a photo, a hold a video; "Ajouter" attaches; the published post is a post (post retention), not a reel; no sound button in the review.
3. Android: no system camera app is launched at any point; the library picker still opens. 4. iPhone: the camera prompt is the in-app one.
4. Camera over the keyboard and over a conversation with a pending draft; a denied camera shows the refusal screen with no native fallback.

**Fails when:** native camera launched, a microphone prompt in chat, the draft lost.

## VoIP ring announces a video call as video

**Devices / needs:** iPhone 12 locked, app killed, dev build (`CALLS_VIDEO_ENABLED`, `calls_mode = audio_video` on dev), second device calls with VIDEO.

1. Video call: CallKit shows the video-call label and video button, log `[CanariCallKit] voip push type=call_ring call=... video=1` then `ringing call=... video=1`;
2. Answer, unlock: camera on (`pending accept hasVideo` true, local preview), caller sees video;
3. AUDIO call: `video=0`, audio screen, camera off;
4. With `calls_mode = audio` the server refuses a video ring: no CallKit ring.

**Status:** owed on the iPhone.

## Check Y - watching a live

**Devices / needs:** Mi 9T and iPhone 12 (one broadcasts, the other watches, then swap). Preconditions: a build carrying the viewer (`LIVE_ENABLED` verified in CreatePostForm.svelte), a broadcaster sealing in format v1 (the app's own broadcaster; the WP-L1 `live-bench` seal reads "Live indisponible" by design), console over CDP/WebKit bridge for `[LIVE]` lines.

1. Phone A starts a live; B's Feed shows the LIVE card on top naming A; tap: `[LIVE] viewer joined <id> at segment N`, picture and sound (after one tap on the sound button), LIVE badge, time on air counting. Glass-to-glass clap test vs the WP-L1 reference.
   - Buffer policy (L-F1): watch 2 minutes with the Mi 9T as A: no `stalled at` line and no run of `seek to the live edge (stall)` past the first delivery gap; `waiting while seeking` allowed; record `target buffer now N ms`.
2. Airplane mode on B 20 s: "Reconnexion..." never "Live complet"; back online: `seek to the live edge (catch-up)`, no replay of the gap; kill A's network 20 s: B shows "Le live est interrompu, il devrait reprendre." and recovers with A.
3. Close the viewer (X, then Android Back) and reopen: seat count must not grow (`DELETE /api/lives/:id/seat` in the access log).
4. Cap: on dev set `LIVE_VIEWER_CAP` to 1 (operator change on dev, put back afterwards, verified in live-seats.ts), watch from a browser, then B: "Live complet" with "Reessayer"; close the browser viewer, tap Reessayer: plays.
5. Background B 10 s then 40 s (past the 30 s seat lease): back at the live edge or "Live complet", never a frozen frame.
6. End the live on A: B reads "Le live est termine" within ~1 s, video stops, no more `[LIVE]` poll lines. Record per phone: MSE flavour (`MediaSource` Mi 9T, `ManagedMediaSource` iPhone), any `append failed` or `did not open`, and whether `endstreaming` from `ManagedMediaSource` (ignored in v1) starves the iPhone.

**Status:** OWED on both phones.

## Check VQ - call video at 720p and its quality ladder

**Devices / needs:** Mi 9T and iPhone 12. Preconditions: dev pre-release carrying the ladder, bench account per phone, a desktop profile (`bun tools/cross-client-harness/callpeer.mjs`, verified), phone screen on, room temperature, above 50 % battery, UNPLUGGED for heat runs; procedure and commands are on frontend/modules/calls.md "Measuring it on the phones".

1. Climb: video call from desktop on good Wi-Fi; phone logs `[Call] camera captures WxH at F fps`, ladder logs `starts on 480p30 (degradationPreference=unset)` (NOT `video quality ladder not started`); within ~10 s `video quality up 480p30 -> 720p30`, `callpeer` shows 1280x720 (or 720x1280), ~30 fps, 0 freezes. A call through TURN (`relay` in the path line) stays at 480p30 by design, not a failed climb.
2. Cost, 5 min per rung: CPU, temperature, battery drain at 720p then 480p, compared with an audio call of equal length on the same phone.
3. Drop: throttle the phone's link: `video quality down` within ~4 s naming its evidence; "Votre video est envoyee en qualite reduite" at 360p15 or below; call never freezes longer than the drop; lifting climbs one rung per ~8 s.
4. IPhone CPU: VP8 is software only; read `limit=` on the `video ... send=` line through 5 minutes at 720p; `video quality down ... limit=cpu ... enc=NN%` means 720p is too much for it (drops on cpu only with the encoder busy half the time); after it the ladder must hold the lower rung rather than walk further down while `limit=cpu` lingers. `starts on 480p30` verified in callVideoQuality tests.

**Status:** OWED on both phones; record numbers in device-readings-2026-10.md.

## LIVE-B1. The broadcaster on both bench phones

**Devices / needs:** Preconditions: both phones on a PRE-RELEASE (Settings > A propos shows `X.Y.Z-alpha.N`), two dev accounts sharing a space, the other phone watching in the app (check Y); `lives_mode` is the runtime switch. The broadcaster on both bench phones. Save the in-app log after each run: `[LIVE-PIPE] summary` and `[LIVE-BROADCAST]` lines decide each row (they never carry a key or segment byte).

Each row on the Mi 9T AND the iPhone:

1. Ten minutes on air: chip "En direct", rules screen (60 min, 60 s from the server), red badge, `on air (recorder 1)`, a summary every 30 s with `not on keyframe 0` and `dropped 0`.
2. Home for about 20 s then back: "Camera en pause", same live, the viewer sees a gap then catches up (`recording paused: the app is in the background`, `on air (recorder 2)`, `generation 2 begins at +<ms>`).
3. Home 90 s: the end screen says the live stopped while the camera was paused, no camera opens.
4. Airplane about 20 s: quiet "Reconnexion..." with a backlog that drains, nothing ends.
5. End, "Continuer" keeps, End again confirms; the viewer's live ends.
6. Unplugged, 30 min on air: note the battery and the heat; under 60 % the rules screen warns (Android only).
7. The screen stays on through row 1 without a touch (a `no Screen Wake Lock API here` line is a finding).
8. The first segment of recorder 2 has `tfdt` equal to the `+<ms>` of `generation 2 begins`, not plus the first recorder's runtime (`rebaseFragment` assumes a fresh recorder restarts at zero; never measured).
9. Airplane about 90 s: the end screen says the connection was lost too long and the camera light is off.
10. End while offline: the camera light goes off AT ONCE and the screen says the last seconds are being sent, with "Quitter sans attendre".

## CALL-L1. A 1:1 audio call between the two bench phones

**Devices / needs:** Preconditions (each is a reading): both on a PRE-RELEASE talking to dev; two dev accounts sharing a DIRECT conversation with no block between them; the panel "Appels" reads "Autorises"; both apps OPEN in the foreground with the screen on (a killed app is not rung unless the native ring is compiled); accept the microphone prompt at the first call; save the in-app log after each call.

A 1:1 audio call between the two bench phones, dev builds only (`CALLS_ENABLED = CALLS_COMPILED || deployEnvironment() === 'development'`).

1. One p2p call connected then left IDLE over 60 s: no "Reconnexion...", dev call-service log `p2p paired` and no `held dead`, `keepalive-lost` or `not taken within` (proves the keepalive Pong crosses the tunnel and nginx).
2. The Mi 9T taps "Appel audio", the iPhone rings in-app (`server ring sent - answer window open`, `p2p room ready`).
3. The iPhone answers: each hears the other 30 s (`connectionState=connected`, `selected path ... relayed=yes|no`, `E2E encrypting audio`/`decrypting audio`, `remote track unmuted kind=audio`).
4. Hang-up: both leave, a call line in the conversation, no `terminal failure`.
5. Repeat reversed.
6. Nobody answers: after 60 s the ring stops with a missed-call line.
7. Callee killed: nothing rings (expected).
8. Callee sets "Appels" to "Non autorises": refused with a missed-call line; back to "Autorises" rings.
9. Wi-Fi off 6 s on the Mi 9T in a connected call: the call does not end, audio returns (`resuming`, `resume attempt N/15`, `pair resumed`, then `no ICE restart` or `ICE restart 1/3` and `media path restored`).
10. The same for 14 s, then as callee.
11. Wi-Fi off 90 s (over the 60 s seat grace): the call ENDS on both (`p2p seat EXPIRED`; Mi 9T `resume refused (call-over)` or `not restored after 15 resume attempts`).
12. A suspended app (lock one phone over 30 s, unlock; again backgrounded): either the call goes on or the partner shows "Reconnexion..." about 20-30 s then the call ENDS about 60 s later, never stuck past about 90 s; record whether the app was suspended.
13. IPhone microphone in the background: the iOS job's `UIBackgroundModes of the built app:` lists `audio`; lock then background 60 s in a connected call: the Mi 9T keeps hearing it and no `the system took the microphone` appears; route changes (AirPods, wired headset) and a 2 s interruption (alarm, Siri) log `the system took the microphone` / `gave the microphone back after N s` pairs: false "Le telephone de ... a coupe son micro" notices are the risk;
   - the audio mode is app-wide, so out of a call record whether reel or voice-message playback continues when locked.
14. A build with video calls a build with video forced off: the audio-only side shows no video, the call goes on past 30 s and logs `the peer sends video - this build is audio only`; never `media flowed AROUND the transform on receiver:video` or a `CallE2eBypassedError` end. Record per direction the verdict, `relayed=` and the build per phone.

**Fails when:** ure signatures: `ICE servers HTTP 503` is a missing dev TURN pair or an exhausted budget; `startCall/acceptCall refused - RTCRtpScriptTransform unavailable` is a WebView without the E2E transform (an engine finding, never degrade); `WARN remote audio still muted after 5s` or `E2E decrypt failed` is media that arrives unheard (note both MLS states); `ERROR E2E key mismatch` is a `send_fp` that differs from the other side's `recv_fp` (different epochs or a build older than the v2 wire);

`signalling refused: <reason>` names `room-full`, `group-mismatch`, `token-refused` or `call-over`; `the relay gave no resume token` is a call-service that predates resume; `connectionState=failed` with no `selected path` is no candidate pair at all.

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
