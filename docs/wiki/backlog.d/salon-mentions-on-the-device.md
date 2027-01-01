## P2 - Salon mentions: decide on the device, so the server no longer sees who is mentioned

target: 1.12.7

In a group the server cannot tell who is mentioned (the phone decides after decrypting); in a salon the sender sends a clear `mentionedUserIds` and the server counts "Mentions". Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 5), after sealed names and nicknames.

**Mechanism decided.** Stop sending `mentionedUserIds` (and stop the server's per-recipient `mentioned` and counter); the device scans the decrypted text for `@[<myUserId>]` as the MLS path does and counts "Mentions" locally, including at catch-up. The `mentions` notification level then works as in groups (`mentionsOnly`, the device decides). `@tous` keeps its server-side vouching, since moderation needs it.

**Done when** no clear mention list reaches the server, a test pins the local count, and an old client's `mentionedUserIds` is accepted and ignored (a legacy entry).
