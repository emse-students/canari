## P3 - Remove the client branches of the retired comments switch, and the `PUT comments` shim

target: 1.12.4

The server stopped withholding comments, people and live chat from a grant-only reader on 2026-12-23 and answers the retired admin route `PUT /api/associations/read-grants/comments` with a no-op `204` ([legacy-compatibility](../legacy-compatibility.md)). Once the floor build passes the stable carrying that retirement: delete the shim (`read-grants.controller.ts` `setComments`, `SetReadGrantCommentsDto`), `readers: []` from `GET /read-grants`, and the tolerant client branches - `canSeeComments !== false` in `PostCard` and `ReelSlide` (keep the hidden-own read-only post's use of `withholdCommentsAndPeople`, which still sets it), the live `chatWithheld` / `withheld` handling in `LiveViewer.svelte`, `lib/live/liveChat.ts` and their tests (`PostCard.commentsWithheld.svelte.test.ts`), then this file and the legacy-compatibility row.
