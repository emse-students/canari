## P2 - Reading owed - A Welcome sent again is published once

target: 1.10.1
reading-bucket: G
reading-when: now
reading-fixtures: read-only chat-delivery log
reading-procedure: Count DELIVERY_ALREADY_RAN over the retained window; PASS = non-zero and no "[QUEUE] ... arrived twice - THE SERVER PUBLISHED THE SAME ROW TWICE" for a Welcome on a device enrolled after the stable. If the count is 0, enrol a fresh web seat on dev, re-send a Welcome and read the same two lines there.

_2026-12-11, dev, taken as far as a web seat can ([readings](../device-readings-1-10-1-web.md)): **PARTIAL.** Step 1 (dev): `chat-delivery-service` and `chat-gateway` logs over the retained 24 h hold 0 lines of `DELIVERY_ALREADY_RAN`, `[WELCOME] DUPLICATE` or `arrived twice`. Step 3: with `lose-answer once` armed on `POST /api/mls/welcome` (the answer to the real 201 was lost, the rule fired), a web seat created a group twice (once with a reload of the sender after the loss); each time the client sent no second copy within 40 s, the server logged one `QUEUED ... DONE` per recipient device and no `DUPLICATE`, and the three seats' consoles carried no `arrived twice` line. So the no-double-publish half holds on those seats, and the re-send path itself was not reached; it needs the production count (read-only, the prod agent's) or an overlapping re-send a seat cannot force. Recipient seats were enrolled before the stable, not after.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

**Built (2026-11-25):** a re-send of the same Welcome no longer publishes its still-queued row a
second time. The delivery claims the row in the transaction that publishes it (`deliveryRan`,
migration 058), so a second delivery waits for the first and then only re-arms the deferred push
([mls-protocol](../protocols/mls-protocol.md), "...and delivered once"). The defect was seen on a new
web device (prod `1.7.3`, 2026-11-24): one Welcome row arrived live twice, 160 ms apart. The server
log of that day was gone before it was read, so the trigger (the `[WELCOME] DUPLICATE` path, NOT the
named-frame repeat this entry first blamed) is established from the code.

**The reading that closes it**, on production after the stable that carries migration 058: a
`[WELCOME] ... DELIVERY_ALREADY_RAN` line on chat-delivery confirms the re-send path is real and now
publishes nothing. On a device enrolled after that stable, no `[QUEUE] ... arrived twice - THE SERVER
PUBLISHED THE SAME ROW TWICE` line for a Welcome. A `DELIVERY_ALREADY_RAN` count is enough: read-only
`docker logs ... | grep -c DELIVERY_ALREADY_RAN`.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On production, read-only, count `docker logs <chat-delivery> | grep -c DELIVERY_ALREADY_RAN` over the retained window (migration 058 must be in the running stable).
2. PASS: a nonzero count (the re-send path is real and published nothing) and no `[QUEUE] ... arrived twice - THE SERVER PUBLISHED THE SAME ROW TWICE` line for a Welcome on a device enrolled after that stable.
3. If the count is zero, record that and enroll a fresh web seat on dev, re-sending a Welcome, and read the same two lines there.

_2026-12-11: production read ([readings](../device-readings-1-10-1-prod.md)): `DELIVERY_ALREADY_RAN` is 0 over ~22 h, so the dev half (a fresh web seat re-sending a Welcome, harness bucket C) is what is left._
