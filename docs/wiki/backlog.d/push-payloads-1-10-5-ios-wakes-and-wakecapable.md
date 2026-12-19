## P1 - Push payloads: dropping wakeCapable (the iOS envelope wakes are built)

target: 1.11.3

### P1 - push payloads, WP-W3c: the held migration dropping `wakeCapable`

Half a day plus its approval line (held migration). Only once both platforms declare version 2: **both do since WP-W5 (2026-12-19)**, but a SHIPPED build must carry each declaration and no shipped server may read `wakeCapable` first (the condition of [content-free-push](../protocols/content-free-push.md#8-rollout-and-old-clients)). Not written by WP-W5.

### WP-W5 (iOS envelope wakes) is BUILT, 2026-12-19

The extension and `canari_push.mm` take an `envelopeId` wake, `PUSH_WAKE_DECLARED.ios = 2`, a background launch does not register ([as built](../protocols/content-free-push-wp-w5.md)). Only the iPhone sitting is owed, as [its own reading entry](reading-owed-ios-envelope-wakes-iphone-sitting.md). **Production is already on `push_mode = wake`: the stable carrying `ios: 2` turns the wake on for every iPhone at its next registration, and that reading entry (gate 9) is the guard.**
