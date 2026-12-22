## P1 - Push payloads: nothing for Google and Apple, and the production week

target: 1.12.2

### P1 - content-free push: the 7-day production measure of `wake` (G6)

**Wrong:** production has been on `push_mode = wake` since 2026-12-14 11:32 UTC (Android only), and the
switch stays only while `unfetched_pct` of `message/visible` is under 1 % over 7 consecutive days,
counting only days under `wake`
([chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
Above 1 % the switch goes back to `full`. **Read around 2026-12-22**, by the lead, SQL, read-only.

_2026-12-16 (owner: "keep production on `wake` and measure better"; built, `1.11.1`): the 2.65 % /
2.9 % gap cannot yet be attributed - the devices run `1.6.12` to `1.11.0`, and some have notifications
off or never asked, but `push_delivery_daily` has no such key and an envelope is deleted once served.
`push_wake_daily` (chat-delivery migration `065`) counts the `woken` sends and the `wake_fetch` answers
per app version band (`major.minor`) and notification state, read from the same device's `key_package`
row on both sides, aggregate only ([chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
It counts only from the day it is deployed to production, so the attribution starts there and G6's
7 days stay judged on `push_delivery_daily`. THE G6 QUERY, per band and state (it replaces the by-day
query of G2 for the attribution; the day totals stay on G2):_

```sql
SELECT platform, app_version, notification_state,
       SUM(count) FILTER (WHERE outcome = 'woken')                       AS woken,
       SUM(count) FILTER (WHERE outcome IN ('served', 'gone'))          AS answered,
       ROUND(100.0 * (SUM(count) FILTER (WHERE outcome = 'woken')
         - SUM(count) FILTER (WHERE outcome IN ('served', 'gone')))
         / NULLIF(SUM(count) FILTER (WHERE outcome = 'woken'), 0), 2)   AS unfetched_pct
  FROM push_wake_daily
 WHERE platform IN ('android', 'ios') AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 6
 GROUP BY 1, 2, 3 ORDER BY platform, woken DESC;
```

**Read the `platform` rows apart (WP-W5, iOS declares version 2).** G6 is judged on the `android` rows. An iPhone with notifications denied still registers version 2 and is woken but never fetches, so its `woken` without answers would inflate `unfetched_pct` if the platforms were summed; the `ios` row is read on its own, by `notification_state`.

_2026-12-22 (reading by the lead, read-only, ~06:45 UTC): the 1 % rule, read naively, fails: `push_delivery_daily` `message/visible` android, 2026-12-15 to 12-21, 1013 `woken` against 925 `served` (8.7 %); `push_wake_daily` over its 7 days gives 3.1 % (band `1.12`/on 5.28 %, `1.11`/on 1.29 %, the rest 0). But `woken - served` counts as lost the wakes the device reports `foreground` (`WakeDeviceOutcome`, `push-delivery-records.ts`: the app was in front, the frame arrived over the socket and nothing was fetched), which are delivered. Counting them: 2026-12-17 to 12-21, 604 woken, 585 served, 18 foreground, so **1 unfetched (0.17 %), under the threshold**; the two `held` were `recovered`. The gap sits on 2026-12-15 (10) and 2026-12-16 (59), the day `1.11.1` was deployed, before the device reports existed. iOS, first day (2026-12-21, `1.12`): 126 woken, 123 served, read apart. Decision (lead, reversible, charter principle 1 first): production STAYS on `wake`; the measure is `woken - served - foreground` from now on, and G6 concludes on the 7 clean days 2026-12-17 to 2026-12-23, read on 2026-12-24 with the query below plus the `foreground` term._

The `foreground` term is not in `push_wake_daily`; it lives in `push_delivery_daily` under kind `wake_device` (same `code` `message/visible`, the platform of the device's registration), so the corrected day totals are read there:

```sql
SELECT day,
       SUM(count) FILTER (WHERE outcome = 'woken')      AS woken,
       SUM(count) FILTER (WHERE outcome = 'served')     AS served,
       SUM(count) FILTER (WHERE outcome = 'foreground') AS foreground
  FROM push_delivery_daily
 WHERE platform = 'android' AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 6
 GROUP BY 1 ORDER BY 1;
```

_2026-12-15 (interim reading by the lead, read-only, ~16:10 UTC, counts only; NOT concluded): only 1.5 days have passed since the 2026-12-14 11:32 UTC switch, all wakes are android. `message/visible`: 2026-12-14 227 woken, 224 served (1.32 %); 2026-12-15 so far 147 woken, 138 served (6.1 %, the day is incomplete); cumulative 374 woken, 362 served, so **3.2 % unfetched, above the 1 % threshold**. `message/silent`: 762 woken, 736 served, 4 gone. The 7-day window continues to about 2026-12-21; the rule "above 1 % over the week, the switch goes back to `full`" applies at its end. Trending above the threshold ([decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md))._

**Step 2, the internal pushes (`sendPushToUser`: salons, social, forms, the call ring): nothing is left to BUILD** (its own entry was closed 2026-12-19). The server half (WP-W3, migration 046 `push_envelope`, `GET /mls/push/wake?envelopeId=`) is inert until a client declares `wakeVersion` 2. Android declares it (WP-W4, built 2026-12-16; read on the Mi 9T 2026-12-19, its step 6 failure fixed by `HeldFrames.admission` (#5042) and read PASS, [readings](../device-readings-wp-w4-2026-12-19.md), [as built](../protocols/content-free-push-wp-w4.md)) and iOS declares it (WP-W5, shipped in `1.12.0`, [as built](../protocols/content-free-push-wp-w5.md)). What remains is only what depends on G6 above: the production `push_wake_daily` rows under `envelope` once a stable carrying both declarations is installed, and the switch staying on `wake` while `unfetched_pct` holds ([design](../protocols/content-free-push.md)).

### P1 - push payloads carry nothing for Google and Apple (owner, recorded 2026-11-01; decided and built 2026-11-02, switch OFF; raised from P2 on 2026-11-10 by principle 1 of the charter)

Built and in production on `wake`: the switch, the wake send and `GET /api/mls/push/wake`, the
`push_delivery_daily` counters, the live `push.mode` in `/api/version` and the privacy policy, the Android
readings. The mechanism, the switch and its flip and revert are in
[content-free-push](../protocols/content-free-push.md). What is left is the iOS gate below and the G6
window above; the steps behind them are WP-W4 (`1.11.1`), WP-W5 and WP-W3c (`1.11.2`) and WP-W7
(`1.12.1`), each its own entry.

#### Readings owed (the code is verified only by COMPILING, and iOS not even that before a release)

1. **The iOS gate (the owner's, 2026-11-14, for `PUSH_WAKE_DECLARED.ios`):** iPhone 12 on the dev estate
   under `push_mode = wake`, AFTER the iOS notification P1 rows: banners with content, `[NSE_OUTCOME]
   kind=wake outcome=decrypted`, and an own-device read on another device clears the banner (the silent
   wake frame). PASS: all three. Until it passes `PUSH_WAKE_DECLARED.ios` stays false and the switch
   changes nothing for an iPhone (the full push still arrives, read 2026-12-02).
2. **Airplane mode on iOS** (reading 3, owed only once iOS declares the wake): airplane mode right after
   the send arrives shows the "could not be loaded" sentence and `outcome=fallback cause=wake-transport`.
   The Android half passed on the Mi 9T (2026-11-20).
