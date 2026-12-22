# voice-encode-quality - what does a voice note cost at a speech bitrate?

Plays a speech clip into the same `MediaRecorder` call the voice recorder makes, in a headless
Chrome, once per codec (AAC in MP4, Opus in WebM) and bitrate, then scores each recording against
the source (STOI, extended STOI, log-spectral distance, after aligning by cross-correlation).
Results and the decision:
[image-and-voice-encode-quality](../../docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md).

```sh
bun tools/voice-encode-quality/bench.mjs --audio F:/scratch/aud --work F:/scratch/work
python -I tools/voice-encode-quality/score.py F:/scratch/aud/speech.wav F:/scratch/work
```

Prerequisites: ffmpeg on the PATH, a Chrome, and `pip install --user numpy scipy soundfile pystoi`
(`-I` also ignores the user site: use a venv or system packages with it.)

`--audio` holds `speech.wav` (mono, 48 kHz, freely licensed speech, never a user's recording).
Desktop Chrome's AAC encoder answers 96 or 128 kb/s whatever is asked, so AAC at speech rates is
scored with ffmpeg's encoder as a proxy: a phone's encoder owes its own reading.
