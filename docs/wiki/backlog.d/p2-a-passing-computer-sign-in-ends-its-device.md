## P2 - Reading owed - A passing-computer web sign-in ends its device, so one-off visits stop minting orphans

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's decision of 2026-12-03 ([decisions, item 6](../decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage)),
answering the orphan-device measurement (216 of 233 orphans are browsers). Built: the login box, the
`visitor` session (migration 037, a 12-hour lifetime from the sign-in, a browser-session cookie), the device
retirement written by every ending of the session into the push-ending outbox, chat-delivery's
`visitor-end` route sharing the owner's delete sequence, and the browser's erasure at the sign-out or
the next refused refresh ([visitor-sign-in](../visitor-sign-in.md)). It ships in `1.8.7`; the entry
closes when the reading below is taken and `[ORPHAN_DEVICES]` stops counting new browsers.
