## P2 - A real two-person group flagged `isGroup: false` cannot be told from a DM by its tree (left from the review of #5363)

target: 1.12.4

After #5363 a DM is confirmed by its MLS tree (this account plus exactly one peer), never by the server's name. What stays: a genuine two-person GROUP that the server flags `isGroup: false` has the same tree as a DM with that person, so it can still be drawn as, and adopt the row of, that DM. The tree cannot carry the difference.

**Fix.** An MLS group-context extension the creator signs, naming the group as a 1:1 (and its two users), read by `directTreeVerdict` next to the tree. Decide the extension's shape with the openmls owner first ([mls-protocol](../protocols/mls-protocol.md)); never edit keys by hand.

**Done when** a two-person group created as a group cannot be confirmed as a DM whatever the server flags, and a test shows it; then delete this entry.
