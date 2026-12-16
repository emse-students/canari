## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.0

**Decided by the owner on 2026-12-16:** a voice note, received or sent, gets a "Transcrire" action.
The transcription runs ON THE DEVICE and nowhere else
([decision](../decisions/2026-12-16/video-encode-quality.md)). This follows charter principle 1, your
messages are yours ([principes](../../principes.md)): no server ever hears the audio, and the
browser's Web Speech API is refused because it sends the audio to Google.

**Per platform.**

- Android and iOS: the system's OFFLINE speech recognition (the on-device recogniser, never the
  network one). A language pack the phone lacks is a refusal the user reads, not a silent fallback
  to a server.
- Web: a small Whisper model (about 40-75 MB) downloaded ONCE after the user's consent, cached, and
  run locally (WASM or WebGPU). The consent names the size; nothing leaves the device before or
  after it, the audio and the text included.

**First step, before any building: measure.** French transcription quality (word error rate) and
speed per platform, on freely licensed speech samples only (never a user's voice note), the same
measure-then-decide method as the media work ([video-preparation](../frontend/video-preparation.md)).
The result decides the model size and whether a platform ships in the first version.
