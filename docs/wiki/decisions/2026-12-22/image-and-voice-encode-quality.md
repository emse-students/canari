# Images and voice notes: measured at equal size (owner, 2026-12-16; measured 2026-12-22)

Closes the backlog entry split from [video-encode-quality](../2026-12-16/video-encode-quality.md). Media
stay encoded ON THE DEVICE (charter principle 1, [principes](../../../principes.md)); storage is binding,
so the question is the best quality per byte, never more bytes (principles 2 and 7: the essential is
never lost, simple and light). Tools: [image-encode-quality](../../../../tools/image-encode-quality/README.md),
[voice-encode-quality](../../../../tools/voice-encode-quality/README.md). Mechanism pages:
[video-preparation](../../frontend/video-preparation.md#images-and-voice-notes-measured-2026-12-22).

## Decided

1. **Images: nothing changes.** WebP first, JPEG where the engine cannot encode WebP (WebKit), 1600 px
   at quality 0.85 for chat, posts and forms, 1280 px at 0.9 for comments, 2560 px at 0.92 for HD. The
   measure says the current choice is the best of those reachable (below), so there is no parameter
   to change and the entry closes on that.
2. **Voice notes: the recorder asks 48 kb/s.** It asked nothing, so the engine chose 128 kb/s mono
   (AAC on the Mi 9T, read in its own capture line: `mime=audio/mp4 bps=128000`; Opus in desktop Chrome):
   four times what speech needs. One minute of note was about 960 KB, and is now about 360 KB. The
   codec and container are NOT changed (point 3).
3. **No new format, for a reason a reader owns.** AAC in MP4 stays the first choice and Opus in WebM
   the fallback, exactly as `VoiceRecorder.svelte` picks them: WebKit cannot decode Opus in WebM
   ([voice-transcription](../../frontend/voice-transcription.md)), and every note is decoded on each
   platform for its waveform, its loudness and the transcription. Opus is better per byte (below) but
   an Opus-first recorder would make iPhone notes unreadable to the web and to Safari.

## Images: the measure

15 freely licensed photographs, none a user's: 8 of the Kodak set (768 px, released by Kodak for
research) and 7 NASA public-domain photographs and film scans, 3000 to 8000 px. Each goes through the
app's canvas path (fit in a box, `drawImage`, `toDataURL`) in a headless Chrome 159, is
decoded back, and is scored against the lossless fit with ssimulacra2 (the libjxl build; 70 is "high", 90
"very high") and ffmpeg SSIM. Chrome's encoders are libwebp and libjpeg-turbo.

| quality | WebP KB | WebP ss2 | JPEG KB | JPEG ss2 |
| --- | --- | --- | --- | --- |
| 0.70 | 82 | 65.1 | 120 | 70.8 |
| 0.80 | 113 | 72.5 | 157 | 76.7 |
| 0.85 (shipped) | 148 | 77.7 | 191 | 79.8 |
| 0.90 | 210 | 82.6 | 250 | 83.5 |
| 0.95 | 338 | 87.4 | 380 | 87.8 |

(1600 px box, mean of the 15; the Kodak ones are under it and stay native.) At EQUAL size WebP beats
JPEG by 1.3 ssimulacra2 points and 0.014 SSIM at the JPEG 0.85 size, and for the same score it is
12 % smaller (0.88 at 0.85, 0.85 at 0.70-0.75): the WebP-first order stays, and iOS pays about a
quarter more bytes for the same picture because WebKit cannot encode WebP. AVIF is not reachable: no
canvas encoder in any engine we ship answers it, so "JPEG vs WebP vs AVIF where the platform can
encode" is WebP, or JPEG on iOS.

**Box size, at equal size.** A box is only comparable against one fixed reference, and the answer
depends on which: scored after upscaling against the lossless 1600 px fit, the 1600 box at 0.85
reaches 76.0 (WebP) where a 2048 box at the same bytes reaches 68.3 and a 1280 box 67.9; against a
1200 px reference (about a phone's width at 3x) the 1280 box is ahead by 2 points on 4 of 7 photos
(72.7 against 70.7), within the noise of seven images. No box beats 1600 at 0.85 in both views, so
the box stays: it is the owner's 2026-11-29 choice ([decisions](../owner-decisions-of-2026-11-29.md))
and nothing measured argues against it.

**Metadata** is dropped by the canvas itself, every byte of it, and that is a privacy rule
(2026-11-29), not a size lever: unchanged.

**Readers audited** (no change widens the set, so none is at risk): the picture is always WebP or
JPEG (or PNG for a screenshot), which the web `<img>`, the Android and iOS WebViews, the Android
notification and gallery code (`CanariFirebaseMessagingService.kt`, `DownloadFile.kt`,
`KeyboardMediaBridge.kt`) and the iOS notification extension (`NotificationService.swift`) already
read; older app versions read both through the same `<img>`.

**Limits.** The engine is desktop Chrome's; WebKit's JPEG encoder (ImageIO) maps quality to bytes
differently and was not measured, so the iOS JPEG row is Chrome's JPEG: a lower JPEG quality on iOS to
match WebP's score (about 0.82, 10 % smaller by this table) is NOT applied for want of a reading on the
iPhone itself. Seven large photographs, film scans among them, are a direction, not a constant.

## Voice notes: the measure

Speech: 30 s of a LibriVox French reading (public domain, three 10 s passages), mono 48 kHz, played
into the SAME `MediaRecorder` call the recorder makes, in real time, once per codec and bitrate;
scored by STOI (intelligibility, 1 is identical), extended STOI and a log-spectral distance, after
cross-correlating the recording with the source.

| codec, rate asked | granted | STOI | ESTOI | LSD dB |
| --- | --- | --- | --- | --- |
| Opus, engine default | 128 kb/s | 0.9995 | 0.9991 | 2.5 |
| Opus 64 | 65 | 0.9971 | 0.9944 | 4.5 |
| Opus 48 | 46 | 0.9933 | 0.9868 | 6.3 |
| Opus 32 | 31 | 0.9867 | 0.9735 | 7.2 |
| Opus 24 | 23 | 0.9793 | 0.9599 | 7.8 |
| Opus 16 | 16 | 0.9596 | 0.9261 | 8.6 |
| AAC (Chrome's), default / 128 | 131 | 0.9999 | 0.9998 | 1.2 |
| AAC (Chrome's), 16 to 96 asked (answers 96) | 99 | 0.9998 | 0.9996 | 1.7 |

Desktop Chrome's AAC encoder answers 96 or 128 kb/s whatever is asked (every request from 16 to 96 kb/s gives 96), so AAC at speech
rates is scored with ffmpeg's encoder as a PROXY (a phone's MediaCodec and Apple's encoder are
better than it; theirs owes a reading):

| ffmpeg encoder, mono | 24 kb/s | 32 | 48 | 64 |
| --- | --- | --- | --- | --- |
| AAC-LC STOI | 0.9695 | 0.9711 | 0.9903 | 0.9942 |
| Opus (voip) STOI | 0.9872 | 0.9905 | 0.9954 | 0.9975 |

Reading. Opus is worth about one AAC step per byte (Opus 24 matches AAC 48 on STOI), and neither
loses intelligibility until under 32 kb/s; AAC-LC drops sharply at 32. **48 kb/s is the one number
that serves both codecs**: Opus 0.993 and AAC 0.990 against 0.9999 at 128, at 37 % of the bytes. The
on-device transcription was already measured through Opus 24 kb/s
([voice-transcription](../../frontend/voice-transcription.md)), so a note at 48 loses nothing there.

**Readers audited** (the format does not change, only its rate): `VoiceMessagePlayer` plays the note in
an `<audio>` element and decodes it with `decodeAudioData` for the waveform and the loudness;
`transcription/audioSamples.ts` decodes the same way; the recorder's own file name and the voice-note
flag decide the rest. A lower bitrate is the same container and the same codec to every one of them.
The engines that ignore `audioBitsPerSecond` (desktop Chrome's AAC, as measured) keep their rate and the
capture line says which was GRANTED (`bps=`), so a phone that ignores it is visible, not guessed.

**The AAC figures are a proxy (ffmpeg's encoder), not a phone's.** A phone encoder that ignores 48 kb/s, or sounds worse at it, reopens this choice: the bench-phone reading decides.

**Read on the Mi 9T (2026-12-22, `1.12.2-alpha.4`, dev):** a 5.7 s note recorded by hand arrived in a web seat as `audio/mp4;codecs=opus` of 30385 bytes, 43 kb/s (the old 128 kb/s default would weigh about 91 KB), and plays on the phone with its waveform. The `bps=` capture line was not read (the release build's logcat carries no page console). **Still owed:** the iPhone 12, with the iOS readings (record, read `bps=`, play).
