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
not sent: it is logged with `console.error` (there is no `Log.e`) and thrown as a type, so no caller
branches on the message, and nothing treats it as an auth failure. A WAF HTML `403` that does reach
the client is already classified as unproven by `trackedFetch` (its Content-Type is not ours) and a
`403` never logs a user out.

Raw `fetch` users bypass the guard and chunk by hand: `ackRetry.ts` and `mediaTouch.ts`.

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

## Deploy order

`layoutText` and the carte text need the social service deployed before the client; the old client
keeps sending the object form, which the server still reads.
