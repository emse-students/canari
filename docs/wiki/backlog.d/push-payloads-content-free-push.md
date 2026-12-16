## P1 - Push payloads: nothing for Google and Apple, and the production week

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - content-free push: the 7-day production measure of `wake` (G6)


_2026-12-14: SPLIT (owner): this entry keeps G6, the 7-day measure, read around 2026-12-22; step 2 (the internal pushes) is [its own entry](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---content-free-push-step-2-the-internal-pushes-sendpushtouser-salons-social-forms-the-call-ring), `1.11.1`._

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
SELECT app_version, notification_state,
       SUM(count) FILTER (WHERE outcome = 'woken')                       AS woken,
       SUM(count) FILTER (WHERE outcome IN ('served', 'gone'))          AS answered,
       ROUND(100.0 * (SUM(count) FILTER (WHERE outcome = 'woken')
         - SUM(count) FILTER (WHERE outcome IN ('served', 'gone')))
         / NULLIF(SUM(count) FILTER (WHERE outcome = 'woken'), 0), 2)   AS unfetched_pct
  FROM push_wake_daily
 WHERE platform = 'android' AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 6
 GROUP BY 1, 2 ORDER BY woken DESC;
```

_2026-12-15 (interim reading by the lead, read-only, ~16:10 UTC, counts only; NOT concluded): only 1.5 days have passed since the 2026-12-14 11:32 UTC switch, all wakes are android. `message/visible`: 2026-12-14 227 woken, 224 served (1.32 %); 2026-12-15 so far 147 woken, 138 served (6.1 %, the day is incomplete); cumulative 374 woken, 362 served, so **3.2 % unfetched, above the 1 % threshold**. `message/silent`: 762 woken, 736 served, 4 gone. The 7-day window continues to about 2026-12-21; the rule "above 1 % over the week, the switch goes back to `full`" applies at its end. Trending above the threshold ([decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md))._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [the content-free push entry](push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter), so that `1.9.0`
ships on 2026-12-09 with its P1 work done. One part needs a week of production and cannot finish by then:

- **G6, the 7-day measure with the switch on**: `unfetched_pct` of `message/visible` under 1 % over 7
  consecutive days, by the query of G2 (the table and the query are in the parent entry and in
  [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
  It RESTARTS FROM ZERO, counts only days under `wake`, and starts when production's switch is flipped
  back to `wake` (the parent keeps the readings that come before it). Above 1 % the switch goes back to
  `full`. Owner of the reading: the lead, SQL, read-only. **Read around 2026-12-22** (7 days after the switch went on, flipped 2026-12-14 11:32 UTC).

`1.9.0` may finish with production still on `full`. G6 starts only once the switch is on `wake`.

### P1 - push payloads carry nothing for Google and Apple (owner, recorded 2026-11-01; decided and built 2026-11-02, switch OFF; raised from P2 on 2026-11-10 by principle 1 of the charter)


_2026-12-14: SPLIT (owner replan): WP-W4, WP-W5, WP-W3c and WP-W7 (items 4 to 7 of "What is left") are [W4](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---push-payloads-wp-w4-android-envelope-wakes-wakeversion-2) (`1.11.1`), [W5](push-payloads-1-10-5-ios-wakes-and-wakecapable.md#p1---push-payloads-wp-w5-ios-envelope-wakes-in-the-extension-and-canari_pushmm) and [W3c](push-payloads-1-10-5-ios-wakes-and-wakecapable.md#p1---push-payloads-wp-w3c-the-held-migration-dropping-wakecapable) (`1.11.2`) and [W7](push-payloads-w7-retire-the-full-path.md) (`1.12.0`); what stays here, in `1.11.0`, is the readings and the flips (items 1 and 3)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-07: **G6 and step 2 are HANDED OVER** (owner, "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md)) to [their own entry](push-payloads-content-free-push.md#p1---content-free-push-the-7-day-production-measure-of-wake-g6), `1.9.1`: `1.9.0` ships on 2026-12-09 without them. The 1.9.0 push work finishes with production still on `full` if the readings before `wake` are not through; G6 starts only once the switch is on `wake`._

_2026-12-06: **production is on `full`, NOT `wake`, and has been since before 2026-12-05 23:00 UTC.**
Production `/api/version` answers `push.mode: full`, and every `[PUSH_SEND]` in the chat-delivery
logs reads `mode=full` from at least that hour. The revert from `wake` happened by hand between
2026-12-02 and 2026-12-05; nothing recorded who did it or why, because the core-service logs of that
period were lost at the 1.8.7 deploy (the `pushMode full -> wake` WARN line is the only audit a
setting change had). The owner says under `wake` notifications came late or went missing; the one
documented case is the 2026-12-02 Battery Saver fetch failure, fixed by #4398 in 1.8.6. Since this
PR every setting change leaves a row in `platform_config_changes` (core migration 045), so the next
flip or revert is dated and attributed durably ([admin](../frontend/modules/admin.md#settings-history))._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-02: **production `push_mode` flipped `full` -> `wake` by the lead** (owner's yes of 2026-12-01:
"dès la lecture réussie" on both phones). The Mi 9T read the wake on dev; the iPhone read the full push
still arriving under `wake` (`PUSH_WAKE_DECLARED.ios` is false, so the flip changes nothing for iOS).
Read back from `platform_config` and from production `/api/version` (`push.mode: wake`). Fifteen
minutes later: 5 `[PUSH_SEND]` batches, all with a non-zero `mode=wake` count, 9 `[PUSH_WAKE] served`,
no warning or error. Reverting is one `UPDATE` to `full`. What stays open here is the iOS declaration
and step 2 (salon, social and form pushes)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

#### What must pass before `wake` returns (ordered, 2026-12-06)

Production is on `full`. The G1-G6 table below predates the revert: where it says production is on
`wake`, read this list instead. In order, each step owed before the next:

1. ~~Items 4 and 5 of the wake-replay reading~~ **PASS 2026-12-07** on `1.9.0-alpha.7`
   ([reading](../device-verification.md#the-mi-9t-readings-of-2026-12-07-190-alpha7-battery-saver-and-data-saver-hold-a-wake-and-the-next-chance-delivers-it)).
2. (The check on the owner's own phone is considered passed, owner 2026-12-07; the `[PUSH_WAKE] fetch` failure counts of `push_delivery_daily` over the window are still read by the lead, the query of G2.)
3. **Then the 7-day measure: `unfetched_pct` of `message/visible` under 1 %** over 7 consecutive
   days (G6). It RESTARTS FROM ZERO: the days under `wake` before the revert count for nothing.

#### What stands between now and `push_mode = wake` in production (re-measured 2026-11-30)

**The switch.** `platform_config.push_mode` (core migration 018), `full` or `wake`, one row (`id = 1`)
in the shared `auth_db` of each estate; read by chat-delivery on EVERY MLS push that has a
wake-capable destination, never cached, so a change holds from the next push and a revert is
instant. Moved at `/admin/platform` (the push picker) by a global admin, which goes through
`PATCH /api/users/admin/platform` `{"pushMode": "wake"}` and logs `pushMode full -> wake by=<id>` at
WARN in core-service - the audited path; prefer it to SQL. The second lock is per token:
`PUSH_WAKE_DECLARED = {android: true, ios: false}`, so the switch wakes Android only and every
iPhone keeps the full push (the owner's order of 2026-11-02).

**Measured 2026-11-30, read-only** (both estates' `auth_db`): `push_mode = full` on production AND on
dev (dev was set to `wake` only for the S15 sitting and put back). Production `push_token`: 154
Android rows at `wakeVersion = 1` (all registered in the last 30 days - the population the flip
would wake), 6 Android rows at 0 (2 active: an old build, full push), 210 iOS rows at 0;
`push_envelope` empty. Dev: 1 Android row at 1 (the bench Mi 9T), 5 iOS at 0. Dev serves
`1.8.4-alpha.6`; `GET /api/mls/push/wake` answers `403` without the PushSecret (the route is there).

**The gap, in order:**

| # | What | Status | Who |
| --- | --- | --- | --- |
| G1 | WP-W1's gate: readings 1 and 3 on the Mi 9T | **PASSED** at S15 (2026-11-20), but on build `100700106` (`1.7.0`). The Android push path changed a lot since (the outbox and banner chain, communication notifications, push delivery records, `@tous`, #4291's notices) and the wake dispatches through that same `dispatchPush`, so it is **RE-READ on the current alpha** before the lasting dev flip: rows PF0-PF4 below | phones lane (Mi 9T); the lead moves dev's switch for the sitting |
| G2 | **Reading 4 could not be read across a deploy.** Its only evidence was the `[PUSH_SEND] mode=wake` and `[PUSH_WAKE] served` log lines, which reset at every deploy - and a stable deploys every week, the length of the window | **BUILT 2026-11-30** (`fix/push-content-free-switch`): `push_delivery_daily` counts a wake `woken` (on top of `accepted`, code `message/visible`, `message/silent` or `envelope`) and every fetch answer under kind `wake_fetch` (`served`, `served_again`, `gone`); the query is in [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21). No migration (new values in existing varchar columns) | that pull request; read on dev by PF5 |
| G3 | **Reading 5 "in the same change" was impossible as written**: the switch is a database value that moves in a second, the privacy policy a text compiled into the store binary (`frontendDist`) and shipped by a stable a week later, so the two could not move together | **BUILT 2026-11-30**: `/api/version` publishes `push.mode`; the policy's Google paragraph renders the wake sentence only on a LIVE `wake` (absent, unknown or cached reads `full`, the description that never claims less); the register's FCM row describes both values. The flip then needs no text change | that pull request; read on the dev web by PF6 |
| G4 | WP-W1: dev's switch to `wake`, and left there | owed after G1 passes | the lead (feature switches are the lead's, 2026-11-02) |
| G5 | WP-W2: production's switch to `wake` | owed after G1, G4, and once the stable carrying G2 and G3 is DEPLOYED to production (`gh release list`, then `curl -s https://canari-emse.fr/api/version` carries a `push` key). The owner's 2026-11-14 order says "after all the owed readings": read as THIS entry's Android readings (1, 3, PF0-PF6) - reading 2 is iOS and gated separately, reading 4 needs the switch on | the lead |
| G6 | Reading 4, a week of production with the switch on: `unfetched_pct` of `message/visible` under 1 % (Q7) over 7 consecutive days, by the query of G2. Above it the switch goes back to `full` (instant, no release) and the gap is investigated | owed after G5 | the lead (SQL, read-only) |
| G7 | "Every unfetched wake explained by a typed stage" (Q7's first half) is NOT measurable from the server: the stages (`transport`, `deadline-*`, `http-*`) are logged on the device only. The server bounds it from above (`unfetched` = never delivered, never fetched, or failed on the device). Taken as an upper bound | **BUILT 2026-12-15** (`fix/android-wake-fetch-durable`): the device reports counts (`received`, `foreground`, `held`, `failed`, `recovered`) in a header of its next wake fetch, and the server counts them under kind `wake_device`; how G6 reads the three causes is in [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21). The handler already held a wake whose fetch got no answer and replayed it on a connected network (2026-12-03): that part needed no new code | that pull request; read by the reading below |

**The flip, when G1-G5 hold** (production; the same on dev with `dev.canari-emse.fr`):

1. `/admin/platform` on the estate, signed in as a global admin, push picker -> `wake`, save; or the
   API with that admin's bearer token:
   `curl -X PATCH https://canari-emse.fr/api/users/admin/platform -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"pushMode":"wake"}'`.
2. Read it back from the source chat-delivery reads: `SELECT push_mode FROM platform_config` in the
   estate's `postgres` container (selected by its compose label, [databases](../infrastructure/databases.md#reaching-it-from-a-workstation)),
   and `curl -s https://canari-emse.fr/api/version | jq .push` -> `{"mode":"wake"}`.
3. Within the hour: the chat-delivery log shows `[PUSH_SEND] ... mode=wake:N` batches and
   `[PUSH_WAKE] served` lines; `push_delivery_daily` shows `woken` and `wake_fetch` rows.
4. Revert at any sign of loss: the same gesture with `full`. Nothing is migrated; a device woken
   before the revert has already fetched, or shows the honest "could not be loaded" notice.

#### The reading script for the phones lane (PF0-PF6, Mi 9T on dev, 2026-11-30)

Preconditions: the Mi 9T on the latest `1.8.4` alpha (Canari Dev), signed in as `alpha`; a web
seat as `beta` on dev; `adb logcat -c` before each row. **The lead sets dev's `push_mode` to `wake`
for the sitting** (step 1 of the flip above, on `dev.canari-emse.fr`) and reads it back; at the end
it is either left at `wake` (G4, if PF0-PF4 PASS) or put back to `full`. Server lines are read with
`docker logs` on dev's `chat-delivery` container (compose project `canari-dev`).

| Row | Steps | Expected on the Mi (`adb logcat -s CanariFCM`) | Expected on the server |
| --- | --- | --- | --- |
| PF0 | Before anything: `SELECT "wakeVersion", "wakeCapable" FROM push_token WHERE platform = 'android'` on dev | - | the Mi's row reads `1`, `t` (else open the app once: it re-registers) |
| PF1 | Mi: app backgrounded then killed (`adb shell am kill <package>`). `beta` sends a 1:1 text to `alpha` | a banner with the sender and the TEXT; `onMessageReceived type=wake`, `[PUSH_WAKE] fetched queued=<id> type=message silent=false -> dispatched as the full push`, then `decryptProto: success` | `[PUSH_SEND][...] FCM sent batch pushed=1 of 1 offline device(s) mode=wake:1`, then `[PUSH_WAKE] served queued=<same id> ... silent=false welcome=false` |
| PF2 | Same, a group text | a banner titled with the group name and the sender, with the text; the same three log lines | the same two lines |
| PF3 | Same, a salon text in a community `alpha` belongs to | the banner as today; NO `type=wake` for the salon push itself (a silent MLS seed frame may arrive as `type=wake` with `silent=true`: the step-1 wake, expected) | `[SOCIAL_PUSH] sent ... platform=android mode=full kind=channel` - salons stay full until WP-W4 |
| PF4 | Airplane mode ON within about 1 s of the send (S15 needed 4 attempts; a miss is rig timing, not a FAIL) | the notification "Un message n'a pas pu être chargé. Ouvrez Canari pour le lire." (id 9995); `[PUSH_WAKE] fetch FAILED queued=... stage=transport ... drawn as not loaded`, `not-loaded notification posted notifId=9995`; airplane off and opening the app shows the message and clears the notice | a `mode=wake:1` send with NO `served` for that id |
| PF5 | Only once G2 is on dev: after PF1-PF4, the reading-4 query of [chat-delivery](../services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21) on dev | - | today's `android` / `message/visible` row: `woken` = the sitting's visible wakes, `served` = PF1 + PF2, `unfetched` >= 1 (PF4); PF3's seed under `message/silent` |
| PF6 | Only once G3 is on dev: `https://dev.canari-emse.fr/legal/privacy`, section 4, with dev at `wake`, then at `full` (reload after each) | - | at `wake`: the Google sentence "... n'est qu'un signal de réveil ..."; at `full`: "... le message chiffré, et **en clair** le nom de l'expéditeur ..." |

PASS for G1 = PF0-PF4 PASS. PF5 and PF6 read the code of G2 and G3, and the web lane may take them.

**Read 2026-12-01 (`1.8.5-alpha.3`, build `100800503`, the Mi 9T on dev, [sitting](../device-verification.md#the-phone-readings-of-2026-12-01-night-185-alpha3-the-content-free-wake-on-the-mi-9t-the-mail-cold-start-the-killed-app-rust-half)): PF0, PF1, PF2, PF4, PF5 and PF6 PASS; PF3 NOT TAKEN.** Dev's `push_mode` was set to `wake` for the sitting by SQL on dev's `platform_config` (production untouched) and **left at `wake`** (the lead's G4 call; `GET /api/version` reads `push.mode = wake`; a revert is one UPDATE). The Mi 9T's row: `wakeVersion = 1`, `wakeCapable = t` (PF0). The phone's process had to be dead: the mail watch's foreground service keeps it alive, and with a live socket the server counts the device ONLINE and sends no push at all (`pushed=0 of 12 offline device(s)`); `am crash` ended it (the service restarts a process with no WebView, which is the killed-app state).

| Row | What was read |
| --- | --- |
| PF1, a 1:1 text | server `FCM sent batch pushed=1 of 4 offline device(s) mode=wake:1`, then `[PUSH_WAKE] served queued=<id> silent=false welcome=false`; phone `onMessageReceived: type=wake`, `[PUSH_WAKE] fetched ... type=message silent=false -> dispatched as the full push`, `decryptProto: success`, `[PUSH_SHOW] outcome=posted`; the banner's title is the sender (a test account). The first wake of the sitting, `welcome=true silent=true` (the new DM's Welcome), joined the group in the background (`[BG_JOIN] joined group via Welcome`) |
| PF2, a group text | the same three lines on the group; `showMessageNotification: shape groupConversation=true titled=true declaredGroup=true` |
| PF3 | **NOT TAKEN**: the Mi 9T's account belongs to no community with a second sender on the bench; it needs a salon and a sender seat |
| PF4, airplane mode within the push | a phone-side trigger (`logcat -e "onMessageReceived: type=wake" -m 1`, then `cmd connectivity airplane-mode enable`; a trigger started from the workstation over ssh was 4 s too late) cut the radio right after the wake arrived: `[PUSH_WAKE] no response (phase=connecting): ConnectException`, `fetch FAILED ... stage=transport ... drawn as not loaded`, `not-loaded notification posted notifId=9995` (title "Canari"); airplane off and the app opened: notification 9995 gone from the shade and the message in its conversation |
| PF5, the query of reading 4 on dev | `android` / `message/visible`: woken 6, served 3, unfetched 3 (PF4's one, plus two wakes delivered late while the app was in front, drawn `suppressed-foreground-wake`: "the WebSocket delivers"); `message/silent`: woken 2, served 2 (the two Welcomes) |
| PF6, the privacy page on dev | at `wake`: "... cette notification n'est qu'un signal de reveil : un identifiant aleatoire qui ne designe ni une personne ni une conversation ..."; at `full` (set for the read, then back to `wake`, `/api/version` read each time): no wake sentence, the Google paragraph reads "Google recoit le jeton de l'appareil et la notification elle-meme : le message chiffre ..." |

G1 holds for PF0-PF2 and PF4 on the current alpha; PF3 (a salon stays full) is the one row left of it, and it reads the server's `[SOCIAL_PUSH] ... mode=full kind=channel` line.

**Owner, 2026-11-17: the whole content-free push chantier goes AFTER `1.7.0`.** Only WP-W6 (the
ring-end push without `groupId`, #3779) ships in `1.7.0`; its reading stays at `1.7.0`
(read PASS on both phones on `1.7.0-alpha.10`, [readings](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha10-both-phones-and-the-rig)).
Everything listed under "What is left" below is planned from `1.7.1`.

Recorded from the owner's sovereignty philosophy ([durable-rules](../durable-rules.md#product-philosophy---sovereignty)).
Owner, 2026-11-02: build it, behind a SERVER-SIDE switch that is OFF by default, deterministic like
`calls_mode` - no timer, no fallback.

- **Before**: FCM and APNs see, per MLS frame, the conversation id, the sender id, the sender and
  group names on a visible frame, the conversation kind, the frame kind, the notification level and
  the inline ciphertext. Salon, social and call pushes (`sendPushToUser`) carry their own titles. The
  message content was already E2E. Source: [register-of-processing](../compliance/register-of-processing.md) section 8.
- **Goal**: a content-free wake-up push. The device fetches the rest from our server and decrypts it
  locally, as Signal does. Google and Apple then learn only "this device got a notification at this
  time", plus the one bit the platform itself needs (below).
- **APNs cannot be replaced on iOS** (only Apple can wake an iOS app). **Android beyond FCM**
  (UnifiedPush with a self-hosted distributor, or a persistent connection) is a separate question:
  ntfy would be an install on the DSI host, so their written agreement first; not part of this.

**Priority raised, 2026-11-10.** Principle 1 of [Nos principes](../../principes.md) says even Canari
cannot read your messages and that data is kept to a minimum; a push that hands Google and Apple the
sender, the group name and the plaintext opening of comments and posts is the largest leak left
against it. This chantier now ranks with the other principle-1 debts, and with
[encrypting the names](../protocols/sealed-names.md), which it closes
for the push path. The steps and gates below are unchanged; what changes is their place in the queue.

#### The whole design (2026-11-04) - what step 1 leaves, on its own page

Owner, 2026-11-04: design the rest first. **[content-free-push](../protocols/content-free-push.md)**
measures every push type from the code (step 1 covers the MLS frames only: salons, social and bell
pushes - which carry the plaintext opening of comments and posts - reactions, join asks, the
welcome-request-pending wake and call rings still leave in full) and designs step 2 (a push envelope
in chat-delivery, re-served to its device until the app opens, the token goes or a cap evicts it, with
the iOS thread and sound carried in the answer), the platform mechanics, the failure contract, calls, several accounts on one device,
rollout by a `wakeVersion`, the server cost to measure, and WP-W1..W7 with their gates. **The owner
decided its three non-reversible questions on 2026-11-04**
([section 11](../protocols/content-free-push.md#not-reversible---decided-by-the-owner-2026-11-04)):
no filtering-entitlement request to Apple; the call ring stays as it is and only `call_ring_end`
drops `groupId`; the full-payload path is retired by raising `minClientVersion` once the devices still
on it are few ([the measure](../protocols/content-free-push.md#81-when-few-is-reached---the-measure-that-retires-the-full-path)).

#### The design (2026-11-02)

**Scope of step 1: the MLS frames** - every push `sendFcmForQueued` sends (messages, Welcomes,
commits, read receipts, own-device copies, Graine seeds). That is where the names and the
conversation graph were. **Step 2, not built: the internal pushes** (`sendPushToUser`: salons, social,
forms, the call ring). They have no durable server row to fetch by id, so a wake for them needs one
(an envelope table whose rows die with the fetch, and a retention answer for a device that never
fetches) - designed when step 1 has its readings.

**1. Two locks, ANDed, both deterministic.**

- `platform_config.push_mode` (core-service migration 018, edited at `/admin/platform`): `full`
  (the default - today's payloads) or `wake`. Read by chat-delivery-service on every MLS push that
  has a capable destination, never cached (`utils/push-mode.ts`, the twin of `calls-mode.ts`). An
  unreadable switch throws and that device's push is not sent - logged at error by the fan-out; the
  frame stays queued and is delivered at the next open. An absent row reads as `full` - not a
  guess: the value the row is CREATED with (the column default, core's `DEFAULT_ROW`), so the switch
  was never moved - and is accused at error ONCE PER PROCESS (`[PUSH_MODE]`), never once per push.
- `push_token.wakeCapable` (chat-delivery migration 045): the REGISTRATION says whether the binary
  understands a wake frame. Written on EVERY `POST /mls/push/register`, `false` when the body does not
  say `wake: true` - so an old build, and a downgrade, are never sent a frame they would drop. The
  web bundle is compiled into the store binary (`frontendDist`), so the TS that registers is always
  the same build as the native code that receives; `PUSH_WAKE_DECLARED` in `features.ts` says it,
  PER PLATFORM (`android: true`, `ios: false` - the owner's order, below).
  `registerPushToken` skips only within one process (sessionStorage), so an upgraded app writes the
  flag at its first start.

Wake is sent to a token only when `push_mode = wake` AND `wakeCapable`. Neither is a fallback for
the other: a `full` frame to an old build is the old build's contract, not a degraded path.

**2. What the wake push carries** (`buildWakeDataFields`, `buildWakeApnsRequest` in `push-payload.ts`):

| Field | Why it must travel |
| --- | --- |
| `type: 'wake'` | the discriminator every native dispatcher branches on |
| `queuedMessageId` | an opaque random UUID naming the device's own queued row - the fetch key. It names nobody and no conversation |
| `silent` | **the one bit the platform needs**: on iOS a silent frame MUST be `content-available` / `apns-push-type: background` and a visible one an alert, so Apple sees it anyway; on Android it decides whether a fetch failure owes a notification |
| `notifLevel: 'mentions'` | only on a visible frame of a conversation the recipient keeps at `mentions` (same key, same rule as the full map). A failed fetch cannot know whether the frame mentions them, so Android posts its failure notification SILENTLY - the bit Apple already reads as `passive` below. It names no conversation and no person |

**Removed from what Google and Apple see**: `groupId`, `senderId`, `senderName`, `groupName`,
`isGroup`, `isKeyDistribution`, `isWelcome`, `createdAt`, `proto`, and on iOS the
`thread-id` (the conversation id) and the sender-name title - the alert reads `Canari` / the localized
`Nouveau message`. **Kept on iOS, knowingly**: `interruption-level: passive` on a `mentions`
conversation's frame. It says "a quiet frame", not who or where, and without it a non-mention would
ring whenever the extension does not run.

**3. How each platform fetches.** `GET /api/mls/push/wake?messageId=&userId=&deviceId=&silent=`,
behind **`PushSecretGuard` then `PushSecretThrottlerGuard`**, like the key-group push routes: the
guard reads a GET's ids from its QUERY (never a merge with a body), and the throttler counts per
user, `WAKE_FETCH_LIMIT_PER_MINUTE = 600` - twice the 300 visible notifications a minute Android
posts at most per app (`MAX_PACKAGE_ENQUEUE_RATE` = 5/s), the other half for silent frames. The
secret is the one the app mirrors to the extension's App Group and to Android's Keystore and
`pending_push_secret.txt`; userId and deviceId are the device's own, read from its push context,
never from the push. A `messageId` that is not a uuid is a `400` before Postgres sees it. It
answers one of two typed bodies:

- `{status: 'frame', fields}` - EXACTLY the data map the full push would have carried
  (`buildPushDataFields`, one implementation), computed at fetch time by `describeQueuedFrame` - the
  same function the send path calls, in its `fetch` stage, which repeats none of the decision lines
  the send already logged - with the ciphertext always inline, read as `proto ?? content` exactly as
  the full push and `fetch-proto` read it, a legacy `content` row accused alike (no 4 KB budget on
  our own TLS; a Welcome still fetches its bundle through `fetch-proto`, which carries the ratchet
  tree).
- `{status: 'gone'}` - the row is not there: the app drained or ACKed it since. **An answer, not a
  failure**: nothing new is drawn on Android; the iOS extension, which cannot withhold an alert,
  makes it passive and says the message was already received.

Each native dispatcher then runs the fetched map through the path a full push takes - **no second
handler**: Android `onMessageReceived` -> `dispatchPush(fields)`; the iOS extension's `didReceive`
switch, re-entered with the fetched `userInfo`; the iOS app's `CanariHandleBackgroundFrame` for a
silent frame (its own-device dismissal needs `senderId`).

**4. When the fetch fails** (no push context, no secret, transport error, a non-200, a body that is
neither shape): **logged at error, tagged `[PUSH_WAKE]`, with the stage and the status**, and never
drawn as the generic text:

- Android, visible frame: a notification that SAYS the message could not be loaded and asks to open
  Canari (`notif_wake_unavailable`), on the messages channel, under ONE id for every failure
  (`WAKE_UNAVAILABLE_NOTIF_ID`: a burst is one notification, alerting once), and SILENT when the
  wake said `notifLevel: mentions`. Silent frame: the error line only - the
  frame stays queued and the next open drains it.
- iOS extension: the body becomes `notif.wake.unavailable` (same sentence), and the run's
  `[NSE_OUTCOME]` record is `fallback` with cause `wake-<stage>`, the stage that failed as a
  LETTER-ONLY token so it survives `is_code_token` (`wake-no-push-context`, `wake-no-id`,
  `wake-no-push-secret`, `wake-transport`, `wake-http-forbidden` / `-unauthorized` / `-throttled` /
  `-not-found` / `-bad-request` / `-server-error` / `-other`, `wake-unreadable-body`,
  `wake-frame-without-fields`, `wake-frame-without-type`, `wake-frame-is-a-wake`,
  `wake-unknown-status`), `kind=wake`. A FETCHED frame re-kinds the run (`Trace.rekind`) before it
  is dispatched, so `[NSE_OUTCOME]` keeps its `message` / `channel` split under wake mode. A `gone` answer is `server-content`, cause-free.
- iOS app, silent frame: the error line, no action (the dismissal it would have done is the one
  thing lost, and the next activation clears every conversation's notifications anyway).

No retry: one request. On iOS it is bounded by the transport's own timeout (5 s, as `fetch-proto`);
on Android a wake is bounded FROM ITS ARRIVAL: `WAKE_FETCH_DEADLINE_MS` = 20 s covers the wait for a
fetch thread, the DNS lookup (which `connectTimeout` does not cover), the connect and the last byte
(which `readTimeout`, per read, does not bound). Its ticket's deadline is scheduled when the push
arrives and settles the ticket as not loaded, logged at ERROR, whatever the fetch is doing - queued,
running or stuck. The fetch itself has a budget STRICTLY SHORTER, 18 s from the same arrival (none
left: not started), so it normally gives up first and settles its own ticket as
`stage=deadline-<phase>` (`connecting`, `awaiting-response`, `reading-body`, `queued`): ONE accusing
line per timeout, the fetch's or, if the fetch never got a thread, the deadline's. A failure that
comes back after its ticket was settled is ignored at debug; a real answer that does is dropped with
a warning. Both clocks are one: `System.nanoTime`, the scheduler's own, which stops in deep sleep -
so the 20 s are counted in AWAKE time. A running fetch holds a wake lock (its remaining budget plus
10 s), so the CPU stays awake while it runs; with nothing holding one, a deep sleep pauses the
deadline and the work alike and releases nothing early. If the deadline cannot even be scheduled,
the ticket is settled as not loaded at once. Every client asks
with caching off (`useCaches = false`, `reloadIgnoringLocalCacheData`), and the server answers
`Cache-Control: no-store`.

**On Android the fetch is OFF the MLS lane, and EVERY push reaches the lane in ARRIVAL order.** The
lane is the single writer of `mls.bin`, and its order is load-bearing: a key-group Welcome must be
joined before the salon push sealed on that group is opened (NOTIF-21), a commit applied before the
message sealed after it. A wake reaches the lane only once its fetch returns, so ordering the wakes
among themselves is not enough - a FULL `channel` push arriving after a Welcome sent as a wake would
overtake it. So every push bound for the lane takes a `WakeOrder` ticket on arrival: a full push's
is completed at once (`WakeOrder.inOrder`, inside `runSerializedWithWakeLock`), a wake's when its
fetch returns, and the lane is handed work only in ticket order. Work queued ON the lane (a frame
re-queued behind its Welcome) or from inside a release (the fetched frame's own dispatch) is
already in its turn and goes straight to the lane. New work a lane task spawns (a key-group join
queued behind its banner) takes a ticket like an arrival - the lane never waits on the order, a
ticket that cannot run yet is stored and run by the settlement that releases it - and only the
re-queue of the SAME frame behind its Welcome goes straight back. `WELCOMES_ON_LANE` is counted
right before the Welcome's task is handed to the lane, so it still means "on the lane" - and BY
CONSTRUCTION within a batch: every action released by one settlement runs (and counts) before any
of their tasks is handed to the lane (`WakeOrder.handOff`), so a frame released in the same batch
as its Welcome cannot run before the Welcome is counted. The lane task takes its wake lock inside
its `try`, so a wake lock that cannot be taken never skips the `finally` that releases the count.

**The bound, by construction, in awake time**: every wake ticket is settled at most 20 s after it
ARRIVED, so a push - wake or full - is handed to the lane at most 20 s after the latest wake ahead of
it arrived,
never "N stalled wakes times the fetch timeout" (four fetch threads, any queue length). The ticket
is also settled by the fetch's `finally`, or by the arrival thread if the fetch could not be
scheduled; an action that throws does not strand the ones behind it (`WakeOrderTest`, with the
clock as a recorder fired by hand, so no test asserts a wall clock).

The one "could not be loaded" notification is cancelled by id when the app comes to the foreground
(`retireTakenOverNotifications`), and is not counted as an unread conversation. Its id, 9995, sits
with every other fixed notification id in `FixedNotifIds`, which the conversation-id counter
(`getStableNotifId`, from 1000, only growing) now steps over, so no conversation can be handed it.
The server writes `[PUSH_WAKE] served|gone` per fetch, so **sends with `mode=wake` minus fetches
served** is the population of wakes no device acted on - the one rate that says whether the switch
can stay on.

#### How it interlocks with the P1 iOS-notifications entry

The P1 iOS-notifications entry (withdrawn from the backlog by the owner on 2026-11-03, unreviewed for too long) was measuring
whether the extension RUNS and decrypts on the bench and on a user's phone (`[NSE_OUTCOME]`,
`peakMB`, killed vs fallback). The wake mode makes the extension the ONLY source of content on iOS:
the server's alert no longer even names the sender, and a tap on a banner the extension did not
rewrite opens the app at the list (no `groupId` in clear for `CanariTapDeepLink`). So:

- **The owner's order (2026-11-02): ON on dev once the Mi 9T reading (row 1 below) passes, then ON
  in production FOR ANDROID ONLY until the P1 is closed.** "Android only" is not a server branch on
  the platform: it is the second lock. **An iOS build does not declare `wakeCapable`**
  (`PUSH_WAKE_DECLARED.ios` is false) until that entry is closed, so `push_mode = wake` wakes
  Android devices and every iPhone keeps the full push. Turning iOS on earlier would hide the P1
  measurement behind a second cause; turning it on is one constant and a store build.
- The wake path adds one fetch BEFORE the decrypt: its own `[NSE_OUTCOME]` stage is `wake-fetch`, so
  a kill or an expiry during it is attributed to it, not to the decrypt. The outcome log's contract
  (`commands/nse_outcomes.rs`, `nseOutcomes.ts`) is unchanged: `kind=wake` and the two new causes are
  code tokens it already accepts; the new stage is added to both stage lists.

#### Where it stands (2026-11-02)

- Server half: #2915 (the switch, the capability column, the wake send, `GET /mls/push/wake`).
- Client half: the stacked draft after it (Android `onWakePush` + `WakeAnswer`, the iOS extension's
  `handleWake`, the iOS app's `CanariHandleWakeBackgroundFrame`, `PUSH_WAKE_DECLARED[platform]`
  sent as `wake` - `true` on Android, `false` on iOS until its P1 closes).
- **What is verified, and how**: the server by its jest suites; Android by compiling the app
  (`:app:compileArmDebugKotlin`) and the JVM `WakeAnswerTest`; the TS by vitest
  (`pushWakeCompiled.test.ts` reads the three native receivers as text). **The Swift and the
  Objective-C++ are not compiled by any pull-request job** - only a release's `ios.yml` builds them -
  and nothing native has RUN. The switch stays `full` until the readings below.
- **2026-11-07 - step 2's server half (WP-W3) built, behind the same switch**: chat-delivery migration
  046 (`push_envelope`, and `push_token.wakeVersion`, which REPLACES `wakeCapable` as the capability
  the server reads: MLS wake at `>= 1`, envelope wake at `>= 2`; no backfill), `sendPushToUser` storing
  and waking, `GET /mls/push/wake?envelopeId=`, and a `presentation` on both answers. Inert until a
  client declares version 2 (WP-W4: no client does yet). Old clients: unchanged - a step-1 build's
  `wake: true` is read as version 1, so its MLS frames are woken exactly as before once its app starts
  after the deploy (full pushes until then), and its salon and social pushes stay full. What was built
  and what was revised against the design (one table, no backfill): [content-free-push section
  3.2](../protocols/content-free-push.md#32-everything-sent-through-sendpushtouser---no-durable-row-exists-so-one-is-written).
  Owed: the device row [CFP-W3](../device-verification.md#cfp-w3-the-step-1-wake-still-wakes-after-migration-046---owed-on-the-mi-9t-on-dev)
  and section 9's production volume counts; next is WP-W4 (Android).

- **2026-11-17 - WP-W6 built** (no switch needed): `call_ring_end` no longer carries `groupId`;
  every shipped receiver already found the ring by `callId` alone
  ([section 6](../protocols/content-free-push.md#6-calls---the-ring-stays-immediate)). Its phone
  reading was read PASS on both phones on `1.7.0-alpha.10` ([readings](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha10-both-phones-and-the-rig)).

#### What is left, in order, with an honest size (re-measured against `main` on 2026-11-17)

Premise re-measured: step 1 (MLS frames) and WP-W3 (the envelope's server half) are on `main`,
switch `push_mode` OFF on both estates as far as the code says; `PUSH_WAKE_DECLARED` is still
`{android: true, ios: false}` (a boolean - version 1 on the wire); WP-W3b, W4, W5, W3c and W7 are
not started. The owner's order of 2026-11-14
([decisions](../decisions/owner-decisions-of-2026-11-14.md#content-free-push---the-order-answers-of-the-afternoon))
puts the readings before WP-W4 and before any lasting flip.

1. **Readings 1 and 3 + the device row CFP-W3** - one Mi 9T sitting on dev with `push_mode = wake`
   for the sitting (about 1 hour).
2. ~~**WP-W3b**~~ - **BUILT 2026-11-21, switch OFF**: the welcome-request-pending push is a silent
   envelope wake for a `wakeVersion >= 2` token, server only, inert until a version-2 client
   ([as built](../protocols/content-free-push.md#2-the-target)). Its Mi 9T reading (a new device's
   admission still wakes a closed member's phone) is read with WP-W4's sitting, the first build that
   declares version 2. **Also decided 2026-11-21 under the owner's delegation, reversible (principle
   1): the push is never sent to an iPhone** - iOS does not act on it, so it only handed Apple the
   group and the requester ([why](../protocols/content-free-push.md#2-the-target)).
3. **WP-W1, then WP-W2** - the flips, Android; WP-W2 then needs reading 4 over **a week** of
   production and reading 5 (register + privacy policy) in the same change.
4. **WP-W4** - **BUILT 2026-12-16** (Mi 9T sitting owed, in [its entry](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---push-payloads-wp-w4-android-envelope-wakes-wakeversion-2)): Android envelope wakes, `wakeVersion: 2` (3 to 5 days, then a Mi 9T sitting). **Owed by
   WP-W4 before any version-2 token exists with the switch on, or a woken member's phone admits no
   one** (WP-W3b's envelope reaches only that path): `onWakePush` handles `envelopeId`, fetches the
   envelope and routes the `push` answer into `dispatchPush`; the `welcome_request_pending` branch
   (`processWelcomeRequestBackground`, a full background admission) runs from that wake path in its
   `WakeOrder` turn, pinned in `WakeAnswerTest`; `PUSH_WAKE_DECLARED.android = 2`.
5. **The iPhone 12 wake reading** (the owner's gate for `PUSH_WAKE_DECLARED.ios`, 2026-11-14) and
   **WP-W5** - iOS envelope wakes in the extension and `canari_push.mm` (1 to 2 weeks: Swift and
   ObjC++ checked only by the compile-only iOS job, then an iPhone sitting).
6. **WP-W3c** - the held migration dropping `wakeCapable` (half a day + its approval line).
7. **WP-W7** - retire the full path once section 8.1's two measures hold (7 consecutive days at
   least, after both platforms ship version 2): calendar weeks, not work days.

This is why the owner moved the entry after `1.7.0` (2026-11-17): steps 3 and 7 are measurement
windows counted in days of production.

#### Readings owed (the code is verified only by COMPILING, and iOS not even that before a release)

_2026-11-21: WP-W3b built (item 2 of "What is left"); it adds no reading before WP-W4, since no
client declares version 2. With the switch on on dev, the step-1 readings 1 and 3 are unchanged; a
re-read on the Mi 9T confirms only that a `wakeVersion = 1` device still receives the full
`welcome_request_pending` (`[WELCOME_REQ] ... mode=full`)._

_2026-11-20, sitting [S15](../device-verification.md#the-readings-of-2026-11-20-s15-171-alpha7-content-free-push-on-the-mi-9t-the-miconnect-terms-stage-the-admission-card-not-reached): **readings 1 and 3 PASSED on the Mi 9T** (`1.7.0` build `100700106`, dev `1.7.1-alpha.7`): the 1:1 and group banners with text, `[PUSH_WAKE] fetched` before the decrypt, `mode=wake` sends each with one `served`, the salon `mode=full`; and with airplane mode right after a send, `fetch FAILED stage=transport` and the not-loaded notification (id 9995). The Mi row reads `wakeVersion = 1` and `push_envelope` holds 0 rows. Readings 2 (iPhone) and 4 (a production week) stay owed._

1. Dev estate, `push_mode = wake`, Mi 9T on a build carrying the client half: three texts (1:1,
   group, salon - the salon stays `full`, step 2), app backgrounded then killed. Each 1:1 and group
   banner shows the text; `adb logcat -s CanariFCM` shows `[PUSH_WAKE] fetched` before the decrypt;
   the server shows `mode=wake` sends and `[PUSH_WAKE] served`.
2. Same, iPhone 12, AFTER the P1 rows: banners with content, `[NSE_OUTCOME] kind=wake
   outcome=decrypted`, and an own-device read on another device clears the banner (the silent wake
   frame).
3. Airplane mode right after the send arrives (or the server stopped): Android shows the
   "could not be loaded" notification and `[PUSH_WAKE] ... failed` at error; iOS shows the same
   sentence and `outcome=fallback cause=wake-transport` (iOS: owed only once iOS declares the wake).
4. Production, a week with the switch on: `[PUSH_SEND] mode=wake` count against `[PUSH_WAKE] served`
   + `gone` - the gap is the wakes nobody fetched, per platform.
5. **Once on in production**, update the register (section 8) and the privacy policy together: what
   Google and Apple receive becomes "a wake-up and an opaque id" for conversations; salons and social
   stay as they are until step 2.

**2026-12-02, iPhone 12 on `1.8.5-alpha.3` under dev `push_mode = wake`** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)): with the app killed, and again suspended in the background, a text from another account draws its lock-screen card with the sender and the text and the tap opens the conversation. iOS is not wake-declared, so this is the FULL push still arriving (`hasAlertContent`, `hasMutableContent`), which is the point: flipping the switch changes nothing for the iPhone. The Mi 9T half passed on 2026-12-01.
