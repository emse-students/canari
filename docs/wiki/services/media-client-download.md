# Media on the client: download, scheduling, the local cache

## Purpose

How the app fetches, decrypts and keeps media: one download seam with a request gate that decides what to ask first,
a bounded local ciphertext cache, and typed failures. Server behaviour is on [media-service](media-service.md); the
blob formats are on [segmented format](media-segmented-format.md).

## Where it lives

| What | Where (`frontend/src/lib/`) |
| --- | --- |
| The seam: fetch, cache, decrypt, pooled blob URLs | `utils/mediaBlobCache.ts` (`BlobUrlPool` in `utils/blobUrlPool.ts`) |
| The gate | `utils/requestGate.ts` (`RequestGate`, `compareWaiters`, `mediaRequestGate`, `LARGE_BODY_BYTES`) |
| Load policy | `utils/mediaLoadPolicy.ts` (`elementDistance`, `AUTO_VIDEO_BYTES`, `shouldAutoLoadMedia`) |
| Body reader with a progress deadline | `utils/mediaBodyReader.ts` (`MEDIA_BODY_STALL_MS`) |
| Cache cap and ledger | `utils/mediaCacheCap.ts` (pure), `utils/mediaCacheLedger.ts`, `components/settings/SettingsStorageSection.svelte`, startup pass in `routes/+layout.svelte` |
| Retention clock report | `utils/mediaTouch.ts` |
| Failure types | `utils/mediaErrors.ts` (`MediaPurgedError`, `MediaNotFoundError`, `MediaUnreachableError`, `mediaFailureCause`, `isRetryableMediaFailure`, `uploadRefusalCause`) |
| Row-level triggers | `actions/nearViewport.ts`, `components/messages/MessageBubble.svelte`, `MessageMediaRenderer.svelte` |

## How it works today

**One seam.** Every download goes through `mediaBlobCache`: ciphertext is fetched, kept in the Cache API under
`canari-media-ciphertext-v1` (so it survives a reload), decrypted, and handed out as a reference-counted blob URL
(`BlobUrlPool`, delayed eviction). The bearer token is resolved inside the seam, per request (`getToken`, which
refreshes silently); no caller passes a token down.

**A load on the wire stays joinable.** `SharedLoad.started` is set when the request leaves the gate; from then on a
second holder of the same media joins the one download, and `sharedPooledLoad` returns the URL the pool kept, never one it
revoked.

**The gate** (`mediaRequestGate = new RequestGate(4, 1)`): three slots for small bodies and one for large ones (a video, or
a body of 2 MiB and over), so a photo never waits behind a clip and a clip is not starved by photos. The next free slot goes to:
visible rows, then small before large, then the nearest row (distance read WHEN A SLOT FREES via `LoadHint.distance`, no timer
and no re-sort on scroll), then the smallest body, then the first asked (`compareWaiters`, pure). A class of one slot admits a
background task of that class. The slot is held to the LAST BYTE on whole-blob paths. A body that goes silent for
30 s (`MEDIA_BODY_STALL_MS`, re-armed on every chunk) frees its slot, is cancelled and fails as `BodyInterruptedError` wrapped
as `MediaUnreachableError` (the row shows "unreachable" with a retry).

**Row triggers.** A chat row asks once it is within 400 px of the viewport (`nearViewport`, one-shot); a row whose bytes are
still on the way and that goes beyond 1200 px is abandoned (dropped from the queue or stopped on the wire) and asks again on
return; a finished media stays. A video over 6 MiB (`AUTO_VIDEO_BYTES`) is not auto-downloaded: the frame shows its size and
a play button, and the tap asks; a video the device already holds loads at once. A chat video is downloaded whole before it
plays (placeholder: the sender's ThumbHash); only a post's inline video streams through MSE.

**The cache has a cap.** The member picks 250 MB, 500 MB (default), 1 GB or unlimited in Settings, Storage; the pick is per
device in `localStorage` (`canari-media-cache-cap`), and a stored value that is none of the four is ignored with a warning.
`planEviction` (pure) evicts least recently used first, over EVERY copy, as many as it takes. `mediaCacheLedger.ts` keeps each
copy's weight and last use in a second bucket `canari-media-ledger-v1` (one body-less response per copy, facts in headers), loaded
once. `enforceMediaCacheCap` runs after every download (event-driven, coalesced), when the pick changes, and once at start-up. A
copy with no ledger record is weighed once and given `lastUsed` 0 (evicted first). A hit's recency is stored once a day. The
settings row shows `used / cap` of the ciphertext bucket alone; the association-logo bucket is not capped and "Clear media cache"
clears both. One log line per pass that evicted: `[MEDIA_CAP] N cached media evicted (LRU), B bytes held before, cap C`; a pass
under the cap says nothing and a failed eviction says so.

**Retention touch.** `mediaTouch.ts` reports media a device holds locally to `POST /api/media/touch` (batched, once a day per
media) so the server's idle clock sees the copy in use; the server's answer carries `windows`, which the client does not read.

**Failures are typed.** `fetchMediaObject` and the segmented reader throw `MediaPurgedError` (`410`) and `MediaNotFoundError`
(`404`); `mediaFailureCause` reads them by type and both are permanent (`isRetryableMediaFailure`): a warn, no retry button.
`410` shows the surface's "expired" label (it names no number) and `404` the shared not-found message. A purged vault document
shows a notice with "upload again" (`fetchVaultCiphertext`). A segment whose tag fails is `corrupt`. A refused upload is read
by `uploadRefusalCause` from the `code` of the answer (`OWNER_ERASED`, `chat-reel-over-budget`, `member-upload-over-budget`),
never from the message.

## Rules in force

- The token is resolved per request inside the seam, because a copy captured at login expires and every newly received media
  would 401 while cached ones kept drawing.
- Every cached copy is evictable; nothing is exempt, because the app has no pin or offline pack and an upload still pending lives
  in the outbox, not in this bucket.
- A purged copy the device evicts is gone for good, because the server's retention is the product rule and the device cache is a
  cache.
- Distance is read when a slot frees, never on a timer or scroll, because an event-driven read has no clock to be wrong.
- A body that stops delivering frees its slot, because one silent transfer must not hold a lane for every other row.
- The cap values (6 MiB, 2 MiB, 4 and 1 slots, 400 and 1200 px) are choices, not measurements: wrong, they cost a tap or a little
  throughput, never a wrong answer.
- A `410` and a `404` are never retried, because retrying a purge is a loop.

## How to verify

`requestGate.test.ts`, `requestGate.priority.test.ts`, `requestGate.scrollback.test.ts` (virtual time, a synthetic link),
`mediaBlobCache.shared.test.ts`, `mediaBlobCache.slot.test.ts`, `mediaBlobCache.stall.test.ts`, `mediaBodyReader.test.ts`,
`mediaLoadPolicy.test.ts`, `mediaCacheCap.test.ts`, `mediaCacheLedger.test.ts`, `mediaErrors.test.ts`, `mediaTouch.test.ts`.
On a device: scroll back up a long conversation; photos on screen load before clips, a large video waits for its tap.

## See also

[media-service](media-service.md) - [segmented format](media-segmented-format.md) -
[retention](media-retention.md) - [offline and weak network](../frontend/offline-and-weak-network.md) -
[media retention decision](../decisions/media-retention-2026-12-06.md)
