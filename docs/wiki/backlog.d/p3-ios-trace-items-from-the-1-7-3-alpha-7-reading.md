## P3 - an iOS trace item from the `1.7.3-alpha.7` iPhone reading: three "Raised" lines for two sends

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

- Three "Raised" log lines for two sends: find which line is the duplicate and whether a banner was posted twice. Needs the iPhone log of that reading (not in the repo); the web/iOS path logs `[NOTIF] Raised for <conv>.` once per constructed notification, so a third line is a third notification (a reaction or mention) or a double raise. Take a fresh iPhone log of two sends before reading code.

_2026-12-13: the second item (the generic banner for a first-seen group while suspended) is closed as decided: [mobile](../frontend/mobile.md#background-mls-decrypt-ladder)._
