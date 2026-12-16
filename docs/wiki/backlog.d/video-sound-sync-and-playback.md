## P2 - Video: sound, A/V sync, the gated switch, seek and CanaReel loading

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - a CanaReel that never loads (owner, Android, 1.6.8, 2026-11-09): the outcome line is built, the cause is owed one reading


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Reported:** on an Android phone running `1.6.8`, CanaReels videos "did not load" - mostly a reel
that stays on its poster or spinner, not an error. His exported in-app log (a week, `L/I/W/E`) held
NO line about any reel: every reel diagnostic was `Log.d`, and the in-app log records no debug. What
it did hold, the same evening: `[CONNECTIVITY] slow link` episodes (latency floor ~1 s with 14
requests in flight) and `GET /api/posts/notifications had no response after 20000 ms` - **a request
that never received a response head does happen on this phone's link.**

**Built (this entry's PR):** one `[reel-view]` info line per reel view, written when the reel leaves
the screen - the first frame and its time, or `NO first frame` and the last stage the load reached,
with the source kind, the segments or bytes, the preload state, the media gate's counts and the
element's `readyState` / `networkState` ([reels](../frontend/modules/reels.md#one-line-per-reel-view-the-outcome-the-in-app-log-carries-owner-2026-11-09)).

**Candidate causes, read from the code, none measured** - each names the line that would show it:

1. **A media request that never answers holds its slot for ever.** Every media byte goes through
   `mediaRequestGate` (three at once, FIFO, `utils/requestGate.ts`). The API layer gives up on a
   request silent for 10 s with no response head (`StalledRequestError`); a media GET has no such
   watch - neither the whole read (`fetchMediaObject`, whose `fetch` is aborted only when nobody holds it) nor a stream's
   ranges (`httpRangeSource`). A started load stays joinable while anyone holds it (`mediaBlobCache.ts`,
   `SharedLoad`; since 2026-11-11 one nobody holds is aborted), so a reel re-opened while it is
   still held JOINS the dead request. Three dead requests (feed cards,
   avatars, chat media) stop every media byte in the app. Shows as `stopped at: downloading the
   whole file` or `waiting for the file header` with `media gate 3 running`, across several reels.
2. **The reel on screen queues behind the feed under the viewer.** The gate has no priority: feed
   media and avatars already started keep their slots while the reel waits. Shows as `media gate 3
   running N queued` on a reel that then loads late.
3. **A reel read whole on a weak link.** A reel whose ref names no codecs (`whole (no-codecs)`) is
   downloaded whole, ~28 MB, before its first frame - about 55 s at 400 kbit/s (reels page, 2026-11-04
   reading). Not a hang, but the reader leaves first. Shows as `whole (no-codecs) 28.0 MB not in`.
4. **A preload racing a streamed reel.** A preload still on the wire at the swipe keeps its whole
   read (and a gate slot) while the stream opens its own ranges of the same file. Shows as
   `stream ..., preload in-flight` with a slow first frame.
5. **The engine takes the bytes and decodes nothing**, with no `MediaError`. Shows as `file handed
   to the element, no metadata decoded` or `metadata decoded, no frame`, with the element's states.

**Why nothing was fixed yet:** causes 1, 2 and 4 live in `mediaBlobCache.ts` and
`segmentedMediaReader.ts`, which another batch (the shared video player, #3197-#3202) was editing,
and the choice between them is the reading's to make, not a guess's. Cause 1's fix would be the API
layer's own rule carried to media: a request with no response head is a typed `MediaUnreachableError`
(the failure is drawn with its Retry), and a load that failed that way is not joinable.

**The reading that settles it:** a pre-release on the Mi 9T, the link shaped by the TCP shaper
([offline-and-weak-network](../frontend/offline-and-weak-network.md), `bun shaper.mjs` + `adb
reverse`, profiles 400/400 kbit and 800/50 kbit): open CanaReels from the feed while its media
loads, swipe ten reels at the reader's pace, then cut the link mid-download (`adb shell svc wifi
disable; svc data disable`) and restore it. Export the in-app log and count the `[reel-view]` lines
by `stopped at` stage and gate counts. And the owner's next export from his own phone, now that the
line exists.

### P2 - a seek ahead in a streamed video fetches every segment before its target


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**What happens.** A stream appends its segments in order (`segmentedMediaStream.ts`, the fetch loop
in `openConsumer`). A seek past what is fetched is a demand (`wanted`), and the loop runs on until
the target is buffered. So a seek to 90 % of a 60 MB video downloads 54 MB first. On a weak link that
is minutes before the picture moves, and the bytes in between are paid for whether or not the reader
ever watches them. Measured in a test only (`a seek ahead of the buffer drives the in-order fetch up
to the segment holding the target`); no phone reading.

**Why it is not a one-line fix.** Segments are byte ranges of 1 MiB, not fragments: one cannot be
appended alone, because its first bytes may be the middle of an `mdat`. A direct seek needs to know
which byte the fragment holding time T starts at.

**What now exists for it.** Since #3377 the stream parses the file's `mfra`
(`mp4Duration.readMp4TailDuration`). Every `tfra` entry is exactly that index: a fragment's start
time and its `moof`'s byte offset. A direct seek would:
- read the index once (the same tail read);
- on a seek past the buffer, abort the in-order loop and `SourceBuffer.abort()` the parser;
- append from the `moof` at the offset its `tfra` names (a slice of the segment holding it), then go
  on in order from there;
- fill the gap only if the reader seeks back into it.

The questions it must answer: the trim floor (`streamSeekFloor`) becomes a set of ranges, not one cut;
the whole-file copy (`wholeFile`) is built only by a stream that holds every segment; and the
`ManagedMediaSource` eviction on iOS.

Where it is described: [video-player](../frontend/modules/video-player.md#a-stream-learns-its-length-from-its-tail-2026-11-11).

### P2 - a video's sound ran ahead of its picture: fixed (holes restored, a constant 30 fps), owed the phones' own readings and a CI row


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

The owner's report of 2026-11-06 is explained and fixed: Chrome's audio decoder closed the holes of
the source's audio track, so an encoded output's sound ran early by the sum of the holes, 0.845 s by
the end of the production post ([video-preparation](../frontend/video-preparation.md#constant-frame-rate-and-the-audio-holes-the-decoder-closes)).
**The Mi 9T and iPhone 12 readings GATE the stable that ships it**: the `tools/video-av-sync` rows
through the phones' own encoders and decoders - the restore rests on one decoded chunk per packet,
checked there by a `console.error` but never observed - and the pre-pass decode timed on a phone.
**Re-read 2026-11-12 (batch 23): #3058 first ships in the stable `v1.6.6`** (`git tag --contains`),
and device-verification records no `video-av-sync` row read on either phone, so that stable went
out without the readings this entry said gate it. They stay owed, now against production.
Also owed: a committed AAC source so a copied-audio row runs in CI - not a fixture alone: the rig
makes its sources in Chrome, and Chrome on Linux has no AAC encoder, so the CI job also needs the
rig to take a committed source instead of encoding one (`tools/video-av-sync/README.md`).

### P3 - the gated `video-switch` and `video-off-on` call rows read 19.6-25 fps against a threshold of 27


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

Found in the noise-suppression run of call-noise-suppression ([calls](../frontend/modules/calls.md#noise-suppression-rnnoise---decided-2026-10-31-built-its-clean-speech-row-fails)): on Chrome 156, in two runs, the gated rows `video-switch` and `video-off-on` read 19.6-25 fps. The rig had not run since #2176 (it was broken until the change that ran it), so WHEN they started failing is unknown. First step: run both rows on the rig, then the same rows on the commit of #2176 to separate a regression of the app from a rig or Chrome-version shift; the threshold moves only with the measurement written here.

**2026-11-22, `1.7.3-alpha.5` tree, Chrome 158:** three runs of both rows on the same host read `video-switch` 27.7 then 16.2 fps and `video-off-on` 16.2 then 12.1 fps with 3-7 freezes. The spread inside one build (and a first run that passed `video-switch`) points at the host's load rather than the app. The second step could not be taken: the commit of #2176 did not answer `rig.setup` within 60 s under today's Chrome. Next: a quiet host, three runs each, and the bisect on a Chrome that runs that commit.

**2026-11-22, web/rig sitting on `1.7.3-alpha.6`, 3 runs of both rows on a host at about 60 % CPU (two phone sittings running):** `video-switch` 29.6 / 26.3 (1 freeze, FAIL) / 27.7 fps; `video-off-on` 28.5 / 29.8 / 25.7 (2 freezes, FAIL) fps. Four PASS and two FAIL at 25.7-26.3 fps, the same row passing and failing from run to run: LOAD-SENSITIVE, not a steady regression (the alpha.5 run on a busier host read 16.2 and 12.1 fps). The comparison on the #2176 commit was not taken. The threshold stays; the rows need a quiet host to gate, which is what to write into the rig README.

### P3 - the video speaker does not follow the device volume (owner, 2026-11-09)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The owner's sound decision for the shared video player includes *"follow the device volume where the
platform exposes it (muted glyph at volume 0)"* - Instagram does, measured on the Mi 9T: at volume 0
the speaker shows struck, and raising the volume restores it. **No WebView exposes the system volume**
(`HTMLMediaElement.volume` is the element's own gain), so it needs a native producer on each phone:
Android `AudioManager.getStreamVolume(STREAM_MUSIC)` plus the volume-changed broadcast, iOS
`AVAudioSession.outputVolume` observed by KVO, each posted to the page like the theme bridge
(`themeStore.svelte.ts`). The consumer is `videoSound` (`stores/videoSound.svelte.ts`): an
`effective muted` that reads "volume 0" as muted for the glyph, WITHOUT writing the reader's stored
choice. Nothing of it exists yet; not built in the player PRs because it is native work on both shells
([video-player](../frontend/modules/video-player.md#the-sound-state)).
