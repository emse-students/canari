## P1 - content-free push: the production week of `wake` (G6) and step 2, the internal pushes

target: 1.9.1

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
- **Step 2, the internal pushes** (`sendPushToUser`: salons, social, forms, the call ring): they have no
  durable server row to fetch by id, so a wake for them needs one - an envelope table whose rows die
  with the fetch, and a retention answer for a device that never fetches. Designed when step 1 had its
  readings ([the design](push-payloads-carry-nothing-for-google-and-apple.md#the-design-2026-11-02)).
