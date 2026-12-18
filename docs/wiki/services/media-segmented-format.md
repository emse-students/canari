# Segmented media: the format, ranges, streamed download

## Purpose

How a video is written so it can play while it downloads (`segmented-v1`), how a reader knows which format a blob is,
and how the server serves it (byte ranges, a body streamed from the store). Single-block blobs (raw AES-GCM under
one IV) stay readable for ever; this page is what is different for the segmented ones. Not the upload transport
([streaming upload](media-streaming-upload.md)) and not the client's request scheduling
([client download](media-client-download.md)).

## Where it lives

| What | Where |
| --- | --- |
| Format, seal/open, header codec, `SegmentedMediaError` | `frontend/src/lib/mediaSegmented.ts` (the only implementation), `mediaCrypto.ts` (single block) |
| Writer switch | `frontend/src/lib/mediaSegmentedWriterFlag.ts` (`SEGMENTED_MEDIA_WRITER_ENABLED`, `true`), `writesSegmented(mime)` |
| Ref field | `MediaRef.encoding`; proto `MediaMsg.encoding = 12`, `MEDIA_ENCODING_SEGMENTED_V1 = 1` in `libs/proto/canari.proto`; a post's `images[].encoding` on `PostMediaDto` |
| Readers | `utils/mediaBlobCache.ts` (`decryptByEncoding`, whole blob), `utils/segmentedMediaReader.ts`, `utils/segmentedMediaStream.ts` (MSE), `components/posts/PostMedia.svelte` (`chooseSegmentedPlayback`, `openSegmentedStream`) |
| Server ranges and streaming | `apps/media-service/src/media/byte-range.ts`, `media.service.ts` (`openDownload`, `guardOpenedStream`), `media.controller.ts` (`download`), `storage.service.ts` (`getPartialObject`, `size`) |
| Native push thumbnail | `frontend/src-tauri/src/` (`proto_fields.rs` and `decrypt_media_blob`), Android FCM, iOS NSE |

## How it works today

### The format

```
header (20) = "CANARIM" (7) || 0x01 (1) || be32(segmentPlaintextBytes) || be64(plaintextLength)
blob        = header || seal(0) || seal(1) || ... || seal(n-1)
seal(i)     = AES-256-GCM(CEK, nonce_i, segment_i, aad = header)      -> |segment_i| + 16 bytes
nonce_i     = iv[0..7] || be32(i) || (i == n-1 ? 0x01 : 0x00)
```

It is the STREAM construction. The index in the nonce makes a reordered or duplicated segment fail its tag, the last
flag makes a truncated file fail (even one cut at a segment boundary with a rewritten header), and the header as
additional data makes an edited header fail every segment. Segments are 1 MiB of plaintext (`SEGMENTED_MEDIA_SEGMENT_BYTES`),
the last holds the rest, an empty file is one empty final segment; a reader refuses a header naming a segment size outside
4 KiB to 16 MiB before allocating. The CEK is fresh per file, so a nonce need only be unique within one file; the ref's
12-byte `iv` keeps its shape and its first 7 bytes are the STREAM prefix. Overhead is 20 bytes plus 16 per segment;
`uploadLimits` subtracts the worst case so a file within that margin is refused before it uploads.

### The ref decides the format, never the bytes

`MediaRef.encoding` (`'segmented-v1'`) is declared by the writer and absent on every older ref. A legacy blob is raw
GCM ciphertext, so inspecting bytes would be a coincidence; the ref travels inside the authenticated message. The header only
CONFIRMS: a ref that says segmented over bytes that are not is refused (`magic`), never re-read as a single block. An encoding
this client cannot name (proto value `n` becomes `proto-<n>`) is kept, relayed unchanged on a forward, and refused by name
(`encoding`), never decrypted as one block. Every refusal is a typed `SegmentedMediaError` with a `fault` code; a tag failure
or a blob cut short surfaces as `corrupt` (the card offers a retry that is refused again at the same segment), a newer client's
encoding or header version (`isWrittenByNewerClient`) as `other`, never damage, with its cached bytes kept. A refused stream has
already played its authentic prefix.

### Who reads it

| Reader | Path | A segmented blob |
| --- | --- | --- |
| Web and both app shells, every surface | `mediaBlobCache` `decryptByEncoding` | read WHOLE, segment by segment (`decryptSegmentedMediaBuffer`, yielding between segments) |
| A post's or reel's inline video | `chooseSegmentedPlayback` -> `openSegmentedStream` | STREAMED through MSE (Safari: `ManagedMediaSource`) when the ref is segmented, its `mimeType` names its codecs and the engine supports it; otherwise whole |
| Native push thumbnail (Android FCM, iOS NSE) | `decrypt_media_blob` | the key is WITHHELD when `encoding != 0`: no download, a text-only banner, decided by the field, never by a failed decrypt |
| Post link preview (social-service) | `pickPreviewMedia` | skipped by its `encoding` field |

The stream is chosen only for a codecs-bearing type because MSE appends only a fragmented container described with its codecs
and fails half-way on an ordinary MP4; every composer hands a video to `prepareVideoForUpload`, whose output is a fragmented MP4
naming `avc1` + `mp4a`, so every video written segmented is streamable by construction. A ref without codecs takes the
whole-blob path. Seeking ahead of the download waits for it (segments are appended in order; `segmentForOffset` can fetch any
one). A streamed video is not written to the ciphertext cache. The reader fetches one segment per round trip. A streamed `src`
reaches the media element exactly as minted (a `#t=` fragment on an MSE object URL names no `MediaSource` and the Android WebView
refuses it), pinned in `VideoPlayer.inline.svelte.test.ts`.

### Byte ranges

`GET /api/media/:id` with ONE range (`bytes=a-b`, `a-`, `-n`) answers `206` with `Content-Range: bytes a-b/size`, read from the
store as a part (`getPartialObject`), never fetched whole and sliced. An end past the object is clamped (so a reader opens a blob with one
request for "the header and segment 0" without knowing its length); a start past the end is `416` (`bytes */size`), which is how a
truncated blob is seen. Several ranges, another unit or a reversed range are ignored and the whole object is served (RFC 9110).
Every answer says `Accept-Ranges: bytes`. The access clock moves only on a part starting at byte 0. The streaming client REFUSES a
`200` to a range (`MediaRangeUnsupportedError`), because accepting it would download the whole file once per segment. Nginx passes
`Range` and a `206` through untouched.

### The download streams

`MediaService.openDownload` judges the entry (form file refused, purge tombstone, `Range` parse) and returns an OPENED store stream
plus `size`, `length` and the part; nothing is buffered. The whole length comes from the store's own stat. The controller sets the headers, calls
`flushHeaders()` and `pipeline`s the store stream into the response (`pipeline`, so a client that hangs up destroys both ends and the
store socket is released). Integrity is the reader's (AES-GCM per blob or segment); the server computes no hash.

- The access is recorded BEFORE the store is opened, and `guardOpenedStream` gives the stream an `error` listener at once, so a store
  reset in the gap is a logged warn, not an uncaught event. A stream already failed when the controller gets it answers `502`; one that fails
  mid-body destroys the response with exactly one warn. A hang-up is a debug line.
- When the reader already left (the response is destroyed or ended after the head), the controller logs one DEBUG line with the first
  8 characters of the id and destroys the store read, instead of letting `pipeline` throw into Nest's catch-all.
- Still buffered by design: `download` (the internal form-file read, capped plaintext) and `downloadPublic` (a small avatar the controller
  sniffs).

### The writer switch

`SEGMENTED_MEDIA_WRITER_ENABLED` is `true` and only `video/*` is written segmented. A client older than the reader, handed a segmented
blob, would feed the header and every tag to one GCM decrypt and show a broken video; the reader shipped first (floor `1.0.0`). Turning
the writer off is a visible test change (`mediaSegmented.test.ts` pins it `true`).
`media.segmentedWriter.e2e.test.ts` drives the whole path (prepared video, segmented upload, ranged streaming, seek, whole-blob read, and
the pre-reader single-GCM decrypt failing).

## Rules in force

- The ref's `encoding` is authoritative and the header only confirms, because asking the bytes of a legacy blob would be a coincidence.
- An unknown encoding is relayed on a forward and refused by name, never decrypted as a single block, because a newer client's blob must
  not read as corrupt.
- A truncated or reordered segmented blob must fail (index in the nonce, last flag, header as AAD), because a partial video must never
  play as complete.
- The streaming reader refuses a `200` to a range request, because each segment would otherwise download the whole file.
- A reader's refusal is typed and read by cause, never by message, because the card must tell damage from a newer format.
- The native push readers withhold the key when `encoding != 0`, decided by the field, because a failed decrypt must not be the signal.
- The download never buffers a whole object, and a stream is never left without an `error` listener, because a store reset must not end the
  process.
- The writer is on only while every supported client has the reader, and raising `minClientVersion` is the owner's decision, because it
  interrupts every older client ([legacy compatibility](../legacy-compatibility.md)).

## How to verify

- `mediaSegmented.test.ts`, `mediaBlobCache.segmented.test.ts`, `segmentedMediaReader.range.test.ts`, `segmentedMediaStream.test.ts`,
  `media.segmentedWriter.e2e.test.ts`.
- Server: `byte-range.spec.ts`, `media.service.range.spec.ts`, `media.controller.download-stream.spec.ts` (a real HTTP server with a
  controllable store stream: head before the end, `206`, `HEAD`, hang-up releases the store stream).

## See also

[media-service](media-service.md) - [streaming upload](media-streaming-upload.md) -
[client download](media-client-download.md) - [reels](../frontend/modules/reels.md) -
[video preparation](../frontend/video-preparation.md) - [channel encryption](../protocols/channel-encryption.md)
