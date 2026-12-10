## P3 - offline, the MAIL-FACE lookups log at ERROR for a state that is expected

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07, network off: `12 sender(s) not looked up (TransportFailureError)` and `FALLBACK to initials ... Gravatar not answered`, both at ERROR level. Offline is expected, so the CLASSIFICATION is wrong, not only the level: a `TransportFailureError` while the app knows it is offline is not a failure of the lookup, and the lookup should not be attempted (or should be answered "deferred") rather than logged and demoted. Do not lower the level blindly (the noise rule: explain it or fix it); make the offline case a decision that logs once at debug, and keep ERROR for a lookup that failed while reachable.
