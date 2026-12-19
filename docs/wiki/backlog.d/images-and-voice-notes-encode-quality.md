## Images and voice notes: measure the encode quality at equal size (owner, 2026-12-16)

target: 1.12.1

Split from the video work ([decision](../decisions/2026-12-16/video-encode-quality.md)): media stay
encoded on the device, no server re-encode. Same method as
[video-preparation](../frontend/video-preparation.md#encoder-tuning-measured-2026-12-16): freely
licensed samples, score at equal size.

**Images** (`compressImage`, `frontend/src/lib/media.ts`): canvas `toBlob` encodes WebP then JPEG and
no browser encodes AVIF there; WebKit has no WebP encoder, so iOS stays JPEG. Compare WebP vs JPEG
by quality, max dimension and metadata stripping, scored with ssimulacra2 (binary available) plus
SSIM and size. Audit every reader first (web, Android, iOS, older app versions).

**Voice notes**: Opus at speech bitrates vs AAC, mono; the recorder's codec control is in
`frontend/src/lib/utils/audio/`. Check every reader decodes the chosen format.
