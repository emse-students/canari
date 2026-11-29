## P1 - videos are compressed on the device to 720p by default, and leave without their metadata (owner, 2026-11-29; principle 1)

target: 1.8.5

**Decided by the owner on 2026-11-29**, the second half of the photo decision ([decisions](../decisions/owner-decisions-of-2026-11-29.md)):
a video is compressed on the device to 720p before it is sent. Charter principle 3 is not touched; principle 7 (simple, light) and the
cost of a slow link are the reason.

**Why it is owed.** Videos leave uncompressed today: the web path measures and declares them, the pipeline segments and encrypts them
([chat](../frontend/modules/chat.md)), but nothing re-encodes the picture, so a 30 s phone clip is tens of MB on a mobile link.

**Native work owed**, through a Tauri plugin command per platform (a browser cannot do it, so the web keeps sending as picked):

- **Android**: `MediaCodec` / `MediaMuxer` (or the Media3 `Transformer`) transcoding to H.264 at 720p, audio kept; progress and
  cancel reported to the existing `videoPreparation` state.
- **iOS**: `AVAssetExportSession` with a 720p preset, same progress and cancel contract.
- **Rules that hold**: the result is the staged file (as the photo's `source` rule: keep the original so an "original quality"
  choice stays possible); a source already at or under 720p is sent as it is; a failure falls back to sending the original with a
  logged accusing line, never silently; verified on a real Android and a real iPhone, since compiling proves nothing about running.
- **Reading owed** on both bench phones: size before and after, and a clip with sound and rotation metadata.

**Scope added by the #4226 review (2026-11-29): a video leaves WITH its metadata today, and that is a charter principle 1
item, so this entry is P1 and planned for `1.8.5`.** `sendChatReelTake` sends the raw take and an MP4 or MOV can carry GPS
(the `(c)xyz` atom in `moov/udta`, QuickTime location keys in `meta`), device and creation time; a picked video that the
web path does not re-encode is the same. The native re-encode above drops those by construction (a transcoder writes only
the streams it is given); the work must also cover the raw reel take path, and the rule is the photos': no original bytes
leave, a file that cannot be transcoded is refused with a notice, never sent whole. Reading owed: an MP4 with a GPS atom
through the new path, read back with `exiftool`, shows none.
