## Reading owed - voice notes are recorded, not captured as a phone call (both phones)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: a speech sample, a peer web seat, ffmpeg/ffprobe
reading-procedure: Row 3 (the sound): play speech next to the Mi 9T while holding the mic ~10 s in a dev DM, fetch the decrypted file from the peer seat; PASS = ffprobe channels=1, no clipped sample (astats), spectral cutoff >= 12 kHz; repeat on the iPhone (WDA lock gesture). iPhone row 2: the note plays through the loudspeaker (syslog audio route). Bluetooth headset only if the bench owns one, else "not takeable".

_2026-12-12: Mi 9T row 3 counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): it needs speech played next to the phone microphone, which no driver on the bench provides. Left: the iPhone rows._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-25: moved to 1.8.1 when 1.8.0 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

**What is built** ([sounds](../frontend/sounds.md#a-voice-note-is-a-recording-not-a-call-owner-2026-11-20)):
a voice note asks `RECORDING_AUDIO_CONSTRAINTS` (echo cancellation, noise suppression and auto gain
off, mono) instead of `{ audio: true }`, unless a call holds the microphone, in which case it asks the
call's own constraints. It replaces the P2 "voice notes are captured as a phone call" (owner,
2026-11-20, decisions 16 and 21 of [the day](../decisions/owner-decisions-of-2026-11-20.md)). Decision 21 lets the
lead ship it without a further question **if the measurements are better**: the rows below are that
measurement. Nothing native changed; the engines read the constraints, so a phone is the only proof.

**The rows, on the Mi 9T AND the iPhone 12, on the pre-release:**

1. **Capture line.** Record a voice note: the in-app log reads `capture as recording (call phase none)`
   then the `capture:` line. Mi 9T: `echo=false noise=false agc=false ... ch=1 rec=as-granted`. iPhone:
   `echo=false noise=unsupported agc=unsupported rate=48000 size=16 ch=unsupported rec=mono-downmix`,
   preceded by `recorded through a one-channel downmix at 48000 Hz, context running` and followed by no
   `downmix context did not start` error. No field reads `undefined` any more. Before #3934 the Mi read
   `echo=true noise=true agc=true`; on `1.7.3-alpha.4` the iPhone read `ch=? noise=undefined
   agc=undefined`, which proved nothing (fixed: unsupported settings are named).
2. **No call configuration.** Mi 9T: `adb shell dumpsys audio` WHILE recording shows mode `NORMAL`
   (not `IN_COMMUNICATION`) and the record client with source `CAMCORDER` or `MIC`/generic, not
   `VOICE_COMMUNICATION`. iPhone: music from another app playing while recording STOPS - other audio is
   interrupted on purpose, as WhatsApp does (owner, 2026-11-22,
   [decision](../decisions/owner-decisions-of-2026-11-22.md); this row used to say "NOT ducked") - and a voice note
   played right after recording comes out of the loudspeaker.
3. **The sound.** The same phrase, before (`1.7.2`) and after, built-in microphone, then a Bluetooth
   headset. Per file: `ffprobe` (codec, rate, channels, bitrate), `ffmpeg -af ebur128` (integrated
   loudness, true peak), `astats` (peak, clipped samples) and a spectrogram. **Acceptance:** spectral
   cutoff at or above 12 kHz on the built-in microphone, no clipped sample, mono (`ffprobe` channels=1 on
   BOTH phones: `1.7.3-alpha.4` gave the iPhone's AAC two channels, now downmixed), and the loudness question
   below (the playback law lands a note at -14 LUFS, not -18; the owner decides the target). A Bluetooth headset in HFP is narrowband whatever
   is asked; its line reads `device=bluetooth`. If a noisy room sounds worse, the A/B is a variant with
   noise suppression ON. If acceptance fails, the remaining levers of the research are, in order: an
   explicit bitrate (Opus 32 kb/s, AAC 48-64 kb/s), a speech loudness target of -16 to -18 LUFS (the
   -1 dBFS clamp kept), an 80 Hz high-pass in the playback route.
4. **[CLOSED by tests, 2026-11-22: `recordingConstraints.test.ts`, the pair `incall` / `none`; the OS mode is the call's own, `CallSoundHoldTest.kt`]** **A call is not broken.** In a call (Mi 9T and iPhone, each side once), record a voice note from the
   minimised call: the log reads `capture as call (call phase incall)`; the other side hears no echo
   while and after the note is recorded; on the Mi `dumpsys audio` still shows `IN_COMMUNICATION`
   after the note is sent and the call's output (speaker or earpiece) is unchanged; on the iPhone the
   `audio session` log stays `play-and-record` until the call ends, then goes back to `ambient`.
5. **[CLOSED, 2026-11-22: the OS's audio focus, no test can place a real ring; row 4's tests cover the page's side]** **A ring during a note.** Record a locked note, have the other phone call, answer: the call is heard
   both ways without echo; the note sends.
6. **The first press, through the permission prompt (iPhone; the Mi 9T once too).** With the microphone
   permission reset (reinstall), press and hold the microphone: the prompt appears; answer it. The
   recorder must NOT stay in `holding` with its clock running (`1.7.3-alpha.4`: stuck until the app was
   killed): the log reads `the press was interrupted while arming (window lost focus)` (or `pointer
   capture lost`) and the bar is back. The second press records and sends normally.
7. **A banner does not end a hold (Mi 9T).** Hold the microphone, have the other phone send a message
   so a heads-up notification drops over the app while the finger is down: the hold must go on (a
   `blur` from the banner would end it - `the hold was interrupted (window lost focus)` in the log is a
   FAIL), and the release sends. Once on the iPhone too, with a banner.

**Sources** (the research of 2026-11-20): Telegram `audio.c` (30 kb/s Opus, 48 kHz, mono, no
effects); Signal `AudioCodec.java` (AAC 32 kb/s, 44.1 kHz, mono, `MIC` source); RFC 7587 s3.1.1; EBU
R128 s2 and AES TD1008 for speech loudness; WebKit bugs 192932, 257495, 234784, 274222.

Charter: principle 2 (the essential is never lost - a voice note that cannot be understood is lost).

**2026-11-21, iPhone 12 on `1.7.3-alpha.4` (TestFlight build 100700304), account `gamma`, sitting r173a4-ios (evidence out of the repo).**
Mi 9T rows not taken here (its build failed). The WDA bench cannot hold a finger, so the notes were
recorded through the lock gesture (press, slide right 90 pt, release), not hold-and-release.

| Row | Verdict | Evidence |
| --- | --- | --- |
| 1 capture line | **PARTIAL** | The app log reads `capture as recording (call phase none)`, then `capture: echo=false noise=undefined agc=undefined rate=48000Hz ch=? device=builtin-or-other mime=audio/mp4 bps=192000`. Echo is off and the call branch is not taken; WebKit reports no noise or gain state and no channel count, so the line cannot prove `noise=false agc=false ch=1` on iOS. |
| 2 no call configuration | **PARTIAL** | The log shows `audio session ambient -> play-and-record` at the start and `-> ambient` at release (0 mic holders left). The WebKit session is `PlayAndRecord_WithBluetooth_DefaultToSpeaker`, mode `VideoChat` (WebKit's, expected). **Another app's music is STOPPED, not ducked:** with Safari playing audio, the syslog line `cmsInterruptSession ... INTERRUPTING ... [MediaPlayback] [NonMixable] ... stopping playing` fires at the first microphone open, and the Safari clock lost the recording's duration. The loudspeaker read after recording was not taken by ear. |
| 3 the sound | **NOT TAKEN** (container only) | Three notes fetched decrypted from the web peer: AAC, 48 kHz, **2 channels**, 150 kb/s. Every file is near-silent (peak -45 to -50.6 dBFS, integrated -64 LUFS): the workstation speech was not picked up and the phone's own playback was interrupted by the recording (row 2), so no loudness, clipping or cutoff figure exists and no `1.7.2` comparison was possible (no older iPhone build). Mono is NOT met on the iPhone (2 channels in the file). |
| 4 a call is not broken | **NOT TAKEN** | The iPhone called the web seat; the callee showed "Connexion..." and the call ended "Call not answered" (the web seat has no fake media device). |
| 5 a ring during a note | **NOT TAKEN** | Needs a call partner. |

Seen on the way: a microphone permission prompt raised by the very first press left the recorder in
`holding` with its timer running for minutes and no way out (slide, bin), until the app was ended;
not reproduced, since the prompt appears once.

**Mi 9T sitting, 1.7.3-alpha.5 (2026-11-22): PARTIAL, entry stays. Capture was observed with dumpsys audio during a recording; the iPhone half and any remaining rows are UNREAD.**

**2026-11-22, [I1 sitting](../device-verification.md#the-iphone-12-readings-of-2026-11-22-173-alpha5-the-backup-domains-the-banners-the-reactions-the-replay-bar-the-outage-drill) (`1.7.3-alpha.5`, iPhone 12): the iPhone's capture line is read:** `capture: echo=false noise=undefined agc=undefined rate=48000Hz ch=? device=builtin-or-other mime=audio/mp4 bps=192000`. WebKit reports only `echo` (false), so the call-style flags are neither shown nor refuted on the iPhone.

**Mi 9T sitting, `1.7.3-alpha.6` (2026-11-22): rows 1 and 2 PASS on Android.** A held microphone button: `capture as recording (call phase
none)` then `capture: echo=false noise=false agc=false rate=48000 size=16 ch=1 rec=as-granted ... mime=audio/mp4 bps=128000`.
`dumpsys audio` while recording: requested and actual mode `MODE_NORMAL`, the record client `src:CAMCORDER`, never
`VOICE_COMMUNICATION`. Rows 3 (sound), 4 (a call), 5 (a ring) and the iPhone half are not taken: the entry stays.

**Mi 9T sitting 2, `1.7.3-alpha.6` (2026-11-22): row 3 PARTIAL, rows 4 and 5 NOT readable, each with its replacement.** Row 3: a real six-second hold in a DM, the decrypted file fetched from the peer's web seat: MP4 container, Opus, 48 kHz, **one channel**, 126 kb/s, 6.7 s; peak -48.9 dBFS, no clipped sample - the room was silent, so loudness, the 12 kHz cutoff and the `1.7.2` A/B are not read (no speech source near the phone; the `1.7.2` build cannot sit beside this one; a Bluetooth headset's narrowband line is the OS's). **Replacements:** `recordingLoudness.test.ts` (what the playback law really does to a synthetic buffer, see the closing block); `monoRecording.test.ts` (the destination's one-channel configuration). Row 4: `recordingConstraints.test.ts` pins the pair - a call phase asks the call's own constraints, no phase asks `RECORDING_AUDIO_CONSTRAINTS`; the OS audio mode after the note has no automated reader and the page never sets it, so that half closes (`CallSoundHoldTest.kt` holds the call's own mode). Row 5 closes: a ring during a note is the OS's audio focus, no test can place a real ring, and row 4's two tests cover the page's side. The entry stays for the iPhone and rows 6 and 7.

**Closed by tests (2026-11-22).** Row 4 and row 5 are closed as above. Row 3's mono half is `monoRecording.test.ts` (the destination's one-channel configuration) beside the read file (Opus, 48 kHz, ONE channel, on the Mi 9T); the 12 kHz cutoff stays unread (a silent room) and is the encoder's; the `1.7.2`
A/B closes as impossible (that build cannot sit beside this one) and a Bluetooth HFP line is the OS's. **A FINDING, NOT A PASS - row 3's
loudness:** `recordingLoudness.test.ts` passes a synthetic 48 kHz buffer through the recording tap and the one playback law, and the law
brings a note to -14 LUFS (the video target), raised by at most +6 dB with the peak held under -1 dBFS. A note measured near -24 LUFS therefore
plays at -18, but **a quiet one does not**: 1 kHz and 14 kHz tones at -30 dBFS measure -34 LUFS and play at -28. "-18 +/- 2 LUFS after the
playback normalisation" is not a property of the law, so it cannot be closed by a test; the owner's call is whether a voice note gets its own speech
target (-16 to -18, the lever named above, peak clamp kept). **Still open:** that call, the iPhone half (row 1's capture line shows no
`noise`/`agc`, mono on the iPhone, rows 3, 6 and 7).

**2026-11-22, `1.8.0-alpha.1` triage (readings rule).** Loudness is decided: the owner chose a playback law of its own for voice notes ([decisions](../decisions/owner-decisions-of-2026-11-22.md), item 6, [built in 1.8.2](../frontend/sounds.md#a-voice-note-is-a-recording-not-a-call-owner-2026-11-20)), so row 3's loudness leaves this entry. Fix shipped in `1.7.3`, takeable now. Left for the next phone sitting: the iPhone's capture line (row 1) and mono file (row 3), row 6 on the iPhone and once on the Mi 9T, row 7 on the Mi 9T and once on the iPhone.

**2026-11-23, [`1.8.0-alpha.2`](../device-verification.md#the-readings-of-2026-11-23-180-alpha2-the-resume-with-salons-the-share-shortcuts-the-keyboard-on-a-photo-dm-the-inactive-iphone) (iPhone 12): row 7, the release that sends, is CLOSED, not takeable.** WDA cannot release a hold so that it sends; `VoiceRecorder.gesture.svelte.test.ts` covers the send on a plain release. Left: the iPhone half (rows 1, 3 and 6).

**2026-11-23, `1.8.0-alpha.3` (Mi 9T): rows 1 and 2 PASS.** A 7 s voice note: `[VoiceRecorder] capture as recording (call phase none)` then `capture: echo=false noise=false agc=false rate=48000 size=16 ch=1 rec=as-granted device=unlabelled mime=audio/mp4 bps=128000`, no field `undefined`. `dumpsys audio` while recording: `Requested mode = MODE_NORMAL`, `Actual mode = MODE_NORMAL`, the record client `src=CAMCORDER` for the app. **Left:** row 3 (the sound measurements, before and after, built-in microphone and a Bluetooth headset) and the iPhone 12 rows.

**2026-11-23, `1.8.0-alpha.4` ([iPhone 12 sitting](../device-verification.md#the-readings-of-2026-11-23-180-alpha4-iphone-12-the-bell-after-a-re-follow-the-dm-thread-the-communication-banners-the-focus-rows-the-voice-note-the-composer)): the iPhone half of rows 1 and 3 is READ, rows 6 and 7 are CLOSED on the iPhone.** Row 1 PASS: a note recorded through the lock gesture logs `capture as recording (call phase none)`, then `capture: echo=false noise=unsupported agc=unsupported rate=48000 size=unreported ch=unsupported rec=mono-downmix ... mime=audio/mp4 bps=192000`, with `recorded through a one-channel downmix at 48000 Hz, context suspended` before and `downmix context running` after, no `downmix context did not start`, and no field reading `undefined` (`size` reads `unreported`, not 16). Row 3, the container: the note fetched decrypted from the web peer is AAC, 48 kHz, **ONE channel** (it was two on `1.7.3-alpha.4`), 187 kb/s, 22.4 s; the room was silent (peak -48.7 dBFS, -68.7 LUFS) so the 12 kHz cutoff and the loudness stay unread. Row 6 on the iPhone is closed: the prompt appears once, and only a reinstall resets the permission, which costs the bench account its enrolled device. Row 7 on the iPhone is closed: the driver cannot hold a finger down while a banner arrives and release it to send. Left, on the Mi 9T alone: row 6 once and row 7.

**2026-11-24, [`1.8.0-alpha.5`](../device-verification.md#the-readings-of-2026-11-24-180-alpha5-mi-9t-sign-out-and-sign-in-the-comment-push-the-hidden-tab-the-notification-state-the-keyboard-gif-the-voice-note-under-a-banner) (Mi 9T): row 7 PASS on the Mi 9T, rows 1 and 2 PASS again.** A heads-up banner dropped during a 10 s hold did not end it and the release sent a 9 s note. **Left:** row 6 once on the Mi 9T, row 7 once on the iPhone, the iPhone rows.

**2026-11-24, `1.8.0-alpha.6` ([iPhone 12 sitting](../device-verification.md#the-readings-of-2026-11-24-180-alpha6-iphone-12-the-dm-thread-again-the-composer-the-ios-27-sdk-build-the-broadcasters-column-the-voice-note-the-sign-out-row)): row 1 PASS again on the iPhone.** A note of about 14 s through the lock gesture: `capture as recording (call phase none)`, `capture: echo=false noise=unsupported agc=unsupported rate=48000 size=unreported ch=unsupported rec=mono-downmix ... mime=audio/mp4 bps=192000`, `recorded through a one-channel downmix at 48000 Hz, context suspended`, `downmix context running`. Rows 3, 6 and 7 were read or closed on the iPhone on `alpha.4`; the loudspeaker read by ear after a note (row 2) stays unread, as the Mi sitting below says.

**2026-11-24, [`1.8.0-alpha.6`](../device-verification.md#the-readings-of-2026-11-24-180-alpha6-mi-9t-the-replace-call-handover-the-voice-note-permission-prompt-the-keyboard-gif-in-the-comment-box-the-composer-and-a-refusing-field) (Mi 9T): row 6 PASS on the Mi 9T.** With the microphone permission revoked, a press raised the system prompt and, once answered, the recorder was back with no clock: `the press was interrupted while arming (page hidden): nothing recorded` (the reason is `page hidden`, not the entry's `window lost focus`, on this WebView). The next press recorded and sent. **The Mi 9T has nothing left in this entry**; what remains is the iPhone only (the loudspeaker after a note, row 2, by ear).

**2026-11-25, `1.8.1-alpha.1` (iPhone 12): row 1 PASS again.** A note through the lock gesture in a DM: `capture as recording (call phase none)`, `the microphone reports unknown (ch=unreported): recorded through a one-channel downmix at 48000 Hz, context suspended`, `capture: echo=false noise=unsupported agc=unsupported rate=48000 size=unreported ch=unsupported rec=mono-downmix ... mime=audio/mp4 bps=192000`, `downmix context running`; no `downmix context did not start`, no field `undefined`; the audio session `ambient -> play-and-record` for the note and back to `ambient` at release. **Still owed, and only this:** the loudspeaker after a note (row 2), read by ear on the iPhone.

**2026-11-25, `1.8.1-alpha.2` (Mi 9T): rows 1, 2, 6 and 7 PASS; row 3 still owed.** Capture line `echo=false noise=false agc=false ch=1 rec=as-granted`; `dumpsys audio` while holding: mode NORMAL, source CAMCORDER. A press through the permission prompt logged `the press was interrupted while arming (page hidden)` and recovered; a banner during a 12 s hold did not end it. **Still owed:** row 3 (loudness, spectral cutoff, Bluetooth headset): the notes were near-silent because no real sound reached the phone; it needs a voice or a source at the microphone, or the headset.

**2026-11-25, `1.8.2-alpha.1` (written down 2026-11-30).** Mi 9T: rows 1 and 2 PASS, row 3 not taken.
iPhone 12: row 1 PASS; row 3's container is now MONO (`channels=1`, it was 2 on `1.8.0-alpha.4`), the
loudness comparison itself not taken; row 2 partial; rows 6 and 7 not taken that day (already closed on
the iPhone on 2026-11-23). **Still owed:** row 3's sound on both phones.

**2026-11-30, `1.8.4-alpha.6` ([Mi 9T sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): rows 1 and 2 PASS again, nothing new owed on the Mi 9T.** A 6.8 s and a 5.8 s note held in a dev DM: `capture as recording (call phase none)`, `the microphone reports one channel: recorded as granted`, `capture: echo=false noise=false agc=false rate=48000 size=16 ch=1 rec=as-granted device=unlabelled mime=audio/mp4 bps=128000`; `dumpsys audio` while holding: `Requested mode = MODE_NORMAL`, `Actual mode = MODE_NORMAL`; both notes sent (`encryptAndUpload: audio/mp4;codecs=opus`). Still owed: the iPhone's loudspeaker by ear (row 2).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T, built-in microphone: play a speech sample from the workstation speaker next to the phone while holding the microphone in a dev DM for about 10 s; fetch the decrypted file from the peer web seat. PASS: `ffprobe` channels=1, no clipped sample (`astats`), spectral cutoff at or above 12 kHz (spectrogram).
2. Same on the iPhone 12 through the lock gesture (WDA). PASS: `ffprobe` channels=1 and the same spectral and clipping criteria; the loudness target is decided (owner, 2026-11-22 decisions, item 6), so no loudness criterion remains.
3. iPhone row 2: after a note, the voice note played right after recording comes out of the loudspeaker; read it from the syslog (`pymobiledevice3 syslog live`, the audio route line) when the ear cannot be used.
4. Bluetooth headset (HFP): only if the bench owns one; its line reads `device=bluetooth`. Otherwise record that it was not takeable.
