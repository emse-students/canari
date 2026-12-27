# JSON bodies and the edge WAF leaf budget (2026-12-09)

The edge WAF refuses a JSON request body of more than 1000 leaf values with an HTML `403`, before
any service sees it. Exactly 1000 passes, 1001 is refused. A leaf is a string, number, boolean or
null; objects and arrays do not count. The first victim was the minesweeper move log (#4660, #4661
pack it); this page is the audit of the rest and the guard that keeps the class closed.

## The guard

`frontend/src/lib/utils/jsonLeafBudget.ts`: `JSON_BODY_LEAF_BUDGET` (990), `JsonBodyLeafBudgetError`
(typed, carries the endpoint and the count), `assertJsonLeafBudget`, `chunkForLeafBudget`. It runs
at the top of `trackedFetch`, which every `apiFetch` call and the MLS delivery calls go through. A
body shorter than 1981 characters cannot exceed the budget and is not parsed. An over-budget body is
not sent: it is logged with `Log.w` (so the in-app log carries it) and thrown as a type, so no caller
branches on the message, and nothing treats it as an auth failure. A WAF HTML `403` that does reach
the client is already classified as unproven by `trackedFetch` (its Content-Type is not ours) and a
`403` never logs a user out.

Raw `fetch` users bypass `trackedFetch`. `ackRetry.ts` chunks by hand and `mediaTouch.ts` sends no list. The three public (guest, no session) JSON calls of `forms/api.ts` - receipt confirm, switch to cash, public submit - call `assertJsonLeafBudget` directly. The two `forms/api.ts` fetches at the image upload and the multipart route send no JSON body and are not covered.

## Audit of the bodies that grow with user data

| Call | Leaves per item | Realistic maximum | Disposition |
| --- | --- | --- | --- |
| Message ACK (`ackRetry.ts`) | 1 | thousands (5526 rows seen on one device) | chunked by `ACK_CHUNK_IDS` (500); the unsent remainder stays owed |
| Revoked leaves (`mlsDeliveryApi.ts`) | 1 | up to 1000 identities per server limit | client chunk lowered to 500 (server limit stays 1000) |
| Poster entries (`setPosterEntries`) | 3 | hundreds | chunked, results concatenated |
| Partnership codes (`addPartnershipCodes`) | 1 | thousands pasted | chunked, `added` summed |
| Carte publish and poster layout PATCH | thousands | a populated map | carried as JSON TEXT in `carte` / `layoutText`; the server parses and validates, and still accepts the object form (deploy the server first) |
| Admin queue seen mark (`markQueueSeen`) | 1 | a page of rows | capped at `SEEN_IDS_MAX` (500) with a warning |
| Minesweeper moves | many | whole game | #4660 / #4661 |

The four bodies this audit first left open are closed by the packed envelope, [below](#the-packed-envelope).

## Deploy order, and the window

**The client runs ahead of the server here, so it keeps the OLD shape whenever it fits.** A stable reaches the stores before production deploys, and an OLD server strips `layoutText` (the DTO whitelist) and answers 200 (the save is lost without a word), and answers 400 to a `carte` text. So `updatePosterProject` and `publishPosterProject` send the plain `layout` / `carte` object whenever the whole body is within the budget (`fitsLeafBudget`), which every server reads; only a body too big to travel as an object (a drawn map, refused with a 403 before this work) goes as `layoutText` / carte text. Against an old server a big map therefore still cannot be saved or published until production deploys: no regression, and the shim is listed in [legacy-compatibility](../legacy-compatibility.md#poster-layout-and-carte-sent-as-text-when-over-the-leaf-budget-removal-condition). The server reads both forms, and when both `layout` and `layoutText` arrive `layoutText` wins; an invalid one is a 400 with a warning in the server log. Tests: `posterBodies.test.ts` (old shape under the budget, text over it), `poster.controller.layout-text.spec.ts` (both server directions).

**`markQueueSeen` caps its ids at 500** (`adminQueueCounts.svelte.ts`): a queue page lists tens of rows, so the cap is never reached in use and only guards a future page size from the wall; the tail is dropped and logged rather than sent in a second request (the dot is judged from the newest rows). Pinned in `adminQueueCounts.svelte.test.ts`.

**Guard call sites.** `assertJsonLeafBudget` stays only where the body can grow (`submitPublicForm`, whose payload carries answers); the two guest-receipt calls were removed, a body of one leaf cannot exceed anything.

## A chunked write that fails halfway

The earlier chunks are stored. `PartnershipEditor` re-reads the card stock and the carte admin page re-reads the map entries after a failure (`associations/partialWriteRecovery.ts`), instead of keeping the state from before the write.
## The packed envelope

The four bodies the first audit left open (the MLS commit lists, the forms, the bookings availability and the calendar month) are closed by ONE mechanism, not four per-field shapes. `packWhenOverBudget(body, what)` (`jsonLeafBudget.ts`) returns the body itself while it fits `JSON_BODY_LEAF_BUDGET`, and above it `{ "packedJson": "<the whole body, stringified>" }`, one leaf however large. The social and chat-delivery services mount `unpackJsonBody` (`apps/*/src/packed-body.ts`, byte-identical copies checked by `packed-body-copies.test.mjs`) right after the JSON body parser, so every controller, DTO and validator sees the original body and nothing downstream knows the wall exists. Only an envelope that is the body's sole key is unwrapped, and the envelope SKIPS the WAF's leaf rule, so the middleware bounds it itself (each a logged 400): the route must be in the app's `packed-routes.ts` allowlist (MLS commit; the forms writes including the public submit; the space creation, the space settings PATCH and the availability PUT), the unpacked body must hold MORE than the budget (a small body has no reason to be packed), at most the route's leaf cap and 16 levels deep. The packed TEXT is also capped in characters per route (`maxChars`), checked BEFORE `JSON.parse`: the middleware runs before any guard or throttle and the public form submit is unauthenticated, so an unchecked 14 MB envelope would cost about 200 ms of event loop and 150 MB per request. The numbers are in each app's `packed-routes.ts`, derived from the validators' own constants (imported, so they move with them). A submission: the theoretical worst case of `IsValidAnswers` is 100 questions each answered with a 50-row survey grid ticking 50 options, about 250000 leaves, which no real form approaches; the cap is the realistic worst case the constants describe (every question a 50-option multi-select, the comment texts, one survey grid, one priced grid: 8320 leaves, about 1.4 MB of text). A form definition's DTO arrays carry safety ceilings far above any real form ([request-body-ceiling](../infrastructure/request-body-ceiling.md)), so the route's cap is the tighter one derived from the answer side (100 questions of 20 scalar leaves, 50 options of 4 leaves and 50 rows: 27100 leaves). Space creation and the availability use the DTO worst cases of the ratchet baseline (1930 and 1000). **The MLS commit has no ceiling at all on `admits`, `removes` or `excludeDeviceIds`**: its 20000 leaves and 4 MB are chosen, not derived, and a backlog entry (`p2-mls-commit-admits-has-no-ceiling`) owes the real ceiling. A legitimate body above its cap gets a 400 where the WAF gave a 403: no regression. A packed text that is not a JSON object is a 400 too.

| Call | Where | Disposition |
| --- | --- | --- |
| MLS commit `admits`, `excludeDeviceIds`, `removes` (`submitCommit`) | `mlsDeliveryApi.ts` -> chat-delivery | packed above the budget; transport only, the gate reads the same body, no MLS semantics touched |
| Forms: create, update, draft save, member submit, answer edit, public guest submit | `forms/api.ts` -> social | packed above the budget |
| Bookings availability (200 lines x 4 + 100 closures x 2 = exactly 1000 at the server cap, over the 990 budget) and `createSpace` with its hours | `bookings/api.ts` `json()` -> social | every bookings JSON write goes through `packWhenOverBudget` |
| Calendar month save (`saveMonthProject`) | `associations/api.ts` | audited, NO change: the settings are a fixed object of eleven keys (`DEFAULT_EXPORT_OPTIONS`), under 25 leaves in all with its photo reference; it cannot reach the wall |

The old shape is kept whenever it fits (a stable reaches the stores before production deploys, and a server without the middleware answers 400 to the envelope), the same rule as the poster layout above; the shim and its removal condition are in [legacy-compatibility](../legacy-compatibility.md#packed-request-bodies-when-over-the-leaf-budget-removal-condition). Against an older server a body over the budget therefore still fails, as it did before (a 403 from the edge): no regression. The server-side ratchet (`request-body-leaves.spec.ts`) keeps measuring the DTO AFTER unwrapping, so its `over` and `unbounded` debts are unchanged and still describe what a validated body may hold. Tests: `jsonLeafBudget.test.ts` (990 passes as is, 991 is packed; the public submit and the availability), `mlsDeliveryApi.leafBudget.test.ts` (a commit under and over the budget), `packed-body.spec.ts` in both apps.

Optional and left as is: the chunked skipped-report of `mlsDeliveryApi.ts` already chunks.
