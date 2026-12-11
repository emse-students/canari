## Reading owed - an animated WebP and an APNG leave without their metadata, still animated

target: 1.10.1
reading-bucket: D
reading-also: C
reading-when: now
reading-fixtures: exiftool, an animated WebP and an APNG with EXIF/XMP/GPS added, a still PNG and WebP, a web receiver
reading-procedure: `adb push` the files to the Mi 9T, send each from the picker to a dev account with a web seat open, download what the receiver gets; PASS = exiftool shows no EXIF, XMP, GPS or text chunk, the animated files keep their frame count and size, the stills arrive re-encoded and not refused, no "refused" line in the media log.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built in #4545 ([chat](../frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29);
owner decision of 2026-11-29). The rewriter is proven on fixtures built in the test; what no test
shows is a real file. On the first alpha carrying it, from the Mi 9T to a test account on web:
(1) an animated WebP and (2) an APNG, each carrying EXIF or XMP (add it with `exiftool` before
sending). Download what the receiver gets: `exiftool` shows no EXIF, XMP, GPS or text chunk, and
the image still animates with its frame count and size. (3) A still PNG and a still WebP still
leave as before (re-encoded, never refused).

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Prepare an animated WebP and an APNG, add EXIF, XMP and GPS with `exiftool` (keep a still PNG and a still WebP too), `adb push` them to the Mi 9T.
2. Send each to a test account whose web seat is open, as a picked picture, from the current dev alpha.
3. Download what the web receiver gets. PASS: `exiftool` shows no EXIF, XMP, GPS or text chunk, the animated files still animate (frame count against the originals), the stills arrive re-encoded and not refused, and the media log has no `refused` line.
