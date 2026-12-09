## P3 - offline cold start, the sign-in form "Cet appareil n'a pas encore sa clé" shows for about a second

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07: with the network off, a cold start shows the sign-in form "Cet appareil n'a pas encore sa clé. Tape ton mot de passe." for ~1 s before the at-rest key is read and the app opens normally. The same window is what puts the mail session in `device_locked` ([mail-client](../mail-client.md#a-transport-failure-is-not-an-expired-session-2026-12-07)). Find what draws the form before the at-rest key read settles and draw nothing (or the splash) until it has answered; the form must appear only when the read says there is no key.
