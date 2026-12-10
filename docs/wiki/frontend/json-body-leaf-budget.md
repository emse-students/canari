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

Still open, filed in the backlog: the MLS commit `admits`, `excludeDeviceIds` and `removes` lists
(a packed form plus a server change), the forms definitions and answers, and the calendar month
project and booking availability bodies. The guard turns each of them into a typed, logged refusal
instead of a silent `403` until they are packed.

## Deploy order, and the window

**The client runs ahead of the server here, so it keeps the OLD shape whenever it fits.** A stable reaches the stores before production deploys, and an OLD server strips `layoutText` (the DTO whitelist) and answers 200 (the save is lost without a word), and answers 400 to a `carte` text. So `updatePosterProject` and `publishPosterProject` send the plain `layout` / `carte` object whenever the whole body is within the budget (`fitsLeafBudget`), which every server reads; only a body too big to travel as an object (a drawn map, refused with a 403 before this work) goes as `layoutText` / carte text. Against an old server a big map therefore still cannot be saved or published until production deploys: no regression, and the shim is listed in [legacy-compatibility](../legacy-compatibility.md#poster-layout-and-carte-sent-as-text-when-over-the-leaf-budget-removal-condition). The server reads both forms, and when both `layout` and `layoutText` arrive `layoutText` wins; an invalid one is a 400 with a warning in the server log. Tests: `posterBodies.test.ts` (old shape under the budget, text over it), `poster.controller.layout-text.spec.ts` (both server directions).

**`markQueueSeen` caps its ids at 500** (`adminQueueCounts.svelte.ts`): a queue page lists tens of rows, so the cap is never reached in use and only guards a future page size from the wall; the tail is dropped and logged rather than sent in a second request (the dot is judged from the newest rows). Pinned in `adminQueueCounts.svelte.test.ts`.

**Guard call sites.** `assertJsonLeafBudget` stays only where the body can grow (`submitPublicForm`, whose payload carries answers); the two guest-receipt calls were removed, a body of one leaf cannot exceed anything.

## A chunked write that fails halfway

The earlier chunks are stored. `PartnershipEditor` re-reads the card stock and the carte admin page re-reads the map entries after a failure (`associations/partialWriteRecovery.ts`), instead of keeping the state from before the write.
