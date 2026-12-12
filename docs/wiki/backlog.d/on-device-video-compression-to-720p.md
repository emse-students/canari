## Reading owed - a video is compressed on the device to 720p and leaves without its metadata (owner, 2026-11-29; principle 1)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: a source clip with GPS, sound and a rotation tag; exiftool
reading-procedure: Film with location on (or push a tagged file), send as a post, download, `exiftool -a -G1 -ee`; PASS = no GPSCoordinates, Make, Model, non-zero CreateDate or camera track names; 720p on the short side; .mp4 keeps the picked name stem; the sound clip and the rotated clip play upright with sound. Both phones.

_2026-12-12: Mi 9T: the metadata half PASSED on 2026-12-02 (below); the remaining sound-clip, rotated-clip and Files-picker items are counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md) (a tagged source clip and exiftool on every output, more than 15 minutes of fixtures). Left: the iPhone half._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

**Built.** The compression half was already on `main` before the owner's decision: since #1327
(2026-10-02) every video path - a picked chat attachment, a chat camera take (prepared by the outbox
before any byte is uploaded), a post, a CanaReel - goes through ONE seam, `prepareVideoForUpload`,
which re-encodes on the device (WebCodecs in the WebView, Android and iOS alike) to a fragmented
H.264/AAC MP4, 720p on its short side (the `feed` profile; a chat reel take uses the lighter `chat`
one), and refuses rather than sending the original. So no native transcoder was written: it would be
a second path the seam's rule refuses ([video-preparation](../frontend/video-preparation.md)).

The metadata half shipped with the pull request that rewrote this entry: the muxer was copying the
source's tags - an Android camera's `(c)xyz` GPS atom included - and the tracks' names into the
re-encoded file. The conversion is now told to write no tag, the track user data is blanked in place,
and the output is read back and refused with its own `metadata` fault if any `udta`, `meta`, `uuid`
or header time is left, proven on real Android- and iPhone-shaped container bytes by
`mp4Metadata.test.ts`. A clip a picker labels `''` is routed to the seam by its bytes, and a
re-encoded photo or video keeps its picked name stem with the new extension (owner, 2026-12-05, which reversed the neutral `photo.webp` of 2026-11-29) ([the rule](../frontend/video-preparation.md#the-video-leaves-without-its-metadata-2026-12-01-charter-principle-1)).

**The reading that closes it, on both bench phones:** film a clip with location ON in the system
camera, send it as a chat attachment, as a chat camera take and as a post; download each from the
reader's side and read it with `exiftool -a -G1 -ee`: no `GPSCoordinates`, `Make`, `Model` or
`CreateDate` other than zero, no track `HandlerDescription`/name of the camera's, the file keeping
its own name with `.mp4`, and the size before and after (720p on the short side). Once more from the Android Files
picker (it hands the clip over unlabelled): the same reading. A clip with
sound and a rotated one play upright with their sound.

**2026-12-02, `1.8.5-alpha.5` (Mi 9T): the metadata half PASSES** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)). A 1080p MP4 carrying a GPS location atom, make, model, title, comment, artist, a 2020 creation time and named tracks, sent from the Files picker (labelled, then with no extension) arrives as a 1280x720 `video.mp4` of 2.3 MB (source 4.8 MB), and `exiftool` on the decrypted blob shows no GPS, device, key or user-data box, zeroed dates and neutral track handlers; the in-app camera take reads the same. **Owed**: the post path on the Mi 9T, the whole reading on the iPhone 12 (its TestFlight build is alpha.3, which predates #4365), and a clip with sound plus rotation metadata.


**2026-12-03, `1.8.5-alpha.6` (iPhone 12): the metadata half PASSES on the iPhone** ([sitting](../device-verification.md#the-iphone-readings-of-2026-12-03-185-alpha3-after-a-night-then-testflight-185-alpha6-the-overnight-send-the-video-metadata-the-admin-dot-a-push)). A 10 s portrait library video sent into a DM shows the chip `video.mp4` and arrives as a 720x1280 H.264 + AAC blob of 1.9 MB with zeroed dates, neutral `Mediabunny` handlers and no `udta`, `meta`, `uuid`, `keys` or `ilst` box. The source clip's own tags were not inspected. **Owed**: the post path and a clip with a rotation tag proven against its source.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the Mi 9T, film a clip with location ON (with sound, and a rotated portrait one) and send it as a post; download the published file and run `exiftool -a -G1 -ee` on it. PASS: no GPS, Make, Model or non-zero CreateDate, no camera track name, 720p on the short side, `.mp4` keeping the picked name stem.
2. Play the clip with sound and the rotated one on the reader's side. PASS: both play upright with their sound.
3. On the iPhone 12 repeat for the post path and a clip with a rotation tag; compare against the source clip's own tags. PASS: same criteria.
