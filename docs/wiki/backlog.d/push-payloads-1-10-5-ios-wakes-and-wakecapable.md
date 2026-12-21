## P1 - Push payloads: dropping wakeCapable (the iOS envelope wakes are built)

target: 1.12.2

### P1 - push payloads, WP-W3c: the held migration dropping `wakeCapable`

Half a day plus its approval line (held migration). Only once both platforms declare version 2: **both do since WP-W5 (2026-12-19)**, but a SHIPPED build must carry each declaration and no shipped server may read `wakeCapable` first (the condition of [content-free-push](../protocols/content-free-push.md#8-rollout-and-old-clients)). Not written by WP-W5.

**Production is already on `push_mode = wake`: the stable carrying `ios: 2` (WP-W5, #5040, read PASS on the iPhone 2026-12-19, [as built](../protocols/content-free-push-wp-w5.md)) turns the wake on for every iPhone at its next registration.**
