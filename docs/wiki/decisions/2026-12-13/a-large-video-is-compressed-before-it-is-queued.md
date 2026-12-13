# A large video is compressed before it is queued (2026-12-13)

**Charter**: principle 2 (the essential is never lost: the post stays in the editor, and the user is told why a write failed), principle 7 (simple, light: one rule, no size special-case in the user's head), principle 8 (made to last: it must hold for any size).

## What failed

A ~1 GB, ~15 min teaser attached to a post showed `publish_queue_enqueue_error` ("could not be saved on this device") on web. The composer persisted the RAW source in the publish queue (IndexedDB `files` store) BEFORE the runner prepared it: `enqueue` reads the whole file with `arrayBuffer()` and structured-clones it into one transaction. That is the only step whose cost grows with the source and not with the 100 MB upload ceiling.

Reproduction (2026-12-13, headless Chrome 158 and Firefox on the dev origin, 64-bit, 10 GiB quota, 900 s 1080p file of 1,017,943,560 bytes): `arrayBuffer()`, an IndexedDB put of the buffer and a put of the Blob all succeeded. So the failure is environmental (memory, allocation or clone limits of a tighter device), NOT reproduced on this hardware; the full signed-in composer path was not driven. The cause is identified from the code path and the owner's screenshot (a generic error, not the quota message).

## The rule

A video larger than the raw ceiling (`maxPlaintextBytes` from `GET /media/limits`, 100 MB when unreachable) is prepared (720p/30fps H.264+AAC, the existing budgeted pipeline) at publish time, in the composer, BEFORE `enqueuePost`. The queue then stores only the prepared bytes and the `media.prepared` shape, so the runner never prepares it again. Smaller files keep the old path. Progress and a cancel button are shown (`VideoPreparationProgress`); a cancel is silent and nothing is queued; an unsupported or failed preparation shows its own localized message and the post stays in the editor.

Code: `frontend/src/lib/posts/publishQueue/prepareBeforeQueue.ts`, wired in `CreatePostForm.svelte`.

## Messages that say why

- A real enqueue failure is classified by error type, never message (`enqueueFailure.ts`): quota -> `publish_queue_enqueue_storage_full`, memory (`RangeError`, `NotReadableError`, `DataCloneError`, `UnknownError`) -> the new `publish_queue_enqueue_too_big`, else the generic one.
- `publishFailure` maps a 413 (`uploadRefusalCause` = `too-large`) to `outbox_upload_too_large`.
- The stale "50 MB" comment in `videoEncodingPlan.ts` now names the real ceiling (`POLICY_MAX_MEDIA_MB`, 100 MB default).

## Known limit

Preparing at publish time keeps the composer open during a long transcode; a phone sent to the background may interrupt it (the post then stays in the editor). A reading on the Mi 9T is owed (backlog entry).
