# video-encode-quality - what does an encoder option buy at EQUAL SIZE?

Encodes reference clips (two Blender open movies, CC-BY 3.0, downloaded once; a fractal and a dim
grainy gradient made by ffmpeg; never a user's media) through the app's own `videoConversionOptions`
in a headless Chrome, and scores each output against its source with ffmpeg libvmaf at three
bitrates, then interpolates every variant to the size the baseline reaches at 2.0 Mb/s. Results and
limits: [video-preparation](../../docs/wiki/frontend/video-preparation.md#encoder-tuning-measured-2026-12-16).

```sh
bun test tools/video-encode-quality                  # the arithmetic, no browser
# the exact run behind the published table (every clip, every variant, reference 2.0 Mb/s = REFERENCE_BITRATE)
bun tools/video-encode-quality/bench.mjs --work F:/scratch/venc --rates 1400000,2000000,2800000 --json result.json
bun tools/video-encode-quality/bench.mjs --only dark --variants kf2,kf3 --json out.json
```

Needs ffmpeg with libvmaf, ffprobe and a Chrome. The encoder is the one that Chrome picks: an
option's effect is measured, a phone's encoder owes its own reading.
