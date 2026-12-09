## P1 - content-free push: the production week of `wake` (G6) and step 2, the internal pushes

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [the content-free push entry](push-payloads-carry-nothing-for-google-and-apple.md), so that `1.9.0`
ships on 2026-12-09 with its P1 work done. Two parts need a week of production or new design and cannot
finish by then:

- **G6, the 7-day measure with the switch on**: `unfetched_pct` of `message/visible` under 1 % over 7
  consecutive days, by the query of G2 (the table and the query are in the parent entry and in
  [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
  It RESTARTS FROM ZERO, counts only days under `wake`, and starts when production's switch is flipped
  back to `wake` (the parent keeps the readings that come before it). Above 1 % the switch goes back to
  `full`. Owner of the reading: the lead, SQL, read-only.
- **Step 2, the internal pushes** (`sendPushToUser`: salons, social, forms, the call ring): the SERVER half
  is BUILT (WP-W3, 2026-11-07: migration 046 `push_envelope`, `sendPushToUser` stores and wakes,
  `GET /mls/push/wake?envelopeId=`), inert until a client declares `wakeVersion` 2. What remains is the
  client declaration (WP-W4 on Android, then iOS) and the readings that follow it
  ([the parent's list](push-payloads-carry-nothing-for-google-and-apple.md#what-is-left-in-order-with-an-honest-size-re-measured-against-main-on-2026-11-17)).

`1.9.0` may finish with production still on `full`. G6 starts only once the switch is on `wake`.
