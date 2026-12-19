# Reference values to compare a new reading with

Purpose: the latest measured value of each quantity a reading is compared with, on the bench phones (Mi 9T release APK,
iPhone 12 TestFlight). A new value far off one of these is a finding; a value close to it is a pass. These are references, not
promises: re-measure on the build under test and replace the line when a newer reading differs for a known reason.

## Push and notification path

| Quantity | Value |
| --- | --- |
| DM with the screen off: notification posted after the send (Mi 9T, `dumpsys notification`) | about 0.23 s |
| Reaction push reaching a backgrounded Mi 9T | about 4 s after the click |
| Call answered from the ring, `E2E proven` after the native tap | Mi 9T backgrounded 2.6 s, killed app 6.7 s end to end; iPhone killed app 3.5 s |
| Notification tap to conversation, cold, behind the PIN, Mi 9T release | PIN gate 1.7 s, `/chat` 2.0-3.0 s, composer usable 3.2 s, notified row 3.7 s |
| Same, warm (backgrounded 6 s) | composer 0.9 s, notified row 1.8 s; send click to outbox `sent` 0.5-0.6 s |
| PIN submitted to `MLS ready` (Mi 9T) | median 0.44 s |
| iPhone F1 notification tap, "Rester connecte" ticked | warm: page drawn 0.7-0.9 s, settled 1.3-1.5 s; killed: page 1.0-1.1 s, pane settled 1.4-1.5 s before `MLS ready` (1.7-1.9 s); keystore unlock about 70 ms |
| iPhone notification extension, large MLS state (about 31 MB) | `processPeakMB` 40 on a decrypt; the budget is about 50 MB (a build at 65 MB was jetsam-killed) |
| Salon push catch-up against a 32-commit-behind key group | iPhone `replay since epoch=19 took 67 ms` (state 1.77 MB, peak 3 MB); Mi 9T `replay since epoch=99 took 363 ms` (state 2.9 MB); both far under 10 s |
| Apple's advice for background pushes | 2-3 an hour; the mail check sends 6 an hour across ten slots |
| Mi 9T device row on dev under `push_mode = wake` | `wakeVersion = 1`, `wakeCapable = t` |
| Production push coverage | no installed-app device runs without a registration (`[PUSH_COVERAGE]`) |

## Chat, storage and boot

| Quantity | Value |
| --- | --- |
| Mi 9T cold start (`am start -W` to the last route) | 236-291 ms; online cold first paint of the feed 2.6-3.1 s (20 cards, 0 warnings) |
| Offline cold start | exactly 10 warnings (ten families): the noise baseline |
| Boot pull drain | 4 frames in 191 ms (Mi 9T), 3 in 56 ms (iPhone); 65-message catch-up drains in 1.6 s |
| Native MLS checkpoint (Mi 9T) | manager lock held 0-2 ms, seal and write median 2 ms (p95 5, max 9) up to a 304 KB state |
| DM open / salon open with 56 rows (Mi 9T) | 257-349 ms / 293-412 ms, one long task each; first bubbles 237-265 ms |
| Community first mount (Mi 9T, `community-open.mjs --runs 6 --start cold --net none --cpu 1`) | tap to rail 384 ms, tap to salons 717, salon to messages 1048, reopen 919; the 200 ms target is not met |
| Resume with 27 communities and 3 private salons | about 10 requests (one `key-group-versions`); cold starts 2.4-6.7 s |
| PIN change re-seal | `[DEVICEKEY_CHANGE] Re-sealed under the new device key: messages=734 seeds=11 outbox=0`, "PIN modifie" in 1.6 s; other devices re-enter the PIN |
| Redeploy of dev under a sending phone | sends continue, no failed mark; held sends go out once each after the restart |

## Media and live

| Quantity | Value |
| --- | --- |
| Photo send re-encode | a 4032x3024 JPEG with GPS arrives as 1600x1200 `image/webp`, 60 KB, no EXIF; the in-app camera frame is 718x1278 |
| About 13 MB video send, Mi 9T | `[video-prep]` 12.9 to 7.4 MB (720x1280) in 12 s, `sent` at +6.3 s |
| 47 MB upload on the iPhone | one resumable session, 46 parts, 15.8 s (about 3 MB/s); client limit 50 MB ("Limite : 50 Mo") |
| Link rate on bench Wi-Fi, 13.6 MB upload | Mi 9T 1.4-1.6 MB/s, iPhone 2.4 MB/s |
| Take preparation | Mi 9T 4 s take 2.0 to 0.8 MB in 3 s; iPhone 30 s take (25.7 MB raw) 8-12 s |
| Chat camera hold limit | stops at 60.0 s on the Mi 9T (63 s hold sent a 0:59 tile), 60.16 s on the iPhone |
| Long video picked in the composer (iPhone, 3:42 4K60 HEVC, 336 MB) | system copy about 2 min 18 s, compression about 12.5 min |
| CanaReels viewer frames, Mi 9T | p50 16.6 ms, p95 16.8 ms, 0-1 frames over 25 ms in 5 s; with 3 swipes up and down `gfxinfo` 2.15 % janky, p99 46 ms |
| Reel loop seam on a trimmed reel | 100-117 ms; an old untrimmed reel 250-267 ms |
| PDF reader, 81-page 14 MB scan (Mi 9T) | first page painted 0.66 s, sharp 0.85 s; page 40 drawn 28 ms |
| Live glass-to-glass | 5.8 s p50 (reference); 8.7-10.0 s iPhone to Mi 9T with a viewer buffer grown to 6.2 s; about 3 s more behind a Mi 9T delivering segments in pairs |
| Live segment upload, iPhone on dev Wi-Fi (2 s segment, about 484 kB) | PUT mean 664 ms, p95 971 ms; manifest poll p50 201 ms; a 10 min live ran with no reconnect |
| Live replay cost | Mi 9T 0.50 GB/h, iPhone 0.87 GB/h; design ceiling 1.04-1.39 GB/h; production about 1.1 GB per hour of live |
| A/V offset of a replay at 12.4 fps | +50 ms at the end (slope about +0.21 ms/s); a 30 fps live drifts +25 to +29 ms flat |
| Noise suppression cost per call frame | Mi 9T 1.2-1.3 ms (12-13 % of real time), iPhone 0.45-0.6 ms (4.5-6 %), `ns_fallbacks=0` |
| Live poster size | iPhone 18-37 KB, Mi 3.7-3.8 KB (dark preview); bound 256 KiB |
| Orientation turn | new layout on screen 373-467 ms (iPhone); Mi 9T `draw released` 256-374 ms |

Per call each device logs `[CALL_REPORT] call=<roomId> phase=<tick|end> ... connect_ms ring_ms relayed rtt_ms loss_in_pct dec_fail`: record
`connect_ms`, `relayed`, `rtt_ms`, `loss_in_pct`, `dec_fail` per direction. Only `relayed=yes` is billed as TURN.

## Layout

| Quantity | Value |
| --- | --- |
| Mi 9T system keyboard rise | composer top 869.5 to 524 CSS px in one frame, back in one frame; in 4 of 5 rises one frame reads `visualViewport.height` 230 against `innerHeight` 588, absorbed by `computeSnapshot` |
| iPhone keyboard overlap | alphabetic keyboard `overlap=301 -> webview height 543`; emoji keyboard `overlap=388`; closed `overlap=0 -> webview height 844` |
| iPhone safe area | `safe area bottom 34 pt`; glass tab pill ends at 823 pt, composer at 810 pt, home indicator about 833 pt |
| Mi 9T `--safe-area-inset-bottom` | 24 px (49 px with three-button navigation) |
| Conversation list reservation | 64 px nav plus 24 px safe area = 88 px `paddingBottom` |
| Bench touch targets | voice button 44 px, reaction buttons 44 x 44, composer gap 6 px at 436 px wide |
| Minesweeper smallest cell | floor 16 px at 115 %/130 % text on 360x640 |
