# Interface checks on a phone

Purpose: checks of gestures, keyboard, layout, the conversation and the share path on real devices. Width, text size and rotation emulations are in [driving](device-driving.md).

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## Read receipts follow the peer's opening

send from one phone with the peer online; the sender must show the reader head and double check within a few seconds of the peer opening, no reload; for own-devices clearing, the other device's title `(n)` and row badge drop within 4 s; the web console must show `[READ] <peer> has read up to ... (server clock)` and no `[READ] REFUSED`.

## Dev redeploy under a sending phone

dev drill under a sending phone: stop dev's `chat-delivery-service` (about 40 s) while the Mi sends a text to a web seat every 6 s; expect edge access log 502/503 for the phone's own native HTTP requests (the page's `fetch` sees few: the send runs in the native client), screen reads "En attente du serveur..." never "Echec"/"Non confirme", after restart the held sends go out once each. `serve-dev.yml` is a `workflow_call` library and cannot be run by `gh workflow run`.

## Share into Canari (Android SEND intent and share targets)

a SEND intent with `file://` stream must be refused (`scheme 'file' is not content://`), a `content://` stream without read grant refused (`SecurityException`); granted `content://` PDF/video copied, picker "Envoyer a..." lists conversations most recent first; `android.intent.extra.shortcut.ID` logs `suggestion=true` and preselects; `dumpsys shortcut` lists share targets `c:<id>` and Settings > Preferences > "Suggestions dans le partage" OFF clears them (`ShareTargets: clear: n target(s) removed`).

## Emoji picker and setting

Devices: iPhone (picker), both phones (setting). Picker: pre-release, killed app, conversation with a message; tap a reaction "+" then the composer emoji button on a second run, with the setting on "Canari" mode: on the FIRST open after cold launch no blank or growing cell in "Smileys et emotions", no empty "Recents" tile, nine tab icons, no stray glyph; capture the first frame. Setting (an install that had the app before the update): (1) nothing chosen: Settings > Preferences > "Emojis" = "Systeme", platform emoji everywhere incl. skin-toned thumb in one glyph; (2) picker cells centred at picture size, nothing clipped; (3) "Canari" redraws the open conversation in Noto without restart, cold start opens in pictures with no system glyph on the first frame; (4) back to "Systeme", cold start draws no picture first; (5) jumbo emoji-only message large in both modes; (6) under "Systeme" a poster export still shows Noto. Status: owed (picker on iPhone, setting on both).

## I. Enrolment sheet under a light theme

Set the phone to light mode, open the biometric enrolment sheet, see whether it renders light (it once rendered DARK under LIGHT; `dark:` is right on web, suspect is the native runtime). Status: owed on native.

## Q. Conversation list clears the bottom nav (cleared on Pixel 6a)

Standing recipe if the reservation changes: on a freshly installed build (a stale bundle hides CSS changes) assert `scrollHeight > clientHeight` on the list, `paddingBottom` = `4rem` + safe-area (88 px there), scrolled to the end the last tile clears the nav (`elementFromPoint` returns the tile), and witness scrolling by CDP `scrollTop` across a real swipe (see TRAP). Status: passed; offline pull-to-refresh spinner direction unrun.

## Check V - camera swipe on a fresh Feed after publishing

Device: Mi 9T, account that may publish. Steps: 1) Feed, publish a post from the composer (modal closes itself). 2) immediately swipe right from the Feed (`adb shell input swipe 200 1200 1000 1200 180`): camera opens first time. 3) repeat three times. Expected: `/camera` every time. Fail looks like: no camera; read `historyOverlayStackDepth()` over CDP, a leftover overlay is still registered. Status: passed 4 of 4 with injected swipes (not a finger); delete the bench posts afterwards. `historyOverlayStackDepth` verified.

## Check X - the scroll after an edge swipe

Device: Mi 9T, real finger (adb-injected edge gestures may not behave as a finger). Preconditions: build with `[swipeBack]` lines, gesture navigation on, a conversation long enough to scroll, console over CDP or logcat. Steps: 1) open the conversation, tap the text field, close the keyboard with the system back swipe from the left edge: expect `[swipeBack] armed at x=<small>` then `[swipeBack] touch cancelled (tracking=true...)`, conversation STILL open. 2) immediately scroll mid-screen with one finger: does it move on the FIRST stroke? 3) repeat the edge swipe, wait 3 s, scroll; then scroll from the edge strip. 4) interpretation: swallowed WITH a `cancelled` line before it = the engine after a cancelled sequence, the question moves to the WebView (record it, do not patch the page); swallowed with NO `cancelled` line = the page never saw the edge touch. Status: OWED on the Mi 9T. `swipeBack` verified in frontend/src/lib/actions.

## Check W - the composer stands still while the keyboard rises

Devices: Mi 9T and iPhone 12. Method: over CDP sample `.chat-composer-footer` `getBoundingClientRect().top` every animation frame while tapping the text field of an open conversation (store iOS build is not inspectable: read the composer from WDA's MJPEG stream, ~22 frames/s). Steps: 1) Mi 9T: top goes from ~877 straight to ~532 with NO frame near 174, `visualViewport.height` never reads below `innerHeight` by a keyboard's worth. 2) iPhone 12: top goes from 766 straight to ~487 pt, no ~400 ms plateau at 465, closed composer back at 766 in one frame. 3) open and close the keyboard five times each: no frame outside the two resting positions, on iOS also the web composer must not be drawn a keyboard height lower for ~250 ms while the native "+" twin is already at 487. 4) Mi 9T, long DM: open keyboard, Back, scroll up ~150-300 px, tap field: thread goes to its last message above the composer (`[ChatArea] keyboard opened: follow-bottom`). 5) open keyboard, Back, tap "+": the menu and NO keyboard; tap field then "+" again: menu over the keyboard, keyboard still up. Fail looks like: web composer and dev banner sliding up over the glass header on iOS. Status: Mi 9T steps 1-3 passed with the system keyboard (LatinIME); iPhone steps 2 passes, step 3 FAILED on the last reading (3 of 3 rises) and is OWED again on a build carrying the fix; steps 4-5 OWED on the Mi 9T.

## Check DT - a double tap likes a post

Devices: Mi 9T (CDP console) and iPhone 12 (in-app log). Preconditions: build with `doubleTapLike`; bench account; a feed holding a text post, a photo post, a poll post and a reel, none reacted to. Steps: 1) reel in the viewer: double tap the picture: heart at the finger, one `like` line, video keeps playing; again: heart + `already reacted, heart only`, no request; close: card shows the heart reaction; single tap toggles controls AT ONCE. 2) reel card in the feed: double tap likes and viewer does NOT open; single tap opens after ~250 ms and plays WITH sound if sound was turned on. 3) photo post: double tap likes, no lightbox; single tap opens lightbox. 4) text post: double tap likes, no word selected, no zoom or tab slide; long press still selects. 5) poll option: double tap votes/unvotes as before and does NOT like. 6) VoiceOver (iPhone) and TalkBack (Mi 9T): the reaction button still likes ("Ajouter une reaction", then the heart); photo activation opens the lightbox at once; no screen-reader gesture likes. 7) haptic: Mi 9T ticks on a like with vibration on, silent with it off; iPhone stays still (no web vibration). Fail looks like: two `[doubleTapLike] press ended (touch)` with no `click` after = the engine's own double-tap recognizer swallowed both clicks (the one case worth a detector change, only once seen with a finger); no `press ended` at all = touches never reached the card. Status: OWED on both phones. `doubleTapLike` verified.

## Weak-network upload resume (Mi 9T)

Weak-network/upload read on Mi: Wi-Fi off with `svc wifi disable` (no SIM), "Envoyer", force-stop, relaunch with Wi-Fi back; expect `[UPLOAD-RESUME] ... resumed: the server holds k/n part(s)` with k > 0 then `completed`, one `sent in` per target. Mid-upload cut: Wi-Fi off 12 s about 3 s after send; read console over CDP.

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
