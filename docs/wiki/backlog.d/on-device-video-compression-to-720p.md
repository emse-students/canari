## Reading owed - a video is compressed on the device to 720p and leaves without its metadata (owner, 2026-11-29; principle 1)

target: 1.8.5

**Built.** The compression half was already on `main` before the owner's decision: since #1327
(2026-10-02) every video path - a picked chat attachment, a chat camera take (prepared by the outbox
before any byte is uploaded), a post, a CanaReel - goes through ONE seam, `prepareVideoForUpload`,
which re-encodes on the device (WebCodecs in the WebView, Android and iOS alike) to a fragmented
H.264/AAC MP4, 720p on its short side (the `feed` profile; a chat reel take uses the lighter `chat`
one), and refuses rather than sending the original. So no native transcoder was written: it would be
a second path the seam's rule refuses ([video-preparation](../frontend/video-preparation.md)).

The metadata half shipped with the pull request that rewrote this entry: the muxer was copying the
source's tags - an Android camera's `(c)xyz` GPS atom included - into the re-encoded file. The
conversion is now told to write none, and the output is read back and refused if any `udta`, `meta`,
`uuid` or header time is left, proven on real container bytes by `mp4Metadata.test.ts`
([the rule](../frontend/video-preparation.md#the-video-leaves-without-its-metadata-2026-12-01-charter-principle-1)).

**The reading that closes it, on both bench phones:** film a clip with location ON in the system
camera, send it as a chat attachment, as a chat camera take and as a post; download each from the
reader's side and read it with `exiftool -a -G1 -ee`: no `GPSCoordinates`, `Make`, `Model` or
`CreateDate` other than zero, and the size before and after (720p on the short side). A clip with
sound and a rotated one play upright with their sound.
