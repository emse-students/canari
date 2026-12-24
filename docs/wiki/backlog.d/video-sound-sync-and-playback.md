## P2 - Video: sound, A/V sync, the gated switch, seek and CanaReel loading

target: 1.12.4

### P2 - a CanaReel that never loads (owner, Android, 1.6.8, 2026-11-09): the outcome line is built, the cause is owed one reading

Reel videos stayed on their poster or spinner on a phone whose link shows `[CONNECTIVITY] slow link` episodes and requests with no response head. Built: one `[reel-view]` info line per reel view (first frame and its time, or `NO first frame` and the last stage reached, with the gate counts and the element's `readyState` / `networkState`, [reels](../frontend/modules/reels.md#one-line-per-reel-view-the-outcome-the-in-app-log-carries-owner-2026-11-09)). Since this entry was written, one scheduler orders media loads by lane with a foreground promote (#4525, `requestGate.ts`, `mediaBlobCache.ts`) and a media body that drops is typed `MediaUnreachableError` (#4124), which covers the old causes "the reel queues behind the feed" and part of "a dead request holds its slot".

Still unmeasured: a media GET with no response head has no watch of its own (`fetchMediaObject`, `httpRangeSource`); a reel whose ref names no codecs is read whole (about 28 MB, about 55 s at 400 kbit/s); a preload still on the wire at the swipe races the stream's own ranges; the engine may take the bytes and decode nothing.

Reading that settles it: pre-release on the Mi 9T, link shaped with the TCP shaper ([offline-and-weak-network](../frontend/offline-and-weak-network.md), profiles 400/400 kbit and 800/50 kbit), open CanaReels from the feed, swipe ten reels at the reader's pace, cut the link mid-download and restore it; export the in-app log and count the `[reel-view]` lines by `stopped at` stage and gate counts. Fix only what that count names.

### P2 - a video's sound ran ahead of its picture: fixed (holes restored, a constant 30 fps), owed the phones' own readings and a CI row

Fixed in #3058 ([video-preparation](../frontend/video-preparation.md#constant-frame-rate-and-the-audio-holes-the-decoder-closes)); shipped in `v1.6.6`. Owed: the `tools/video-av-sync` rows through the Mi 9T's and iPhone 12's own encoders and decoders (the restore rests on one decoded chunk per packet, checked by a `console.error` never observed there) and the pre-pass decode timed on a phone; no row is recorded in device-verification. Also a committed AAC source so a copied-audio row runs in CI: Chrome on Linux has no AAC encoder, so the rig must take a committed source instead of encoding one (`tools/video-av-sync/README.md`).

### P3 - the video speaker follows the device volume: both producers built, owed the phones' readings

Built: Android (`DeviceVolumeWatch`, `canariAudio.mediaVolume()`, arithmetic by `DeviceVolumeTest`) and iOS (`AVAudioSession.outputVolume` KVO in `canari_ios.mm`, `CanariObserveDeviceVolume`, answering the page's `canariDeviceVolume` pull message with the same `canari-device-volume` event; the page side by `deviceVolumeBridge.pull.test.ts`), see [video-player](../frontend/modules/video-player.md#the-sound-state). The two native halves are compiled only by the app builds, so the readings are the proof.

Reading, Mi 9T and iPhone 12 (procedure, taken the day the alpha is installed; not a `Reading owed - ` entry): open a video in the feed, press volume down to 0, the speaker glyph shows struck; also start the app at volume 0 and reopen it (struck at once, with no key press); press up, it shows the reader's own answer again, and the stored `canari-video-sound` never changes. On the iPhone also read the in-app log for `listening for the device volume` and `device volume ... sent` lines (a value that never arrives names the cause: the handler missing, or `outputVolume` unreadable before the audio session is active; then activate the session in the shell and re-read).
