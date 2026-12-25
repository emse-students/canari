## P1 - Push payloads: dropping wakeCapable (the iOS envelope wakes are built)

target: 1.12.5

### P1 - push payloads, WP-W3c: the held migration dropping `wakeCapable`

**Reading 2026-12-22 (lead, production, counts): no `push_token` row with `wakeVersion >= 1` and `wakeCapable` false (android 1/true 86, 2/true 77, ios 2/true 65), so step 1 moves no device from a wake to a content push ([row](../legacy-compatibility.md)).** **Step 1 BUILT 2026-12-22 (shipped in 1.12.2): no server reads `wakeCapable` any more, and the `wake: true` shim is gone. Step 2 BUILT 2026-12-25: no server writes it and the entity no longer maps it ([legacy-compatibility](../legacy-compatibility.md)). Left: the held migration itself (`ALTER TABLE push_token DROP COLUMN IF EXISTS "wakeCapable"`, with a `lock_timeout`), in the release AFTER the one carrying step 2 (`1.12.4`), because `1.12.3` still writes the column and a rotation or rollback must never meet a dropped column under a writer; plus its approval line (owner, or the lead under the 2026-11-03 delegation).** Half a day plus its approval line (held migration). Only once both platforms declare version 2: **both do since WP-W5 (2026-12-19)**, but a SHIPPED build must carry each declaration and no shipped server may read `wakeCapable` first (the condition of [content-free-push](../protocols/content-free-push.md#8-rollout-and-old-clients)). Not written by WP-W5.

**Production is already on `push_mode = wake`: the stable carrying `ios: 2` (WP-W5, #5040, read PASS on the iPhone 2026-12-19, [as built](../protocols/content-free-push-wp-w5.md)) turns the wake on for every iPhone at its next registration.**
