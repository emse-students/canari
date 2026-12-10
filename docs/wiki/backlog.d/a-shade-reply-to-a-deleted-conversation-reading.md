## Reading owed - The Mi 9T reading of a shade reply to a deleted conversation is owed

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built 2026-11-26: a conversation the member deleted is recorded (`deleted_conversations`), and a reply
typed in the notification shade for it is adopted as a failed bubble with Delete in a recreated
`removed` conversation ([mobile](../frontend/mobile.md)), where it used to
stay native for good. Owner decision of 2026-11-22 ([decisions](../decisions/owner-decisions-of-2026-11-22.md), item 7).

**Closing reading.** On the Mi 9T: kill the app, receive a message, type a reply in the shade WITHOUT
sending it from the background (airplane mode), delete the conversation in the app before the page adopts
the line, then return: the conversation is back as "Deleted conversation" with the reply failed and
Delete working. A conversation deleted before this build leaves no mark and its line still waits.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** It needs the app killed and airplane mode, which this lane may not do.
