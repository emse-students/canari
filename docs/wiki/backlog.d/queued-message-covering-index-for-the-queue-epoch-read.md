## P3 - The queue-epoch read of the commit gate scans a device's whole queue for one group

target: 1.12.4

`queuedFrameEpochsOf` (run inside every member commit's advance transaction since the commit gate refuses a commit that strands the committer's own queue) filters `recipientId`, `deviceId`, `groupId`, `isCommit`, `isWelcome` and is served by the `(recipientId, deviceId)` index, so it walks the device's undelivered rows of EVERY group before the group filter. A device with a long queue across many groups pays that scan on each commit. A covering index on `(recipientId, deviceId, groupId)` is a migration (classify it with `bun infrastructure/local/migration-class.mjs --write`); measure the queue sizes on dev first, and write it only if the read shows. Mechanism: [the gate](../services/chat-delivery-mls-background-welcome.md#the-commit-gate-refuses-a-member-commit-that-strands-the-committers-own-queue-2026-12-24).
