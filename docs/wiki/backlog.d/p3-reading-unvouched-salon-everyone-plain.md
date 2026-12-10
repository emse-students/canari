## P3 - Reading owed - a salon `@tous` the server did not vouch for reads as plain text

target: 1.10.1

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Shipped 2026-11-27 (the first nit of the 1.8.2 reviews). On a phone, in a community salon: a member WITHOUT the moderation grant sends a message with a picked `@tous`, and a moderator sends one too. The first reads as the plain word on every device (no accent chip); the second draws the chip. A private conversation keeps its chip. Delete this entry when read.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, in a community salon, with a test account WITHOUT the moderation grant: pick `@tous` from the composer and send.
2. With a moderator test account of the same community: pick `@tous` and send.
3. On the Mi 9T (and the iPhone 12 if available) read both messages. PASS: the first reads as the plain word `@tous` with no accent chip on every device, the second draws the chip.
4. In a private conversation pick `@tous`. PASS: the chip is kept.
