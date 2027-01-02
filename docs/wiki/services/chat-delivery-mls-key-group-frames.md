# chat-delivery: a key-group frame is stored once

## Purpose

How a frame fanned out to a key-distribution group (a community or salon) is queued as one
`queued_payload` row plus one thin delivery record per seat. It is not how DMs and group
conversations queue (they keep the ciphertext inline per record).

## Where it lives

| What | Where |
| --- | --- |
| All the logic | `apps/chat-delivery-service/src/utils/queued-payload.ts` |
| Tables | `queued_payload` (`groupId`, `proto`, `createdAt`), `queued_message.payloadId` (nullable, no foreign key, partial index), migration `034_queued_payload.sql` |
| Callers | `enqueueForLiveGroup`, `fetchMessages` in `services/messaging.service.ts`; `fetch-proto` in `controllers/push.controller.ts`; the hourly cleanup in `app.controller.ts` |
| Switch | `QUEUED_PAYLOAD_SHARED_WRITES`, row of `infrastructure/deploy/env-manifest.tsv`, passed by both compose files |

## How it works today

The per-device `queued_message` row stays the DELIVERY RECORD: its `id` is what the device ACKs, what a
push names (`queuedMessageId`) and what the client deduplicates on, and `createdAt` is what the pull
pages on. On a shared fan-out its `proto` is NULL and `payloadId` points at the one payload.

| Step | Function | Guarantee |
| --- | --- | --- |
| Decide | `sharesPayload` | a key-distribution group, at least 2 records, the same `proto` on all, no Welcome |
| Write | `saveWithSharedPayload` | payload and all records in ONE transaction under the `dm_groups` row lock; only while `QUEUED_PAYLOAD_SHARED_WRITES=true` |
| Read | `materializeDeliveries` | the payload is joined in the same statement as the record, `proto` is put back and `payloadId`/`payload` removed, so the pull JSON keeps its shape; paging is SQL `OFFSET`/`LIMIT` ordered by `createdAt` then `q.id` |
| Collect | `collectUnreferencedPayloads` | hourly after the retention delete: `DELETE ... WHERE NOT EXISTS` a record pointing at it |
| End a group | `deleteGroupOwnedRows` | `queued_payload` is in `GROUP_OWNED_TABLES` right after `queued_message` |

A record whose payload is missing is logged `[PAYLOAD][<trace>] MISSING` at ERROR and WITHHELD;
`fetch-proto` answers it as absent. Rows written before migration 034 keep their inline `proto` and
need no backfill. `reportQueueDepth` sizes a shared record by its payload. The admin storage panel
lists `queued_payload` beside `queued_message`.

The switch is read once at boot by `readSharedPayloadWrites`: unset or `false` is OFF, anything else
stops the boot. The manifest row is computed by `render-env.sh` (2027-01-02): dev on, production after the
GAP-4 row passes with the writer on. The compose files fall back to `false`.

## Rules in force

- The readers shipped before the writer (the join is in every stable since 1.5.0). The writer is on for
  dev only; production follows after the GAP-4 row passes with the writer on. The switch is
  `compute_queued_payload_shared_writes`, which a pull request changes (with the expectation in
  `.github/scripts/tests/deploy-env.test.sh`),
  never an operator: an image older than the join would serve a shared record as an empty frame, the
  device would ACK it and the message would be lost. **So a rollback never targets a release before
  1.5.0.** Turning the switch back off is safe: shared records already written are still read.
- A missing payload is withheld, never served empty, because the device would ACK it and delete the only
  evidence of the loss.
- One collector is enough because a payload's reference set only shrinks; a future writer that points a
  new record at an existing payload must take the payload row `FOR SHARE`, because that breaks the
  argument.
- Record deletes never touch a payload, because the hourly pass owns that with one predicate on durable
  state, never on age.
- The migration sets `lock_timeout = '5s'` (`migrations.lock-timeout.spec.ts`), because `ADD COLUMN`
  takes ACCESS EXCLUSIVE on the busiest table and every send would queue behind it; the `payloadId`
  index is partial and `CONCURRENTLY`, with an invalid leftover dropped first.
- Scope is key groups only, because that is where the bytes are; a DM would pay a second row for almost
  nothing.

## How to verify

`queued-payload.spec.ts`, `messaging.send-race.spec.ts` (ON, OFF, bad value refusing the boot),
`messaging.pending-page.spec.ts` (total order of the page), and `queued-payload.integration.spec.ts`
(PostgreSQL, gated on `CHAT_DELIVERY_IT_DATABASE_URL`, run by CI's `test-chat-delivery-integration`).

## See also

[chat-delivery](chat-delivery.md), [dm-vs-community-encryption](../protocols/dm-vs-community-encryption.md).
