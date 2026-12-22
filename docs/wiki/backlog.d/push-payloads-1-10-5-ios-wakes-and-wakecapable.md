## P1 - Push payloads: dropping wakeCapable (the iOS envelope wakes are built)

target: 1.12.2

### P1 - push payloads, WP-W3c: the held migration dropping `wakeCapable`

**Reading 2026-12-22 (lead, production, counts): no `push_token` row with `wakeVersion >= 1` and `wakeCapable` false (android 1/true 86, 2/true 77, ios 2/true 65), so step 1 moves no device from a wake to a content push ([row](../legacy-compatibility.md)).** **Step 1 BUILT 2026-12-22 (this change): no server reads `wakeCapable` any more, and the `wake: true` shim is gone ([legacy-compatibility](../legacy-compatibility.md)). Left: the held migration itself, in the NEXT release after the one carrying step 1 (a rotation or rollback must never meet a dropped column under a reader), plus its approval line.** Half a day plus its approval line (held migration). Only once both platforms declare version 2: **both do since WP-W5 (2026-12-19)**, but a SHIPPED build must carry each declaration and no shipped server may read `wakeCapable` first (the condition of [content-free-push](../protocols/content-free-push.md#8-rollout-and-old-clients)). Not written by WP-W5.

**Production is already on `push_mode = wake`: the stable carrying `ios: 2` (WP-W5, #5040, read PASS on the iPhone 2026-12-19, [as built](../protocols/content-free-push-wp-w5.md)) turns the wake on for every iPhone at its next registration.**
