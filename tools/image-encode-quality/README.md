# image-encode-quality - what does the canvas encoder buy at EQUAL SIZE?

Runs the app's canvas path (`compressImage`, `frontend/src/lib/media.ts`: fit in a box, `drawImage`,
`toDataURL`) in a headless Chrome for WebP and JPEG across qualities and max dimensions, decodes
every result back, and scores it against the lossless fit with `ssimulacra2` (libjxl) and ffmpeg
SSIM. `--cross N` also scores each decode, upscaled, against the N px lossless fit (what a screen
shows at that size). Results and the decision:
[image-and-voice-encode-quality](../../docs/wiki/decisions/2026-12-22/image-and-voice-encode-quality.md).

```sh
bun tools/image-encode-quality/bench.mjs --images F:/scratch/img --work F:/scratch/work \
  --dims 1280,1600,2048 --q 0.7,0.8,0.85,0.9 --cross 1600 --json result.json
```

`--images` holds freely licensed samples (Kodak set, NASA public-domain photographs), never a user's
media, never committed. Needs ffmpeg, `ssimulacra2` and a Chrome; the encoders measured are that
Chrome's (libwebp, libjpeg-turbo through Skia). WebKit has no WebP encoder: iOS is JPEG, measured
here as the JPEG rows.
