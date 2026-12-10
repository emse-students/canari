## Reading owed - an animated WebP and an APNG leave without their metadata, still animated

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built in #4545 ([chat](../frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29);
owner decision of 2026-11-29). The rewriter is proven on fixtures built in the test; what no test
shows is a real file. On the first alpha carrying it, from the Mi 9T to a test account on web:
(1) an animated WebP and (2) an APNG, each carrying EXIF or XMP (add it with `exiftool` before
sending). Download what the receiver gets: `exiftool` shows no EXIF, XMP, GPS or text chunk, and
the image still animates with its frame count and size. (3) A still PNG and a still WebP still
leave as before (re-encoded, never refused).
