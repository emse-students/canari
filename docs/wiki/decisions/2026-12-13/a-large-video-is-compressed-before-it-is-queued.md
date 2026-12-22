# A large video is compressed before it is queued (2026-12-13)

**Charter**: principle 2 (the essential is never lost: the post stays in the editor, and the user is told why a write failed), principle 7 (simple, light: one rule, no size special-case in the user's head), principle 8 (made to last: it must hold for any size).

## What failed

A ~1 GB, ~15 min teaser attached to a post showed `publish_queue_enqueue_error` ("could not be saved on this device") on web. The composer persisted the RAW source in the publish queue (IndexedDB `files` store) BEFORE the runner prepared it: `enqueue` reads the whole file with `arrayBuffer()` and structured-clones it into one transaction. That is the only step whose cost grows with the source and not with the 100 MB upload ceiling.

Reproduction (2026-12-13, headless Chrome 158 and Firefox on the dev origin, 64-bit, 10 GiB quota, 900 s 1080p file of 1,017,943,560 bytes): `arrayBuffer()`, an IndexedDB put of the buffer and a put of the Blob all succeeded. So the failure is environmental (memory, allocation or clone limits of a tighter device), NOT reproduced on this hardware; the full signed-in composer path was not driven. The cause is identified from the code path and the owner's screenshot (a generic error, not the quota message).

## The rule

A video larger than the raw ceiling (`maxPlaintextBytes` from `GET /media/limits`, 100 MB when unreachable) is prepared (720p/30fps H.264+AAC, the existing budgeted pipeline) at publish time, in the composer, BEFORE `enqueuePost`. The queue then stores only the prepared bytes and the `media.prepared` shape, so the runner never prepares it again. Smaller files keep the old path. Progress and a cancel button are shown (`VideoPreparationProgress`); a cancel is silent and nothing is queued; an unsupported or failed preparation shows its own localized message and the post stays in the editor.

Code: `frontend/src/lib/posts/publishQueue/prepareBeforeQueue.ts` (the rule) and `prepareComposerFiles.ts` (`prepareFilesBeforeQueue`, the ONE step both callers run: the post composer, `CreatePostForm.svelte`, and the post editor, `EditPostForm.svelte` before `queueEdit`, which queues the prepared file when it is handed one). The queue is not the place: it holds the raw whole by design (kill and resume).

**The media are snapshot before the preparation.** A preparation takes minutes; both composers copy their files and captions before it and build the post from the copies, and picking or removing media is refused (and the remove buttons hidden) while publishing or saving, so the prepared bytes can never attach to another file nor the raw one be queued.

**The source is read in slices, never whole**: `preparePostMedia` (`media.ts`) calls `prepareVideoForUpload`, whose `mediabunny` `BlobSource` (`prepareVideoForUpload.ts:208`) reads `blob.slice(...)` ranges (mediabunny `source.js`); `looksLikeVideo` sniffs a slice.

## The limit is a DURATION, never a weight (owner, 2026-12-13)

A 1 GB or 4 GB file is accepted as long as it is short enough. At pick time, in the composer and the editor alike, a video's duration is read from its METADATA only (`readVideoMetadata`, a video element's `loadedmetadata`: the file is never read whole). One that could not fit under the ceiling even as a SILENT video at the 400 kb/s floor is refused at once, nothing is queued, with the localized `video_pick_too_long` ("Vidéo trop longue : N min maximum"). N is computed from the LIVE ceiling (`maxVideoSeconds` in `frontend/src/lib/video/videoDurationLimit.ts`: `maxBytes * 8 * 0.9 / 400 kb/s`, about 31.4 min, so 31, at 100 MiB), never hard-coded. The pick takes the LOWEST audio cost (none) because it cannot know the source's audio and the toast must never refuse what the encoder would accept (review, 2026-12-14); a video between that limit and what its audio costs (about 23.8 min with 128 kb/s audio) is refused later by the encoder's own `too-long`, which stays the authority. A file with no readable duration is let through (a warning is logged), and so is a missing ceiling (a warning too: a fallback is a signal). Charter: 2 (the essential is never lost: refused before the work, not after minutes of encoding), 6 (kindness: say the limit), 7 (light: metadata, not the file).

## Messages that say why

- A real enqueue failure is classified by error type, never message (`enqueueFailure.ts`): quota -> `publish_queue_enqueue_storage_full`, memory (`RangeError`, `DataCloneError` only: `NotReadableError` and `UnknownError` say nothing about size, so they stay generic) -> the new `publish_queue_enqueue_too_big`, else the generic one.
- `publishFailure` maps a 413 (`uploadRefusalCause` = `too-large`) to `outbox_upload_too_large`.
- The stale "50 MB" comment in `videoEncodingPlan.ts` now names the real ceiling (then `POLICY_MAX_MEDIA_MB`, 100 MB default; since 2026-12-14 the platform setting `media_max_mb`, 200 MB default).

## Known limit

Preparing at publish time keeps the composer open during a long transcode; a phone sent to the background may interrupt it (the post then stays in the editor). A reading on the Mi 9T is owed (backlog entry).

## A long video loses resolution, not bitrate (owner, 2026-12-14, "reduce and warn")

A 9 min 42 s clip posted from the web was encoded at 720p with 0.49 Mb/s (the 50 MB budget pushed it to the 400 kb/s floor): blocky in dark and fast scenes. `planVideoEncoding` now walks a ladder (`VIDEO_RESOLUTION_LADDER`: 720, 540, 480, 360) and takes the sharpest rung that keeps 0.054 bits per pixel per frame (`VIDEO_MIN_BITS_PER_PIXEL`, C3's own 720p at 1.5 Mb/s). The same clip gets 360p at 50 MB and 720p at 200 MB. The ceiling is a bound, never a goal: the bitrate is still only ever lowered from C3's 2.5 Mb/s. The frame rate stays 30. At pick, the composer warns (`reducedResolutionFor`, toast `video_pick_lower_quality`) when the expected rung is below the profile's; a trim is the way out (below). Charter: 6 (say it before, not after), 2.


The warning is ONE toast per pick, naming the lowest reduced resolution (`warnLowerQuality(outcomes: { shortSide: number; reduced: boolean }[]): void` in `videoDurationLimit.ts`, taking the planned outcome of each video). It is conservative: it budgets ENCODED audio (128 kb/s) because the source's audio is unknown at pick, so it may warn where a copied low-bitrate track would have kept the higher rung, but it never stays silent when the plan reduces. `reduced` is relative to the profile's own size, so chat's flag is relative to 540. The native over-ceiling path (pick-time encode in `nativeAttachPicker.ts`) is wired to `warnLowerQuality` by PR #4867.

## The trim (2026-12-22)

The warning is no longer a dead end. In the post composer and the editor, every picked video carries a "Raccourcir" chip (`MediaTrimChip`) and the `video_pick_lower_quality` toast carries the same action (`warnLowerQuality(outcomes, onTrim)`, handing the lowest reduced video to the composer). Both open `VideoTrimSheet`: a preview, a timeline with two handles (ARIA sliders: arrows move one second, Shift or PageUp/PageDown ten, Home/End the ends; drag also works), the kept length, a play-the-clip button, and a live quality note (`trimQualityFor`: "full sharpness", "sent in Np", or the `video_pick_too_long` refusal, which disables "keep"). The minimum clip is one second.

**How the range reaches the encoder, in ONE pass.** The range lives in a `WeakMap<File, VideoRange>` (`frontend/src/lib/video/videoTrim.ts`), so it follows the composers' file snapshots without a parallel array. `prepareFilesBeforeQueue` reads it (`getVideoTrim`) and `prepareForQueue(..., range)` puts it in `PrepareVideoOptions.range`, which `prepareVideoForUpload` turns into the mediabunny conversion's own `trim` (shifted by the first frame's timestamp, cut at the container end, refused as `unreadable` when outside the video, never widened). The size budget, `maxSeconds` and the ladder are planned on the KEPT length, so a trimmed clip keeps a sharper rung; nothing is cut then re-encoded. A TRIMMED video is prepared before the queue at any size (`prepareOversizedVideos`): the queue stores the raw file and the range is not persisted, so a raw queue would publish the whole clip. The editor's direct-upload path (an estate without queued writes) passes the same range to `preparePostMedia`.

The native pick-time encode (`nativeAttachPicker.ts`) hands the composer an already encoded file: it offers no trim from its own toast, but the chip works on it, and a trim SUPERSEDES the at-pick shortcut (`preparedAtPick`): the encoded file is prepared once more with the range, never queued whole. The toast of the conversation composer is unchanged.

**Read on the web (2026-12-22, `1.12.2-alpha.4`, dev):** a 10-minute 720p file picked in the post composer opened the "Raccourcir la video" sheet from the chip; both handles move by drag, the kept length read 0:16 of 10:00 and the note "Cet extrait garde toute sa nettete", and the published post's video lasts 16.04 s, starting at the cut (the burned-in clock reads 29.9 s). The file was 129 MB, under the web budget, so the "sent in Np" note never showed: that half of the reading needs a source over the budget. **A defect was read at the same time:** on the 110 px thumbnail of a picked video the "Legende" and "Raccourcir" chips overlap ([the backlog entry](../../backlog.d/p3-composer-thumbnail-chips-overlap.md)). **Still owed:** the Mi 9T (touch handles, the toast action), the keyboard steps, and a source over the budget.
