## P2 - Reading owed - A mail row lists its most recent sender first (web, dev)

target: 1.10.0

The row reverses Zimbra's participant list on the assumption that `SearchResponse` `c.e` is OLDEST first (owner's report 2026-12-09, [mail-client](../mail-client.md#a-rows-names-and-faces-owner-2026-12-09)); the order was never measured on Partage. On dev web once a pre-release carries it (the lead, alpha.2): open a mail conversation with 3 or more senders and check the row names the most recent sender first, "moi" last, with that sender's face in front. If it reads oldest first, the assumption is wrong: drop the `reverse()` in `rowParticipants`. Delete this entry when read.
