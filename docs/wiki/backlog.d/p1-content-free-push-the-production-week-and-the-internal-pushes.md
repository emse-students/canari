## P1 - content-free push: the 7-day production measure of `wake` (G6)

target: 1.10.3

_2026-12-14: SPLIT (owner): this entry keeps G6, the 7-day measure, read around 2026-12-22; step 2 (the internal pushes) is [its own entry](p1-content-free-push-step-2-the-internal-pushes.md), `1.10.4`._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [the content-free push entry](push-payloads-carry-nothing-for-google-and-apple.md), so that `1.9.0`
ships on 2026-12-09 with its P1 work done. One part needs a week of production and cannot finish by then:

- **G6, the 7-day measure with the switch on**: `unfetched_pct` of `message/visible` under 1 % over 7
  consecutive days, by the query of G2 (the table and the query are in the parent entry and in
  [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
  It RESTARTS FROM ZERO, counts only days under `wake`, and starts when production's switch is flipped
  back to `wake` (the parent keeps the readings that come before it). Above 1 % the switch goes back to
  `full`. Owner of the reading: the lead, SQL, read-only. **Read around 2026-12-22** (7 days after the switch went on, flipped 2026-12-14 11:32 UTC).

`1.9.0` may finish with production still on `full`. G6 starts only once the switch is on `wake`.
