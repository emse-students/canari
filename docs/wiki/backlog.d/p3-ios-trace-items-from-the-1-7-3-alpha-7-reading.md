## P3 - two iOS trace items from the `1.7.3-alpha.7` iPhone reading

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

- Three "Raised" log lines for two sends: find which line is the duplicate and whether a banner was posted twice.
- A first-seen group while the app is suspended gets the generic fallback banner: say whether a name could be known at that point, and if not, that the generic text is the decided one.
