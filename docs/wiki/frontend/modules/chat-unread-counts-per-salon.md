# Chat unread counts: the per-salon read

What this is / where the code is: `reconcileSalonUnreadFromServer({ only })` in `frontend/src/lib/utils/chat/salonUnread.ts`, `refreshSalonUnreadFor` in `useChannelWorkspaces.svelte.ts`, and `listUnreadCounts(userId, channelId)` in `apps/social-service/src/channels/channel.service.ts`.

Purpose: how a live event that names a salon re-reads that salon's count alone, and how that answer is ordered against the all-salons read. The batch, the merge and the clear gestures are in [chat-unread-counts](chat-unread-counts.md).

## The read

`GET /api/channels/:channelId/unread-count` answers the same shape for one salon, and `reconcileSalonUnreadFromServer({ only })` applies it: only that salon's count, level (`muted`/`mentionsOnly`), activity time and last-message proof move, never another salon's (the batch zeroes every salon it does not name; a one-salon answer must not). The per-salon request never joins the batch on the wire nor offers itself to one, and its `asOf` bounds only its own salon in `communityUnreadUpTo` (`salonAppliedAsOf`), never the account-wide `lastAppliedAsOf`. Callers, enumerated: the community load, the stream coming back and a refused clear read the BATCH (no salon is named, or many); an arrival that could not be opened, and a `channel.unread.cleared` frame whose `cleared` map names exactly one salon, read ONE salon (`refreshSalonUnreadFor`); a frame naming several salons (the usual community clear) is one batch, cheaper than a request each. No TTL, no clock. Tests: `salonUnread.test.ts` ("one salon"), `useChannelWorkspaces.svelte.test.ts` ("which unread read an event asks"). `reconcileSalonUnread` then sets each salon's count to:

## A message that arrives before its seed

A salon granted, or a community joined, a moment ago may not yet hold the key seed of the messages sent right after: the frame cannot be opened, is reported unreadable and is dropped, and the repair's history load never touches `unreadCount`. So the frame states in the clear what the count needs (`senderId`, `silent`); an unopened frame from another member that is not silent calls `onSalonArrivalUncounted` (`mls-client/messagePipeline/channelEventHandler.ts`), which runs `noteUncountedSalonArrival` and asks the server for THAT salon's count (`refreshSalonUnreadForUncountedArrival`, one request to `GET /api/channels/:id/unread-count`, not the batch).

- It is not a local `+1`: a tally of rows nobody can show yet would need its own ledger against a re-delivered frame and the repair's load, and the server's count already is that ledger.
- The request never joins one already on the wire (a per-salon request is always its own), because that one may have been counted before the row existed.
- A burst costs at most two requests PER SALON: the one running, and one more if an arrival came during it (a flag and a loop, one ledger per salon in `uncountedAsks`).

## Ordering, by the server's own clock (review of #5180)

- A per-salon answer never raises the account-wide `lastAppliedAsOf`; its `asOf` is kept per salon (`salonAppliedAsOf`).
- **The community clear** (`communityUnreadUpTo`) is bounded by the OLDEST instant any of its salons' badges speaks for (the newer of the batch `asOf` and the salon's own), then raised to the newest message held. Clearing salon B up to salon A's newer count would clear rows B's badge never counted.
- **An older batch never overwrites a salon** a newer per-salon answer already set: its count, its muted and mentions level and its last-message proof are skipped for that salon, logged.
- **A per-salon answer older than any applied count of its salon** (batch or per-salon) is dropped, logged.
- A per-salon read that matches no held conversation applies nothing and says so.
- Tests: `salonUnread.test.ts` ("one salon (only)", "mixed per-salon and batch answers").
