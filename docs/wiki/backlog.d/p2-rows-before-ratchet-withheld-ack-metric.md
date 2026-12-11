## Reading owed - rows before ratchet: measure the acks withheld on unstored rows, and the poison rows dropped (review of #3851, 2026-11-19)

target: 1.10.1
reading-bucket: G
reading-also: C
reading-when: now
reading-fixtures: read-only dev and production chat-delivery logs, Mi 9T and a web seat for dev traffic
reading-procedure: Dev: after traffic from the Mi 9T and a web seat read [ROW_HEALTH]; PASS = a reporter and a platform on each line, withheld-ack episodes opened then closed with a count, poison rows named with errorName. Production: count [ROW_HEALTH] episodes over a week by platform and error name, aggregates only; PASS = the rate is readable by a query.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The follow-up the adversarial review of #3851 left once the decrypt half and the ack were built
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-decrypt-half-and-the-ack-2026-11-19)).
Its other half - telling a poison row from a transient write failure - shipped in the same pull
request ([a poison row is dropped](../frontend/modules/chat.md#a-poison-row-is-dropped-not-kept-2026-11-19)).

**A rate, not a log line.** The acks withheld on unstored rows are said once per episode (`[ACK] ...
have rows not stored ...`, then counted), and a dropped poison row says `[DB] POISON ROW` at
ERROR and `logMlsMetric({ kind: 'row_write_poison' })` - but `logMlsMetric` only prints to the local
console, behind `canari_mls_debug`. Neither reaches a place where the RATE against the population can
be read (how many devices, how often, which `errorName`). Route both counts to the server-side metrics
the client already reports (count per episode, platform, error name), so a poison class nobody
predicted - or a transient one that never clears - is found by a query and not by a support ticket.
**Size: half a day.**

**Built 2026-12-02 (#4382)** - `POST mls/row-health` logs `[ROW_HEALTH]` lines for the withheld-ack
episodes (opened, then closed with the count) and for every poison row dropped ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-redelivered-dispatch-the-walks-marks-and-the-rate-2026-12-02)).
**Owed: the reading** - once the alpha serves dev, the dev chat-delivery-service log shows
`[ROW_HEALTH]` lines with a reporter and a platform; a query over a week of production gives the rate.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev: with the alpha serving dev, use the Mi 9T and the web seat for a while and read the dev chat-delivery-service log (read-only) for `[ROW_HEALTH]` lines.
2. PASS: lines are present with a reporter and a platform, the withheld-ack episodes opened then closed with a count, and any dropped poison row named with its `errorName`.
3. Production, read-only, once the stable carries it: count `[ROW_HEALTH]` episodes over a week by platform and error name (aggregates only). PASS: the rate is readable by a query.

_2026-12-11: production read ([readings](../device-readings-1-10-1-prod.md)): the route is mapped, 0 `[ROW_HEALTH]` lines in ~22 h and none on dev yet; open until an episode exists to read._
