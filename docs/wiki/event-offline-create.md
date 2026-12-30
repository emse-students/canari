# Offline event create: one row per member gesture (2026-12-30)

Row 28 of [offline](offline.md) points here. **Decided by the lead, 2026-12-30.**

## The mechanism

- The client queues an event create as `event-create` (`frontend/src/lib/associations/eventCreateWritesOwed.ts`). The device mints the event's UUID when the member saves, and every send carries it as the row id, so a replay is one row by the primary key.
- In the same transaction the server writes a claim in `event_client_ids` (migration 265, held: two triggers that UPDATE and DELETE). It names the owner association and the writer.
- A trigger stamps `deletedAt` on the claim when the event row goes, by ANY path.
- A create under a tombstoned id answers 410 `EVENT_DELETED`; for an event moderation rejected, 410 `EVENT_REJECTED_BY_MODERATION`. Neither brings the event back.
- Another writer or another association under the same id is a 409 `EVENT_ID_TAKEN`.
- A replay returns the stored event and announces nothing twice.
- The claims leave with their association; the account erasure empties `userId` ([register](compliance/register-canari-feed.md)).
- The poster is not owed: it needs the event to exist.
- Every refusal at replay is told in a toast naming the event.

## The deploy window

During a rolling deploy, a social service of the previous image drops `id` and mints its own, so a resend after a lost reply can create a second event. The window closes with the first stable carrying migration 265 ([legacy](legacy-compatibility.md#an-older-social-service-strips-the-offline-event-id-2026-12-30)).
