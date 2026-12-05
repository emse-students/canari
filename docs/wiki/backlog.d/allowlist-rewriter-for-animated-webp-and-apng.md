## An allowlist rewriter for animated WebP and APNG, which leave with their metadata (2026-11-29, principle 1)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

**What is open.** `compressImage` keeps an animated WebP and an APNG as they are, since a canvas would keep one frame, and logs
the pass-through at warn level (`[media] animated ... kept as it is`). Their EXIF/XMP is not stripped: a known, accepted
residual, low frequency, recorded in [decisions](../decisions/owner-decisions-of-2026-11-29.md), and closed here the way
`utils/gifClean.ts` closed it for GIF: an ALLOWLIST rewrite, never a denylist, and any irregularity REFUSES the file.

- **Animated WebP**: keep the RIFF header, the `VP8X` chunk with its EXIF and XMP flags cleared (and the size rewritten),
  `ICCP`, `ANIM`, `ANMF` (with the frames inside), `ALPH`, `VP8 `, `VP8L`; drop `EXIF`, `XMP ` and every unknown chunk.
- **APNG**: keep the critical chunks (`IHDR`, `PLTE`, `IDAT`, `IEND`) plus `acTL`, `fcTL`, `fdAT`, and the colour chunks that
  change how it is drawn (`tRNS`, `gAMA`, `cHRM`, `sRGB`, `iCCP`); drop `eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`, `caBX` and any
  other ancillary chunk. CRCs of kept chunks are copied unchanged.
- **Tests**: every prefix of a real animated fixture throws or returns in bounded time (the `gifClean.test.ts` pattern), a
  fixture with EXIF/XMP comes back without them, the frames and loop count intact, and a read-back with `exiftool` shows none.
