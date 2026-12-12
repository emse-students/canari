## P2 - the history digest differs while the stores are identical, and 162 history requests arrive in two minutes (owner web log `1.8.3`, 2026-11-27/28)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`: `[HISTORY_STATE] Keys differ for <group> - asked <device> to describe`
appears 96 times, and the exchange it opens ends `[HISTORY_REQ] ... 0 to send, 0 to pull (identical
stores)` 62 times (the first at 2026-11-27 08:28:57, group `59a2d4dc`, with the account's own Tauri
device). Two stores holding the same rows must have the same key. A key that differs for identical
stores is a digest computed over something the diff does not compare (a field, a window bound, an
order), and each one costs a full describe round trip. In the same log, 162 `history_request` frames
arrived in two minutes (2026-11-28 10:05-10:06: 64, then 98).

**Owed:** name the input of the state key that differs while the diff finds nothing (one pair of keys
logged with their inputs settles it), make the key a function of exactly what the diff compares, and
say what drove the 162-frame burst. See
[history-reconciliation](../protocols/history-reconciliation.md).
