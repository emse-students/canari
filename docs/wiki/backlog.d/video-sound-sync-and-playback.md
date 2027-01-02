## P2 - Video: sound and sync readings on the Mi 9T, and why a CanaReel sometimes never loads

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; the iOS volume reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md)). It was taken and failed (below)._

### P2 - a CanaReel that never loads (owner, Android, 1.6.8, 2026-11-09): the outcome line is built, the cause is owed one reading

Reel videos stayed on their poster or spinner on a phone whose link shows `[CONNECTIVITY] slow link` episodes and requests with no response head. Built: one `[reel-view]` info line per reel view (first frame and its time, or `NO first frame` and the last stage reached, with the gate counts and the element's `readyState` / `networkState`, [reels](../frontend/modules/reels.md#one-line-per-reel-view-the-outcome-the-in-app-log-carries-owner-2026-11-09)). Since this entry was written, one scheduler orders media loads by lane with a foreground promote (#4525, `requestGate.ts`, `mediaBlobCache.ts`) and a media body that drops is typed `MediaUnreachableError` (#4124), which covers the old causes "the reel queues behind the feed" and part of "a dead request holds its slot".

Built since: the wait for a media GET's response head is its own info line, only when it passed 3 s or the load was given up on with none (`[media] <id>: slow response head` / `given up on after ... with NO response head`, `mediaHeadLog.ts`, [reels](../frontend/modules/reels.md#a-double-tap-on-a-reel-likes-it-2026-10-19)). Still unmeasured: which of the following is the cause on the phone. A reel whose ref names no codecs is read whole (about 28 MB, about 55 s at 400 kbit/s); a preload still on the wire at the swipe races the stream's own ranges; the engine may take the bytes and decode nothing.

Reading that settles it (also count the `[media]` head lines per `[reel-view]` that says `NO first frame`: `NO response head` names a server that never answered, `slow response head` a slow link): pre-release on the Mi 9T, link shaped with the TCP shaper ([offline-and-weak-network](../frontend/offline-and-weak-network.md), profiles 400/400 kbit and 800/50 kbit), open CanaReels from the feed, swipe ten reels at the reader's pace, cut the link mid-download and restore it; export the in-app log and count the `[reel-view]` lines by `stopped at` stage and gate counts. Fix only what that count names.

### P2 - a video's sound ran ahead of its picture: fixed (holes restored, a constant 30 fps), owed the phones' own readings

Fixed in #3058 ([video-preparation](../frontend/video-preparation.md#constant-frame-rate-and-the-audio-holes-the-decoder-closes)); shipped in `v1.6.6`. Built: the restore's success now writes one info line (`[video-prep] audio holes restored: ... chunks matched packets one for one ... pre-pass decode N ms`, `describeHolesRestored`), so the in-app log of the phone answers both questions below. Reading: on the Mi 9T prepare a holed-audio clip (the `tools/video-av-sync` source) from the gallery, export the in-app log, expect that line (a `NOT restored` line instead names the decoder's counts) and note the pre-pass milliseconds. Owed: the `tools/video-av-sync` rows through the Mi 9T's own encoder and decoder (the iPhone 12 leg is dropped, 2026-12-24: the bench iPhone is not detected) (the restore rests on one decoded chunk per packet, checked by a `console.error` never observed there) and the pre-pass decode timed on a phone; no row is recorded in device-verification. The CI row on a committed AAC source is built (`committed-aac-96`, step of `Test Frontend (Svelte)`, [README](../../../tools/video-av-sync/README.md)).

### P3 - the video speaker follows the device volume: Android built; iOS failed once, fixed, owed the next alpha's reading

Built: Android (`DeviceVolumeWatch`, arithmetic by `DeviceVolumeTest`) and iOS (`canari_ios.mm`, `CanariObserveDeviceVolume`, KVO and page pull), see [video-player](../frontend/modules/video-player.md#the-sound-state). The native halves are compiled only by the app builds, so the readings are the proof.

**Read on the bench iPhone 12, `1.12.6-alpha.6`, 2027-01-02: FAIL.** Cold launch at volume 0, the glyph struck in all six states; syslog showed one `volume changed` at registration, then only `page pull` lines, always 0.000000 at a real volume of about 0.25, and three hardware presses produced none. The app process's audio session was never active; fixed by activating an ambient one before each read.

Reading on the next alpha, bench iPhone 12, syslog filtered on `[CanariIOS]` (not a `Reading owed - ` entry). Start: force-quit, volume 0, silent switch off, cold launch, open a feed video (CanaReels). Six states, then four controls:

1. volume 0, before any tap: glyph struck. Syslog: `listening for the device volume`, `device volume 0.000000 sent (volume changed)`, `... sent (page pull)`;
2. volume up 4 presses: glyph NOT struck; one `device volume 0.2xxxxx sent (volume changed)` per press, rising (about 0.06 each);
3. tap the speaker glyph (sound on): not struck, sound heard;
4. volume down to 0: struck at the last press, `device volume 0.000000 sent (volume changed)`;
5. volume up: not struck, sound heard again, the choice of step 3 kept;
6. home, change the volume, return: the glyph follows. `stopped listening`, then `listening` and the new value. A stale value here (an iOS 18 report on developer forums) fails the step;
7. play music in another app, open Canari: the music keeps playing;
8. silent switch ON, unmuted reel: it is still heard;
9. with the second bench device, a voice call: both sides heard, on the usual output, before and after opening a video;
10. lock the phone, call it, answer from the LOCK SCREEN: both sides heard; with the phone held to the ear the screen goes off (`call proximity (...): page=1 outputs=[Receiver] receiver=1 now=1`); hang up, open a feed video: the glyph follows the volume again.

No line `ERROR device volume unreadable` anywhere. Mi 9T: press volume down to 0 on a feed video, the glyph strikes; up, it returns to the reader's answer; also a cold start at volume 0 (struck at once).
