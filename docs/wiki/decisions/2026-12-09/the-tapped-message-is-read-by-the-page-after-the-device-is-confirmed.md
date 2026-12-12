# The tapped message of a killed-app tap is drawn by the page, from the push cache, after the device is confirmed

Decided by the lead on 2026-12-09, under the owner's ask of the same day (a notification tap opens
its conversation as fast as possible, the tapped message already drawn). Charter: principle 1 (your
messages are yours: plaintext never outlives the account on the device), principle 2 (the essential is
never lost), principle 7 (simplicity: one writer).

## The two options

1. **The native side writes the tapped message into the store itself**, before the page is up (the
   push service already decrypts it and holds it in `fcm_message_cache.ndjson`). Rejected: the store
   has ONE writer (the page's storage layer: sealed rows, the compare-and-set that never downgrades
   a full envelope, the tombstone rule). A second writer in native code would duplicate those rules
   and could not be held to them by the tests that pin the first, and it would write plaintext with
   no knowledge of whether the account is still signed in.
2. **The page reads the cache earlier**: `consumeFcmCache` (take, compare-and-set through the single
   writer, acknowledge) runs from the landing preview instead of only at the login's restore.
   **Chosen.** It adds no writer and no path: the login's take and the preview's are ONE memoized
   take (`sessionAuth.ts`), and the restore's in-memory merge stays idempotent by message id.

## The gate that came with it

The first version took the cache BEFORE the preview's read, so it wrote plaintext and deleted the
native files before the server had confirmed the device: on a revoked or wiped device the wipe ran,
then the take wrote after it. The review of #4677 refused that. The rule now:

- The DRAW (the stored page) stays early and read-only, as the 2026-10-12 decision allows.
- The TAKE runs after the draw and only once the revocation answer has passed
  (`deviceConfirmed`), the login is still current and the owner still signed in
  (`mayWritePlaintext`). It is asked before the take and before each write
  (`consumeFcmCache`'s `mayWrite`), and a take refused midway acknowledges nothing: the native files
  are handed over again at the next take, which the injection's never-downgrade rule makes harmless.
- The result is merged into the drawn row in memory only (no second write).

Where the how lives: [notification-to-conversation-latency](../../frontend/notification-to-conversation-latency.md#a-killed-app-tap-selects-from-the-device-copy-and-draws-the-tapped-message-before-mls-2026-12-09-reading-owed).
