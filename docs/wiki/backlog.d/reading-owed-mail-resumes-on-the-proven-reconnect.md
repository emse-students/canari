## Reading owed - the mailbox resumes and the outbox drains when the network returns, with no background cycle

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built by the PR `fix/mail-resume-on-network-return` ([mail client](../mail-client.md#the-network-returns-the-mail-client-follows-the-proven-reconnect-2026-12-07)): `MailClient.followReconnect` follows `connectivity.onReconnect`, not the browser's `online` event.

Reading, on the Mi 9T with the first alpha carrying it: airplane mode on, send one mail (the composer says it is queued, "Hors ligne · 1 mail en attente"), airplane mode off and STAY in the app. The mail must leave within seconds of `[PROMOTE] Network is back`, the log showing `connectivity is proven again: what is owed is replayed`, with no background-to-foreground cycle.
