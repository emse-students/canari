## iOS new-mail notices through the notification filter (path B), once Apple grants the entitlement

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-29** ([decisions](../decisions/owner-decisions-of-2026-11-29.md)):
the iPhone's periodic silent push (path A, [lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a))
is replaced, once Apple grants `com.apple.developer.usernotifications.filtering` (the owner is
submitting the request), by an ALERT push with `mutable-content` that the notification service
extension checks the mailbox for, and drops when nothing is new. It reaches a force-quit app and is not
throttled as background work, which path A cannot do.

**Blocked on the entitlement** - nothing is built before Apple's answer. The design, the only copy, is
[path B](../mail-client-transport.md#path-b---the-notification-filter-designed-not-built): the cursor
and the sealed password copy in the App Group container, the Zimbra delta in the extension, the
subscription column (`push_token."mailCheck"`) reused as it is, and the server's round sending an
alert instead of a silent push to a build that declares it.
