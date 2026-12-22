# A repair answer reaches the device that asked, and nobody else

**Purpose**: a repair answer (a seed answer of a community key group) is sent only to the seat that asked for it, so it is never queued for seats with no device behind them. It is fixed by F1 (`v1.2.6`, [channel-encryption section 23](../protocols/channel-encryption.md#23-a-seed-answer-goes-only-to-the-device-that-asked---fixed-2026-10-12)); this page is how it works and what keeps it true.

## Where the recipients are decided - two places, one fact

- **The client names them.** `answerSeedRequest` in `frontend/src/lib/utils/graine/frameHandler.ts` is the only code that sends a `graineBundle` (SESSIONS and HISTORY asks alike; native code only parses the fields), and every page of every answer goes with `addressedKeyMaterial(requester)`, the requester being the request envelope's `sender:senderDeviceId`. With no device on the envelope it sends nothing, never a broadcast.
- **The server narrows.** `MessagingService.sendMessage` resolves the group's live member devices as for every send, then keeps only those `readAddressedDevices` names; a key that names no member adds nothing (`ADDRESSED_NOBODY` warns), and the frame stays out of the shared history stream.

## Rules in force

- **The discriminator is the request itself, not a session**, because the requesting device is the one seat proven to have a device behind it (it just sent the ask). `auth_sessions` answers "does this device hold a refresh token", not "is there a device behind this seat" (many session-less phone seats still hold a push token, and no server fact proves a device was replaced), so filtering by it would use a column for a question it was not written to answer.
- **A seat whose device appears later still repairs**: it asks for itself, and the answer is durable and addressed to it, so it is queued even if it went offline after asking (`messaging.durability.spec.ts`, "is queued for the addressed device ONLY, offline included").
- **No member is left unrepaired**: every member's missing seed is asked by that member.
- **No admitted build broadcasts an answer**: the floor ([legacy-compatibility](../legacy-compatibility.md)) is far past `1.2.6`.

## How to verify

Read the delivery log: `[SEND] ... ADDRESSED group=` lines must read `matched=1 of 1`, with no `ADDRESSED_NOBODY`; and copies per key-group application payload must read 1. The same SQL idea, aggregates only, inside `BEGIN READ ONLY ... ROLLBACK`: group `queued_message` rows of key-group `dm_groups` (`distributionWorkspaceId IS NOT NULL`) by payload hash (`md5(proto)`) over 7 days, counting copies and copies with no `auth_sessions` row for the device.

## What is left, and is NOT this item

Durable broadcasts (seed distributions, commits, messages, mutations) are still queued for every seat, session-less ones included, so those devices hold a share of the queue far larger than their share of seats. Skipping them at fan-out would leave a device that signs in again under the same id with holes in its commits, which is why orphan devices are revoked rather than their rows deleted. That population is watched daily by `[ORPHAN_DEVICES]` and cleaned by hand ([closure decision](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md)).
