# The message pull cursor is a keyset

`GET /api/mls/messages/:userId/:deviceId` (`pullMessages` in `messaging.service.ts`, token in `utils/pull-cursor.ts`) pages the queue by the position `(createdAt, id)` of the last row served, so a page can end anywhere and a message is never skipped or served twice. The only client of the route is `MlsDeliveryApi.pullPendingMessagesJson` (`mlsDeliveryApi.ts`), on the web, desktop and both phone webviews. The Rust core, `chat-gateway`, the Android service and the iOS extension never page it. See [chat-inbound-pipeline](chat-inbound-pipeline.md) for the drain around it and [chat-delivery-queue](../../services/chat-delivery-queue.md) for the route.

## How it works today

- The client sends `cursor=start` on its first page and `cursor=<token>` after; the body stays the bare array every deployed client parses.
- The token is the instant spelled by the database at six fractional digits (`to_char`, never a JS `Date`) plus the row id, compared as `(createdAt, id) > (:t, :id)` on a zone-less `timestamp`. It travels in the `X-Pull-Cursor` response header. `X-Pull-End` is always sent: `1` when the read came up short with no cap cut in, `0` otherwise. Both headers are exposed to the Tauri origin in the CORS list of `main.ts`.
- A token the service did not mint, or whose instant is not a real timestamp (month 13, February 30), is a 400 typed at the throw in `pull-cursor.ts`.
- Inside one request the table is read in chunks by the same keyset, never OFFSET. Migration 225 adds `IDX_queued_message_pull_keyset (recipientId, deviceId, createdAt, id)` CONCURRENTLY.
- A server page made only of dropped rows (a tombstoned group) is not answered while more follows: it reads on, up to `PULL_MAX_EMPTY_TURNS` (10) pages per request, a count and not a clock. Past the cap it answers an empty page WITH the cursor and `X-Pull-End: 0`, which the client follows.
- The date form (`after=<date>`, no `cursor`) is GONE (2026-12-21): a request with no cursor is a 400 typed `pull_cursor_required`, and an `after` sent beside a `cursor` is ignored. The client has no date fallback either: a page with rows and neither `X-Pull-Cursor` nor `X-Pull-End` ends the pull as INCOMPLETE (`PendingPullIncompleteError`); pages already read stay handed on. The story is in [legacy-compatibility](../../legacy-compatibility.md#the-keyset-pull-cursor-is-the-only-form-the-pulls-after-date-form-removed-2026-12-21).

## Rules

- **Never store the answer, and make its validator cover the headers.** Because Express derives an ETag from the body alone and the first URL of a pull is always the same, a first page with the same rows was answered with a 304 and the browser merged its headers into the stored entry, so `X-Pull-End: 0` read as the previous `1` and the pull stopped early, stranding everything behind a large row. The route sends `Cache-Control: no-store`, the client fetches with `cache: 'no-store'`, and the route's own `ETag` hashes body, cursor and end marker. Pinned over real HTTP by `messaging.pull-http.spec.ts` (it fails without the ETag and without `no-store`).
- **Never fall back to a date.** Because the date form cannot name a row and nothing that may connect speaks it any more: a server (or a proxy) that answers a page of rows with no paging header is a failure the pull reports, not a path it takes. Pinned by `mlsDeliveryApi.pending.test.ts`.
- **An empty body with no header is an end, almost always.** The one case left is a proxy stripping the headers off exactly the capped answer; it costs one pull's tail, the next pull starts again from `start`.
- **Take the instant from the database, never from a JS `Date`.** Because a `Date` has millisecond resolution and the column has microseconds, so the token would name no row.

Pinned by `messaging.pull-keyset.integration.spec.ts` (a real PostgreSQL: tie groups larger than two chunks, rows acknowledged and inserted between pages, a byte-capped page, a pull with no cursor refused, migration 225 replayed), `messaging.pending-page.spec.ts` (no OFFSET, the end marker) and `mlsDeliveryApi.pending.test.ts`.
