# Apple refused the notification-filtering entitlement: iOS keeps its current behaviour, nothing is requested again

Owner, 2026-12-31, answering "Accepter et fermer le sujet". Apple refused
`com.apple.developer.usernotifications.filtering` (request 2CQ58MJLYC, submitted by the team's Account
Holder): the capability is "not available for the purposes described". The request covered both the
school mail notices and encrypted-message frames.

**Decided:** accept the refusal and close the subject. iOS keeps its current behaviour, and no new
request is made.

- **Mail, path A is the shipped iOS limit**: a periodic silent push, throttled by the system, and nothing
  after a force-quit. Path B (an alert push filtered by the extension) is ABANDONED
  ([mail-client-transport](../../mail-client-transport.md#path-b---the-notification-filter-abandoned-2026-12-31)).
- **Push stale once decrypted**: on iOS a push already read elsewhere is still shown
  ([content-free-push](../../protocols/content-free-push.md), N1).
- **Campus trend**: on iOS a trend for a post this device already displayed is still shown
  ([engagement](../../engagement.md)).
- **Item 7 of [2026-11-30](../owner-decisions-of-2026-11-30.md) is closed by the refusal** (it asked for the
  entitlement to be requested).

Charter: principle 7 (simplicity) - no workaround stacked on a refused capability; principle 3 is
untouched, the notices are honest, only sometimes redundant.
