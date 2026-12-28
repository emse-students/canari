# photo-quality-measure - what does a post photo weigh at each size and quality?

Runs the app's REAL photo preparation (`compressImage`, `frontend/src/lib/media.ts`, bundled and run in
a headless Chrome) on one deterministic synthetic 4032x3024 JPEG, at four settings, prints the bytes
of each and saves each prepared image for a side-by-side look:

```sh
bun tools/photo-quality-measure/measure.mjs F:/scratch/photo-quality
```

| Row | Box and quality |
| --- | --- |
| `a-2048-q0.92` | 2048 px, 0.92 (the wiki's 2026-11-06 baseline) |
| `b-2048-q0.85` | 2048 px, 0.85 |
| `c-1600-q0.92` | 1600 px, 0.92 |
| `shipped` | `IMAGE_COMPRESS_PRESETS.post`, read from the source (1600 px, 0.85 since #3064) |

It changes nothing the app ships. The input is a seeded pattern, never a person's photo; `NOISE` (env,
default 9) sets its grain so that row `a` weighs about what the wiki measured. A byte count of a
synthetic picture ranks the settings, it does not predict a real photo's size: judge quality on the
saved images, and size on a real set. Needs a Chrome (`tools/headless-chrome/chrome.mjs`).
Results and the decision: [posts](../../docs/wiki/frontend/modules/posts.md#what-a-post-sends-measured-2026-11-06-local-estate-desktop-chrome).
