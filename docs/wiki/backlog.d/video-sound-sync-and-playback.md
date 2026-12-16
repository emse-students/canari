## P2 - Video: sound, A/V sync, the gated switch, seek and CanaReel loading

target: 1.11.1

### P2 - a CanaReel that never loads (owner, Android, 1.6.8, 2026-11-09): the outcome line is built, the cause is owed one reading

Reel videos stayed on their poster or spinner on a phone whose link shows `[CONNECTIVITY] slow link` episodes and requests with no response head. Built: one `[reel-view]` info line per reel view (first frame and its time, or `NO first frame` and the last stage reached, with the gate counts and the element's `readyState` / `networkState`, [reels](../frontend/modules/reels.md#one-line-per-reel-view-the-outcome-the-in-app-log-carries-owner-2026-11-09)). Since this entry was written, one scheduler orders media loads by lane with a foreground promote (#4525, `requestGate.ts`, `mediaBlobCache.ts`) and a media body that drops is typed `MediaUnreachableError` (#4124), which covers the old causes "the reel queues behind the feed" and part of "a dead request holds its slot".

Still unmeasured: a media GET with no response head has no watch of its own (`fetchMediaObject`, `httpRangeSource`); a reel whose ref names no codecs is read whole (about 28 MB, about 55 s at 400 kbit/s); a preload still on the wire at the swipe races the stream's own ranges; the engine may take the bytes and decode nothing.

Reading that settles it: pre-release on the Mi 9T, link shaped with the TCP shaper ([offline-and-weak-network](../frontend/offline-and-weak-network.md), profiles 400/400 kbit and 800/50 kbit), open CanaReels from the feed, swipe ten reels at the reader's pace, cut the link mid-download and restore it; export the in-app log and count the `[reel-view]` lines by `stopped at` stage and gate counts. Fix only what that count names.

### P2 - a seek ahead in a streamed video fetches every segment before its target

A stream appends 1 MiB segments in order (`segmentedMediaStream.ts`, `openConsumer`); a seek past the buffer runs the loop on until the target is buffered, so a seek to 90 % of a 60 MB video downloads 54 MB first. No direct seek exists (`tfra` is parsed only for the duration, `mp4Duration.ts`). Segments are byte ranges, not fragments, so one cannot be appended alone.

Build: read the `mfra` index once (the `tfra` entries are each fragment's start time and `moof` offset), on a seek past the buffer abort the in-order loop and `SourceBuffer.abort()`, append from the `moof` at the offset the `tfra` names, go on in order from there, fill the gap only if the reader seeks back into it. Open design points: `streamSeekFloor` becomes a set of ranges, `wholeFile` is built only by a stream holding every segment, and `ManagedMediaSource` eviction on iOS ([video-player](../frontend/modules/video-player.md#a-stream-learns-its-length-from-its-tail-2026-11-11)). Check: a test that a seek fetches only the target fragment's range, then a phone reading on a weak link.

### P2 - a video's sound ran ahead of its picture: fixed (holes restored, a constant 30 fps), owed the phones' own readings and a CI row

Fixed in #3058 ([video-preparation](../frontend/video-preparation.md#constant-frame-rate-and-the-audio-holes-the-decoder-closes)); shipped in `v1.6.6`. Owed: the `tools/video-av-sync` rows through the Mi 9T's and iPhone 12's own encoders and decoders (the restore rests on one decoded chunk per packet, checked by a `console.error` never observed there) and the pre-pass decode timed on a phone; no row is recorded in device-verification. Also a committed AAC source so a copied-audio row runs in CI: Chrome on Linux has no AAC encoder, so the rig must take a committed source instead of encoding one (`tools/video-av-sync/README.md`).

### P3 - the gated `video-switch` and `video-off-on` call rows read 19.6-25 fps against a threshold of 27

Found in the noise-suppression run ([calls](../frontend/modules/calls.md#noise-suppression-rnnoise---decided-2026-10-31-built-its-clean-speech-row-fails)). Three runs on `1.7.3-alpha.6` at about 60 % host CPU read 4 PASS and 2 FAIL at 25.7-26.3 fps (the same row passing and failing), and a busier host read 16.2 and 12.1 fps: the rows are LOAD-SENSITIVE, not a steady regression. The threshold stays. Left: write into the rig README that these two rows need a quiet host to gate (nothing there says so yet), then close.

### P3 - the video speaker does not follow the device volume (owner, 2026-11-09)

The owner's sound decision: follow the device volume where the platform exposes it (struck glyph at volume 0, like Instagram on the Mi 9T), WITHOUT writing the reader's stored choice. No WebView exposes the system volume, so each phone needs a native producer: Android `AudioManager.getStreamVolume(STREAM_MUSIC)` plus the volume-changed broadcast, iOS `AVAudioSession.outputVolume` by KVO, each posted to the page like the theme bridge (`themeStore.svelte.ts`). The consumer is `videoSound` (`stores/videoSound.svelte.ts`, which says "NOT YET"): an `effective muted` reading volume 0 as muted for the glyph. Nothing exists in `frontend/src-tauri` ([video-player](../frontend/modules/video-player.md#the-sound-state)).
