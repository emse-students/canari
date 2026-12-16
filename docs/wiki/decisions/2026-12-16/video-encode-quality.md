# Video encode quality at the same size, and where every medium is encoded (owner, 2026-12-16)

## Decided

1. **Media stay encoded ON THE DEVICE.** The server sees as little as possible: no server-side
   re-encode is chosen, for video, images or audio, and a private message's keys never reach a server
   (charter principle 1, your messages are yours, and 4, independence: [principes](../../../principes.md)).
2. **Same bytes, better picture.** Storage is binding: no bigger files, no 1080p. Principle 2 (the
   essential is never lost) and 7 (simple, light) both ask for the best quality per byte, not more bytes.
3. **Key frame every 5 s** (was 2 s in code, 1 s observed on a phone). Measured at equal size on a
   hard clip: +4.7 VMAF mean, +7.6 p5 (3 s gave +2.1 / +2.3). The trade-off: a seek decodes up to
   5 s from the previous key frame. Every other encoder
   option (bitrate mode, latency mode, content hint, profile, level, hardware preference) produced
   identical bytes on the tested encoder, so none is set. The table and limits:
   [video-preparation](../../frontend/video-preparation.md#encoder-tuning-measured-2026-12-16).
4. **Nothing depends on a 1 s interval**: streaming uses byte ranges, the tail reader fits a 5 s
   fragment (about 1.8 MB, inside its 3-segment reach), the live pipeline has its own rule.
5. **A dear AAC track with no encoder to shrink it is copied**: a primary route chosen on facts, not a
   fallback, so one `console.debug` line carries the route, the measured bitrate and the encoder fact.

## Split proposed for images and audio (not shipped half-measured)

Measure-then-decide for images and voice notes is a chantier of its own, so it is split from this PR
and recorded as [a backlog entry](../../backlog.d/images-and-voice-notes-encode-quality.md) with the
facts already gathered: canvas `toBlob` cannot encode AVIF anywhere, WebKit cannot encode WebP, so
"JPEG vs WebP vs AVIF where the platform can encode" is in practice WebP (JPEG on iOS); ssimulacra2
and ffmpeg are available to score; every reader (web, Android, iOS, older app versions) must be
checked before any format change.

## Voice-note transcription, on the device only (owner, 2026-12-16)

A "Transcrire" action on voice notes, received or sent. It runs ON THE DEVICE ONLY: Android and iOS
offline system speech recognition; on the web a small Whisper model (about 40-75 MB) downloaded once
after consent and run locally. Never a server, never the browser's Web Speech API (it sends audio to
Google): principle 1. First step: measure French quality and speed per platform on freely licensed
speech ([backlog](../../backlog.d/voice-note-transcription-on-device.md), `target: 1.12.0`).
